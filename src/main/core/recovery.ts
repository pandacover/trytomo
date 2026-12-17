import { createHash } from 'node:crypto'
import type { CoreOutcome } from '@shared/core'
import type { Step } from '@shared/steps'
import { DENIED, type ToolModule } from '../agent/module'
import { ACT_TOOLS } from '../agent/runtime/batch'
import { stableJson } from '../agent/stuck'
import type { Pause, Watch, WatchControl } from '../agent/watch'
import type { CoreAttempt } from './contracts'

const digest = (value: unknown) => createHash('sha256').update(stableJson(value)).digest('hex')
const prefix = 'mcp__computer__'
const reads = new Set(['look_at_screen', 'ui_elements', 'list_windows'].map(n => prefix + n))
const changePlan = 'Inspect the target again or use a different approach. Do not repeat a failed action on unchanged evidence.'
const exhausted = 'Stopped after repeated attempts without verified progress. Check the target and start a new task.'
const denied = 'You denied the action. Start a new task if you want to continue.'
const conflict = 'The field changed or you took control. Check the current state before starting another task.'

// Never keep tool arguments, returned text, screenshots, error strings or field contents across revisions.
export const desktopMemory = () => ({
  deadline: Date.now() + 180_000,
  steps: 0,
  calls: 0,
  failures: 0,
  unknownEffect: false,
  exhausted: false,
  checkpoint: null as { revision: number; verified: number } | null,
  strategies: new Map<string, { evidence: string; count: number }>()
})
export type DesktopMemory = ReturnType<typeof desktopMemory>

export const noEvidence = (): CoreOutcome => ({
  state: 'unverified', observations: 0, verified: 0, unverified: 0, blocked: 0, failed: 0, skipped: 0
})

export const outcomeError = (o: CoreOutcome) => {
  switch (o.state) {
    case 'uncertain': return 'Desktop release could not be confirmed. Check held keys and buttons, then retry release before starting another task.'
    case 'denied': return denied
    case 'blocked': return 'Desktop action blocked. Check the target and permissions before trying again.'
    case 'failed': return 'Desktop work failed. Check the current state before retrying.'
    case 'partial': return 'Only part of the requested work could be verified. Check the result before continuing.'
    case 'unverified': return 'Could not verify the requested result. Check the desktop before trying again.'
    default: return null
  }
}

// A verified tool expectation may only establish focus, or the value of an unrelated
// control. Only claim completion for a form request we can match in full. This is
// a conservative completion check, never permission to perform the action.
const clean = (s: string) => s.trim().replace(/^please\s+/i, '').replace(/[.!]$/, '')
const unquote = (s: string) => s.replace(/^["“](.*)["”]$/, '$1')
const field = (s: string) => unquote(s.replace(/^the\s+/i, '').replace(/\s+field$/i, '')).toLowerCase()
const goalsFor = (attempt: CoreAttempt) => {
  if (attempt.text.length > 4096 || attempt.corrections.some(c => c.length > 4096)) return null
  const clauses = clean(attempt.text).split(/\s+(?:and|then)\s+|,\s+/i)
  if (clauses.length > 24) return null
  const goals = new Map<string, string>()
  for (const clause of clauses) {
    const fill = /^(?:(?:fill|set|change|update)\s+)?(.{1,120}?)\s+(?:with|to)\s+(.+)$/i.exec(clause)
    const type = /^(?:type|put|enter|write)\s+(.+?)(?:\s+(?:into|in)\s+(.+))?$/i.exec(clause)
    if (!type && !fill) return null
    const name = field(type ? type[2] ?? '' : fill![1]!)
    if (goals.has(name)) return null
    goals.set(name, unquote(type ? type[1]! : fill![2]!))
  }
  for (const correction of attempt.corrections) {
    const edit = /^(?:use|actually,?|change (.{1,120}?) to)\s+(.+?)(?: instead)?$/i.exec(clean(correction))
    if (!edit || goals.size !== 1) return null
    const [label, value] = [...goals][0]!
    // “Change Paris to Lyon” replaces a value. “Change Country to France”
    // names a field and cannot certify a write to the previous field.
    const target = edit[1] && unquote(edit[1]) !== value ? field(edit[1]) : label
    goals.clear()
    goals.set(target, unquote(edit[2]!))
  }
  return [...goals].map(([label, value]) => ({ field: label ? digest(label) : null, value: digest(value) }))
}

const readRequest = (request: string) => {
  const s = clean(request).replace(/^(?:can|could|would) you (?:please )?/i, '')
  return /^(?:what|which|where|who|when|why|how|is|are|does|read|list|inspect|describe|summari[sz]e|explain|tell me|check|show me)\b/i.test(s) &&
    !/[.!?]\s+\S|\b(?:then|fill|set|change|edit|type|put|write|enter|click|press|delete|send|submit|save|move|drag|open the|close|update|replace|paste|scroll)\b/i.test(s)
}

interface Call {
  name: string
  strategy: string
  goal?: string
  permitted?: boolean
}

// Accessibility list IDs are regenerated on some platforms. Re-reading the
// same tree with new numbers is not evidence that a failed action is now safe.
const observation = (name: string, output: unknown) => {
  const content = (output as { content?: { text?: string }[] } | null)?.content
  if (name === prefix + 'ui_elements' && Array.isArray(content))
    return digest(content.map(c => c.text?.replace(/^\d+ /gm, '')))
  return digest(content)
}

// The watch sees redacted stream messages. Match the raw goal once in the permission
// callback, then retain only a digest of the expected field until its local readback.
export const desktopWatch = (attempt: CoreAttempt, memory: DesktopMemory, recover: boolean) => {
  const goals = goalsFor(attempt)
  const covered = new Set<number>()
  const out = noEvidence()
  const pending = new Map<string, Call>()
  // The query loop can enter permission before the driver consumes the
  // assistant event. A late redacted event must neither replace the real
  // permission record nor reopen a call already denied or settled.
  const awaitingEvent = new Set<string>()
  let evidence = ''
  let control: WatchControl | undefined
  let paused: Pause | null = null
  let lastStep: string | undefined
  let answered = false
  let ended = false
  let deniedByUser = false
  let unresolved = false
  const active = () => !attempt.signal.aborted && !ended
  const pause = (reason: string) => {
    if (paused || !active()) return
    if (reason === exhausted) memory.exhausted = true
    paused = { signal: 'no_progress', step: memory.steps, reason }
    control?.stop(paused)
  }
  const deny = () => {
    deniedByUser = true
    pause(denied)
  }
  const fail = (call: Call, kind: 'failed' | 'blocked' | 'skipped' | 'unverified') => {
    out[kind]++
    if (kind === 'unverified') memory.unknownEffect = true
    unresolved = true
    if (!recover) return
    const count = (memory.strategies.get(call.strategy)?.count ?? 0) + 1
    memory.strategies.set(call.strategy, { evidence, count })
    if (++memory.failures >= 6 || count >= 3) pause(exhausted)
  }
  const guard = (module: ToolModule): ToolModule => ({
    ...module,
    async canUseTool(name, input, signal, id) {
      if (!active() || paused || !id || !module.canUseTool)
        return { behavior: 'deny', message: paused?.reason ?? 'Desktop task ended.', interrupt: true }
      // Cosmetic changes to verification, capture, or timeout do not change what will be sent.
      const { screenshot, timeout_ms, inspect, expect, ...action } = input
      const call: Call = { name, strategy: digest([name, action]) }
      if (!pending.has(id)) awaitingEvent.add(id)
      pending.set(id, call)
      const previous = memory.strategies.get(call.strategy)
      if (recover && ACT_TOOLS.has(name) && previous?.evidence === evidence) {
        pending.delete(id)
        fail(call, 'blocked')
        return { behavior: 'deny', message: changePlan }
      }
      const result = await module.canUseTool(name, input, signal, id)
      if (!active() || paused || signal.aborted) return { behavior: 'deny', message: 'Desktop task ended.', interrupt: true }
      if (result?.behavior === 'deny') {
        pending.delete(id)
        if (result.message === DENIED) deny()
        else fail(call, 'blocked')
        return result
      }
      call.permitted = result?.behavior === 'allow'
      if (name === prefix + 'type_text' && goals && !input.submit && typeof input.text === 'string') {
        const check = expect as { element?: number; value?: unknown } | undefined
        if (check?.value === input.text && check.element === input.element) {
          call.goal = digest(input.text)
        }
      }
      return result
    }
  })

  const watch: Watch = {
    get paused() { return paused },
    step(id) {
      if (!active() || id === lastStep) return
      lastStep = id
      if (recover && ++memory.steps > 64) pause(exhausted)
    },
    call(id, name, input) {
      if (!active() || paused) return
      if (recover && ++memory.calls > 96) return pause(exhausted)
      if (awaitingEvent.delete(id)) return
      pending.set(id, { name, strategy: digest([name, input]) })
    },
    hook(id, name, _input, output, isError) {
      const call = pending.get(id)
      if (!active() || !call || paused) return { context: null, stop: paused }
      pending.delete(id)
      const meta = (output as { _meta?: Record<string, unknown> } | null)?._meta
      if (meta?.['tomo/denied']) deny()
      else if (meta?.['tomo/conflict']) {
        fail(call, 'blocked')
        pause(conflict)
      } else if (isError) {
        const decision = meta?.['tomo/decision'] as { inputSent?: unknown } | undefined
        // A tool error or timeout after permission is not proof that no input landed.
        if (ACT_TOOLS.has(call.name) && call.permitted && decision?.inputSent !== 'no')
          memory.unknownEffect = true
        fail(call, 'failed')
      }
      else if (reads.has(name)) {
        out.observations++
        if (recover) evidence = observation(name, output)
      } else if (ACT_TOOLS.has(name)) {
        if (!meta?.['tomo/verified'] || !call.goal) fail(call, 'unverified')
        else {
          const label = meta['tomo/field']
          const observed = typeof label === 'string' ? digest(field(label)) : undefined
          const goal = goals?.findIndex(g => (!g.field || g.field === observed) && g.value === call.goal)
          if (goal == null || goal < 0) fail(call, 'unverified')
          else {
            covered.add(goal)
            out.verified++
            unresolved = false
          }
        }
      }
      return { context: recover && unresolved && !paused ? changePlan : null, stop: paused }
    },
    result(id, _output, failed) {
      const call = pending.get(id)
      if (!active() || !call) return
      pending.delete(id)
      if (failed || ACT_TOOLS.has(call.name)) fail(call, failed ? 'failed' : 'unverified')
    },
    skipped(id) {
      const call = pending.get(id)
      if (!active() || !call) return
      pending.delete(id)
      fail(call, 'skipped')
    },
    text(delta) { if (delta.trim()) answered = true },
    end() { ended = true }
  }
  return {
    deny,
    guard,
    // A recognized correction can narrow the target, never grant access.
    matchesCorrection: (label: string) => !attempt.corrections.length || !goals?.[0]?.field ||
      goals[0].field === digest(field(label)),
    watch: (c: WatchControl) => { control = c; return watch },
    checkpoint() {
      if (active()) memory.checkpoint = { revision: attempt.revision, verified: out.verified }
    },
    step(step: Step) {
      if (!active()) return
      if (step.denied) deny()
      if (step.tool === 'computer_takeover') {
        out.blocked++
        pause(conflict)
      }
    },
    outcome(complete: boolean, uncertain: boolean): CoreOutcome {
      if ([...pending.values()].some(call => ACT_TOOLS.has(call.name) && call.permitted)) memory.unknownEffect = true
      const ok = complete && !paused && !pending.size && !unresolved && !memory.unknownEffect
      const read = !out.verified && !attempt.corrections.length && answered && readRequest(attempt.text) &&
        (out.observations > 0 || attempt.attachmentIds.length > 0)
      const state = uncertain ? 'uncertain' : deniedByUser ? 'denied'
        : ok && goals?.length && covered.size === goals.length ? 'verified'
        : ok && read ? 'read' : out.verified ? 'partial'
        : out.blocked ? 'blocked' : out.failed || !complete ? 'failed' : 'unverified'
      return { ...out, state }
    }
  }
}
