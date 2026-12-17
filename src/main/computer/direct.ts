import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ToolModule } from '../agent/module'
import type { SdkTool } from '../agent/runtime'
import { ACT_TOOLS } from '../agent/runtime/batch'
import { hasSecretRef } from '../agent/secrets'
import { sameWindow, waitForRelease } from './control'
import type { UiElement, WindowInfo } from './platform/types'
import type { PolicyDecision } from './policy'

const desktop = 'mcp__computer__'
const tools = new Set([
  'look_at_screen', 'ui_elements', 'list_windows', 'wait', 'ask_approval',
  'click', 'move_mouse', 'type_text', 'press_keys', 'scroll', 'drag', 'pointer_path'
].map(name => desktop + name))
type Input = Record<string, unknown>
type Permission = NonNullable<ToolModule['canUseTool']>
const stopped = 'This desktop revision has ended. Do not continue.'
const denied = (message: string) => ({ isError: true, content: [{ type: 'text' as const, text: message }] })
const digest = (fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
// A desktop has one active session. Corrections inherit fingerprints only,
// never raw field contents. A fresh session starts a new baseline.
const baselines = new WeakMap<object, { sessionId: string; fields: Map<string, string> }>()
const textField = /^(Edit|TextField|TextArea|ComboBox)$/i
const chords = (combo: string) => combo.toLowerCase().replace(/\s*\+\s*/g, '+').split(/\s+/).map(chord => chord.split('+'))
const switchesApp = (keys: string[]) => {
  return keys.some(k => ['alt', 'cmd', 'command', 'win', 'super', 'meta'].includes(k)) &&
    keys.some(k => ['tab', 'escape', 'esc', '`', 'grave'].includes(k))
}
const editsText = (keys: string[]) => {
  const command = keys.some(k => ['ctrl', 'control', 'cmd', 'command', 'meta'].includes(k))
  return keys.some(k => ['backspace', 'delete', 'del', 'insert'].includes(k) ||
    (command ? ['a', 'x', 'v', 'z', 'y'].includes(k) : k.length === 1 || k === 'space'))
}

/** One immutable lifetime for the policy, MCP handlers and input gate. */
export const makeDirectRevision = (
  revision: number, signal: AbortSignal, control: { controls: boolean; forgetShot(): void },
  decide: (name: string, input: Input) => PolicyDecision,
  pointIds: WeakMap<WindowInfo, string>,
  point?: WindowInfo,
  sessionId = '',
  matchesCorrection?: (label: string) => boolean
) => {
  let observed: WindowInfo | null = null
  const target = point && { ...point, id: point.id || pointIds.get(point) }
  // Some Point providers return only a process and title. Once a matching
  // observation supplies a native id, a lookalike must never replace it.
  const matchesPoint = (window: WindowInfo) => {
    if (!target) return true
    if (window.blocked || (window.modal && !target.modal)) return false
    if (target.id) return sameWindow(target, window)
    return !!target.process && !!target.title && target.process === window.process && target.title === window.title
  }
  let declined = false
  let waiting = false
  const ids = new Map<number, UiElement>()
  const previous = baselines.get(control)
  const fields = revision > 1 && previous?.sessionId === sessionId ? previous.fields : new Map<string, string>()
  const matchesField = (window: WindowInfo, field: UiElement, written?: string) => {
    if (!textField.test(field.type) || field.sensitive || field.value == null || field.valueTruncated || field.value.endsWith('…')) return false
    // UIA list ids change on every read. A new native object at the same
    // location, or an intervening edit on the original one, is a conflict.
    const owner = [window.process, window.id ?? window.title]
    const keys = [digest([...owner, field.type, field.name, field.x, field.y])]
    if (field.nativeId) keys.push(digest([...owner, field.nativeId]))
    const fingerprint = digest([field.nativeId, field.name, field.type, written ?? field.value])
    if (written == null && keys.some(k => fields.has(k) && fields.get(k) !== fingerprint)) return false
    if (fields.size >= 2000 && keys.some(k => !fields.has(k))) return false
    for (const key of keys) fields.set(key, fingerprint)
    baselines.set(control, { sessionId, fields })
    return true
  }
  const observe = (window: WindowInfo, listed?: readonly UiElement[]) => {
    if (signal.aborted) return
    if (!observed || !sameWindow(observed, window)) ids.clear()
    if (!matchesPoint(window)) {
      observed = null
      return
    }
    if (point && target && !target.id && window.id) {
      target.id = window.id
      pointIds.set(point, window.id)
    }
    observed = { ...window }
    if (listed) {
      ids.clear()
      for (const field of listed) {
        ids.set(field.id, { ...field })
        matchesField(window, field)
      }
    }
  }

  const running = new Set<Promise<unknown>>()
  const track = <A>(operation: Promise<A>) => {
    running.add(operation)
    return operation.finally(() => running.delete(operation))
  }
  const screen = () => decide(desktop + 'look_at_screen', {}).verdict
  let grant: { name: string; input: Input; request: AbortSignal; screen: boolean } | undefined
  let active: { name: string; input: Input; approved: boolean; screen: boolean } | undefined
  signal.addEventListener('abort', () => {
    // The shared control can outlive this revision. Drop its transient UI
    // snapshots and approval arguments immediately, including after Stop.
    ids.clear()
    observed = null
    grant = active = undefined
  }, { once: true })
  const canObserve = () => {
    const access = screen()
    return !signal.aborted && !declined && (access === 'allow' || (access === 'ask' && !!active?.screen))
  }
  const mayAct = () => {
    if (!active || waiting || !observed || !canObserve()) return false
    const access = decide(active.name, active.input).verdict
    return access === 'allow' || (access === 'ask' && active.approved)
  }
  const blocked = (name: string, input: Input) => {
    if (signal.aborted) return stopped
    if (declined) return 'The user denied this. Stop and wait for a new request.'
    if (waiting) return 'Wait for the current approval before continuing.'
    if (point && name === desktop + 'focus_window') return 'Stay in the window selected with Point.'
    if (name === desktop + 'press_keys' && typeof input.combo === 'string') {
      const sequence = chords(input.combo)
      if (sequence.some(switchesApp)) return 'Ask the user to bring the intended window forward.'
      if ((revision > 1 || fields.size) && sequence.some(editsText))
        return 'Use an observed field id to edit text. Do not replace existing text with keystrokes.'
    }
    if (!tools.has(name) || (!control.controls && name === desktop + 'ui_elements'))
      return 'This tool is unavailable for direct desktop work.'
    if (name === desktop + 'type_text' && typeof input.text === 'string' && hasSecretRef(input.text))
      return 'Ask the user to enter secrets themselves.'
    if (ACT_TOOLS.has(name)) {
      if (!observed) return point
        ? 'Inspect the window selected with Point in the foreground before acting. Ask the user to bring it forward if necessary.'
        : 'First inspect the current foreground with look_at_screen or ui_elements. Review the result before acting.'
      if (screen() === 'block') return 'Screen permission is required to check the target and verify this action.'
      if ([input.element, input.surface, input.tool].some(id => typeof id === 'number' && !ids.has(id)))
        return 'Read the current foreground with ui_elements and use an id from this revision.'
      if (name === desktop + 'type_text' && matchesCorrection) {
        const label = typeof input.element === 'number' ? ids.get(input.element)?.name
          : (input.target as { label?: unknown } | undefined)?.label
        if (!matchesCorrection(typeof label === 'string' ? label : ''))
          return 'This field does not match the correction. Inspect the intended field before typing.'
      }
    }
    return null
  }

  // Permission to share one observation does not cover the next operation's
  // implicit target checks or feedback. Include those in its own user decision.
  const withScreenCheck = (name: string, rule: PolicyDecision): PolicyDecision =>
    rule.verdict !== 'block' && ACT_TOOLS.has(name) && screen() === 'ask'
      ? { ...rule, verdict: 'ask', title: 'Allow this action and screen checks?',
          detail: rule.detail + '\nRead the target and capture the result for this action only.' }
      : rule

  const policy = (permit: Permission): Permission => (name, input, request) => track((async () => {
    grant = undefined
    const reason = blocked(name, input)
    if (reason || request.aborted) return { behavior: 'deny' as const, message: reason ?? stopped }
    const action = structuredClone(input)
    const check = ACT_TOOLS.has(name) && screen() === 'ask'
    const needsApproval = check || decide(name, input).verdict === 'ask'
    if (needsApproval) waiting = true
    const decision = await permit(name, input, AbortSignal.any([signal, request])).finally(() => {
      if (needsApproval) waiting = false
    })
    if (signal.aborted || request.aborted) return { behavior: 'deny' as const, message: stopped }
    if (decision?.behavior === 'allow' && decision.approved)
      grant = { name, input: action, request, screen: check }
    return decision
  })())

  // The SDK can be called after a policy decision, even after cancellation.
  // Recheck the current rules and consume a human decision only once.
  const wrap = (defs: readonly SdkTool<any>[]) => defs.filter(t => tools.has(desktop + t.name)).map(t => ({
    ...t,
    handler: (args: Input, extra: unknown) => track((async () => {
      const name = desktop + t.name
      const pending = grant
      grant = undefined
      const reason = blocked(name, args)
      if (reason) return denied(reason)
      if (active) return denied('Wait for the current action and its verification to finish.')
      const rule = decide(name, args)
      if (rule.verdict === 'block') return denied(rule.reason ?? 'Blocked by your rules.')
      const approved = !!pending && !pending.request.aborted && pending.name === name && isDeepStrictEqual(pending.input, args)
      if (rule.verdict === 'ask' && t.name !== 'ask_approval' && !approved)
        return denied('This call requires your approval.')
      const first = !observed
      const fieldName = t.name === 'type_text' ? typeof args.element === 'number'
        ? ids.get(args.element)?.name : (args.target as {label?: string} | undefined)?.label : undefined
      const acting = ACT_TOOLS.has(name)
      const asking = t.name === 'ask_approval'
      if (asking) waiting = true
      if (acting) {
        const check = approved && !!pending?.screen
        if (screen() === 'ask' && !check) return denied('Screen checks require your approval.')
        active = { name, input: args, approved, screen: check }
      }
      try {
        const result = await t.handler(args, extra)
        if (signal.aborted) return denied(stopped)
        if (!acting && t.name !== 'ask_approval') {
          const now = decide(name, args).verdict
          if (now === 'block' || (now === 'ask' && !approved)) {
            observed = null
            ids.clear()
            control.forgetShot()
            return denied('Screen permission changed. Inspect again before continuing.')
          }
        }
        // Do not let a preplanned edit follow a read the model has not seen.
        if (first && observed) return { ...result, _meta: { ...result._meta, 'tomo/replan': true } }
        if (fieldName && result._meta?.['tomo/verified'])
          return { ...result, _meta: { ...result._meta, 'tomo/field': fieldName } }
        return result
      } finally {
        if (acting) active = undefined
        if (asking) waiting = false
      }
    })())
  }))
  return {
    revision, signal, policy, wrap, withScreenCheck, canObserve, mayAct, observe,
    approval: (ok: boolean) => {
      if (ok || signal.aborted) return
      declined = true
      grant = undefined
      ids.clear()
      observed = null
    },
    element: (id: number) => ids.get(id),
    hasFields: () => fields.size > 0 || [...ids.values()].some(e => e.sensitive || e.valueTruncated),
    matchesField,
    wrote: (window: WindowInfo, field: UiElement, text: string) => {
      matchesField(window, field, text)
      if (ids.has(field.id)) ids.set(field.id, { ...field, value: text })
    },
    matchesPoint: point ? matchesPoint : undefined,
    observed: () => observed,
    idle: () => waitForRelease(running)
  }
}

export type DirectRevision = ReturnType<typeof makeDirectRevision>
