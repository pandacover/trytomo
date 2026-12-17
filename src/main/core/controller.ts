import { createHash, randomUUID } from 'node:crypto'
import type { CoreCommand, CoreKind, CoreOutcome, CoreReceipt, CoreRun, CoreSnapshot } from '@shared/core'
import type { DesktopPriority } from '../computer'
import { notifyAll } from '../bounded'
import type { CoreExecutor } from './contracts'
import { desktopMemory, noEvidence, outcomeError } from './recovery'

// Independent limits leave room for interactive questions even when all background slots are full.
const capacity: Record<CoreKind, number> = { desktop: 1, chat: 4, background: 4 }
const maxRuns = 32
const maxCorrections = 32
const maxReceipts = 2048
const maxAnswer = 64_000

interface Session {
  run: CoreRun
  attachmentIds: string[]
  corrections: string[]
  ownerId?: string
  // The slot stays occupied through abort, until the executor has finished its cleanup.
  controller: AbortController | null
}

interface Entry {
  digest: string
  receipt: CoreReceipt
  pin?: string
}

// Hash the fields in a fixed order. A retry can come from a differently constructed IPC object.
const fingerprint = (input: CoreCommand) => {
  const fields = input.kind === 'start' ? [input.mode, input.text, input.attachmentIds ?? []]
    : input.kind === 'correct' ? [input.sessionId, input.expectedRevision, input.text]
      : [input.sessionId]
  return createHash('sha256').update(JSON.stringify([input.version, input.kind, ...fields])).digest('hex')
}

export const createCoreController = ({ execute, publish, canStart, priority, stream }: {
  priority?: DesktopPriority
  stream?(seq: number, sessionId: string, delta: string): void
  execute: CoreExecutor
  publish: (snapshot: CoreSnapshot) => void
  canStart?(input: Extract<CoreCommand, { kind: 'start' }>): string | null
}) => {
  const sessions = new Map<string, Session>()
  const receipts = new Map<string, Entry>()
  let seq = 0
  let disposed = false
  let checkingStart: string | null = null

  const snapshot = (): CoreSnapshot => ({
    enabled: !disposed, seq, runs: Array.from(sessions.values(), ({ run }) => ({ ...run }))
  })
  const changed = () => {
    if (disposed) return
    seq++
    notifyAll([publish], snapshot())
  }

  const stop = (session: Session) => {
    if (!session.controller || session.run.status === 'stopping') return
    session.run = { ...session.run, status: 'stopping', activity: null }
    session.controller.abort()
    changed()
  }

  // Only this loop starts an executor. Corrections received during cleanup accumulate on the
  // same session and a Stop during cleanup wins over every pending correction.
  const drive = async (session: Session) => {
    const memory = session.run.kind === 'desktop' ? desktopMemory() : undefined
    while (!disposed) {
      const controller = new AbortController()
      session.controller = controller
      session.run = { ...session.run, status: 'running' }
      const { sessionId, turnId, revision, kind, text } = session.run
      const current = () => !disposed && session.controller === controller && !controller.signal.aborted
      changed()
      let error: string | null = null
      let outcome: CoreOutcome | undefined
      try {
        if (current()) await execute({
          sessionId, turnId, revision, kind, text, signal: controller.signal,
          memory,
          report(result) { outcome = Object.freeze({ ...result }) },
          corrections: [...session.corrections], attachmentIds: [...session.attachmentIds],
          bindOwner(botId) {
            if (!current()) return false
            session.ownerId ??= botId
            return session.ownerId === botId
          },
          textDelta(delta) {
            if (!current() || !delta || session.run.answer.length > maxAnswer) return
            const room = maxAnswer - session.run.answer.length
            const added = delta.length > room ? delta.slice(0, room) + '… [truncated]' : delta
            session.run = { ...session.run, answer: session.run.answer + added }
            if (stream) stream(++seq, sessionId, added)
            else changed()
          },
          activity(label) {
            if (!current()) return
            const activity = label?.slice(0, 512) ?? null
            if (session.run.activity === activity) return
            session.run = { ...session.run, activity }
            changed()
          },
          stop() {
            if (current()) stop(session)
          }
        })
      } catch (cause) {
        if (current()) error = cause instanceof Error && cause.message ? cause.message.slice(0, 2048) : 'Execution failed.'
      }
      if (disposed) return
      const uncertain = outcome?.state === 'uncertain'
      if (!uncertain && session.run.status === 'correcting') continue
      session.controller = null
      const stopped = controller.signal.aborted && !uncertain
      let answer = session.run.answer
      if (kind === 'desktop' && !stopped && (outcome || !error)) {
        outcome ??= noEvidence()
        const problem = outcomeError(outcome)
        if (problem) {
          error = uncertain ? problem : error ?? problem
          // Never leave an unsupported model completion claim under a failed result.
          const n = outcome.verified
          answer = n ? `${n} field ${n === 1 ? 'edit' : 'edits'} verified. Check the remaining work.` : ''
        }
      }
      const status = stopped ? 'stopped' : error ? 'error' : 'complete'
      session.run = { ...session.run, status, answer, activity: null, error, outcome }
      changed()
      return
    }
  }

  // The local IPC boundary validates the command shape and bounds text, IDs and attachment count.
  const command = (input: CoreCommand): CoreReceipt => {
    const { commandId } = input
    if (disposed) return { commandId, status: 'denied', reason: 'Core has shut down.' }
    if (checkingStart === commandId) return { commandId, status: 'conflict', reason: 'Command ID in use.' }
    const digest = fingerprint(input)
    const previous = receipts.get(commandId)
    if (previous) {
      if (digest !== previous.digest) return { commandId, status: 'conflict', reason: 'Command ID already used.' }
      const { receipt } = previous
      return receipt.status === 'accepted' ? { ...receipt, status: 'duplicate' } : { ...receipt }
    }

    // Record before execution, publication or synchronous abort listeners can reenter. Pin the
    // start, corrections and first Stop for each retained run (at most 34 receipts per run).
    const remember = (result: Omit<CoreReceipt, 'commandId'>, pin?: string) => {
      const receipt = { commandId, ...result }
      receipts.set(commandId, { digest, receipt, pin })
      if (receipts.size > maxReceipts) {
        for (const [id, entry] of receipts) {
          if (entry.pin && sessions.has(entry.pin)) continue
          receipts.delete(id)
          break
        }
      }
      return { ...receipt }
    }

    if (input.kind === 'start') {
      const { mode, text, attachmentIds = [] } = input
      // A synchronous admission hook must not admit another owner between the capacity check
      // and claiming the slot. Stop and correction remain available throughout.
      if (checkingStart !== null) return remember({ status: 'denied', reason: 'Already checking a start request.' })
      if (mode !== 'desktop' && attachmentIds.length) return remember({ status: 'denied', reason: 'Point requires desktop mode.' })
      const runs = [...sessions.values()]
      if (runs.filter(s => s.controller && s.run.kind === mode).length >= capacity[mode]) {
        return remember({ status: 'denied', reason: mode === 'desktop' ? 'The desktop is busy.' : 'Too many active ' + mode + ' runs.' })
      }
      const sessionId = randomUUID()
      const desktop = mode === 'desktop' ? priority : undefined
      if (desktop) {
        const reason = desktop.reserveDesktop(sessionId, () => {
          const session = sessions.get(sessionId)
          if (session) stop(session)
        })
        if (reason) return remember({ status: 'denied', reason, releaseUncertain: desktop.releaseUncertain() })
      }
      if (canStart) {
        let reason: string | null
        try {
          checkingStart = commandId
          reason = canStart(input)
        } catch {
          reason = 'Could not verify this request.'
        } finally {
          checkingStart = null
        }
        if (disposed || reason !== null) desktop?.releaseDesktop(sessionId)
        if (disposed) return { commandId, status: 'denied', reason: 'Core has shut down.' }
        if (reason !== null) return remember({ status: 'denied', reason })
      }
      if (sessions.size >= maxRuns) {
        const oldest = runs.find(s => !s.controller)!
        sessions.delete(oldest.run.sessionId)
      }
      const run: CoreRun = {
        sessionId, turnId: randomUUID(), revision: 1, kind: mode, status: 'running', text, answer: '',
        activity: null, error: null, startedAt: Date.now(), correction: null
      }
      const session = { run, controller: null, attachmentIds: [...attachmentIds], corrections: [] }
      sessions.set(sessionId, session)
      const receipt = remember({ status: 'accepted', sessionId, revision: run.revision }, sessionId)
      void drive(session).finally(() => desktop?.releaseDesktop(sessionId))
      return receipt
    }

    const { sessionId } = input
    const session = sessions.get(sessionId)
    if (!session) return remember({ status: 'denied', reason: 'Unknown session.' })
    const { run, controller } = session
    const { revision } = run
    if (input.kind === 'stop') {
      const pin = controller && run.status !== 'stopping' ? sessionId : undefined
      const receipt = remember({ status: 'accepted', sessionId, revision }, pin)
      stop(session)
      return receipt
    }
    if (run.kind !== 'desktop' || !controller || run.status === 'stopping') {
      return remember({ status: 'denied', sessionId, revision, reason: 'Only an active desktop task can be corrected.' })
    }
    if (input.expectedRevision !== revision) {
      return remember({ status: 'conflict', sessionId, revision, reason: 'The task has changed.' })
    }
    if (session.corrections.length >= maxCorrections) {
      return remember({ status: 'denied', sessionId, revision, reason: 'Correction limit reached.' })
    }
    session.corrections.push(input.text)
    session.run = { ...run, status: 'correcting', revision: revision + 1, correction: input.text, answer: '', activity: null }
    const receipt = remember({ status: 'accepted', sessionId, revision: revision + 1 }, sessionId)
    controller.abort()
    changed()
    return receipt
  }

  return {
    command,
    snapshot,
    stopDesktop() {
      for (const session of sessions.values()) {
        if (session.run.kind === 'desktop' && session.controller) return stop(session)
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const session of sessions.values()) session.controller?.abort()
      sessions.clear()
      receipts.clear()
      seq++
    }
  }
}
