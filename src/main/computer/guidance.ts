import type { Task } from '../agent/task'
import type { createCompatibilityClassifier, CompatibilityResult } from './compatibility'
import type { Frame } from './desktop'
import type { Diagnostics } from './diagnostics'
import type { SuspendedBatch } from './tools'
import type { createVisualSteering } from './visual-steering'

type Classifier = ReturnType<typeof createCompatibilityClassifier>

interface Host {
  task: Task
  signal: AbortSignal
  invalidated(): AbortSignal
  changed(): boolean
  visual?: ReturnType<typeof createVisualSteering>
  classifier(): Classifier
  diagnostics?: Diagnostics
  rebind(reference: Frame): Promise<void>
  refresh(receipt: string): void
}

export type GuidanceEvent = {
  event: 'guidance.race'
  version: number
  pending: number
  durationMs: number
  outcome: 'resumed' | 'replacement' | 'obsolete' | 'withheld' | 'failed'
  verdict?: CompatibilityResult
  attempted?: number
}

/** A continuation belongs to one guidance revision and one view. Only decide()
 * can hand the executor back its suffix or return a dispatchable decision. */
export function createGuidanceRace(host: Host) {
  const { task, signal, visual } = host
  let classifier: Classifier | undefined
  let suspended: { batch: SuspendedBatch; version: number; frame?: Frame } | undefined
  let resumedPlan: number | undefined

  function suspend(batch: SuspendedBatch, from: number) {
    const { version, instructions } = task.snapshot
    const latest = instructions.at(-1)!
    // Coalesced corrections need the full executor decision. Never let a
    // "continue" about a newer correction release the original queue.
    if (version === from + 1 && latest.version === version && latest.kind === 'guidance')
      suspended = { batch, version }
  }

  async function decide<T>(start: (retired?: AbortSignal) => Promise<T>) {
    const candidate = suspended
    suspended = undefined
    if (!candidate?.frame || !classifier || host.changed()) return start()
    const { frame, batch, version } = candidate
    const { instructions, progress, plan } = task.snapshot
    const retired = new AbortController()
    const cancel = new AbortController()
    const stale = AbortSignal.any([signal, host.invalidated()])
    const obsolete = Promise.withResolvers<undefined>()
    const revoke = () => obsolete.resolve(undefined)
    stale.addEventListener('abort', revoke, { once: true })
    const started = performance.now()
    let verdict: CompatibilityResult | undefined
    let attempted: number | undefined
    let ready = false
    let withheld = false
    function report(outcome: GuidanceEvent['outcome']) {
      host.diagnostics?.record({ event: 'guidance.race', version, pending: batch.pending.length,
        outcome, verdict, attempted, durationMs: Math.round(performance.now() - started) })
    }

    // Start both in this turn. A new revision must release the query even
    // when a transport ignores abort before returning headers.
    const replacement = Promise.race([start(retired.signal), obsolete.promise]).finally(() => { ready = true })
    const classification = classifier.classify({
      goal: instructions[0]!.text, previous: instructions.slice(1, -1),
      guidance: instructions.at(-1)!.text, state: { plan, progress },
      completed: batch.completed, pending: batch.pending, frame
    }, AbortSignal.any([cancel.signal, stale]))
    try {
      verdict = await Promise.race([classification, replacement.then(() => undefined)])
      cancel.abort()
      if (stale.aborted) {
        report('obsolete')
        return
      }
      const compatible = verdict === 'append' || verdict === 'continue'
      if (compatible && !ready) {
        visual?.onDecision(false)
        await visual?.beforeTool()
        if (!ready && !host.changed()) {
          const result = await batch.resume(frame, () => {
            if (ready || host.changed()) return false
            retired.abort()
            resumedPlan = plan?.version
            return true
          })
          if (result) {
            attempted = Number(result._meta?.['tomo/attempted'])
            const receipt = result.content.flatMap(item => item.type === 'text' ? [item.text] : []).join(' ')
            host.refresh(`Execution update for previously withheld inputs after guidance v${version}. Attempted ${attempted} of ${batch.pending.length}. ${receipt}
Check the latest view and all instructions, including additions, before continuing. Do not repeat delivered inputs.`)
            report(attempted ? 'resumed' : 'withheld')
            return
          }
        }
        if (!ready && !host.changed()) {
          withheld = true
          visual?.onDecision(true)
        }
      }
      const decision = await replacement
      visual?.onDecision(false)
      await visual?.beforeTool()
      if (!host.changed()) await host.rebind(frame)
      report(host.changed() ? 'obsolete' : withheld ? 'withheld' : 'replacement')
      return decision
    } catch (error) {
      report(stale.aborted ? 'obsolete' : 'failed')
      throw error
    } finally {
      stale.removeEventListener('abort', revoke)
      resumedPlan = undefined
      cancel.abort()
      retired.abort()
    }
  }

  return {
    onBatch() { classifier ??= host.classifier() },
    suspend, decide,
    get resumedPlan() { return resumedPlan },
    capture(version: number) {
      if (suspended?.version !== version) suspended = undefined
      return suspended
    },
    discard() { suspended = undefined },
    close() { classifier?.close() }
  }
}
