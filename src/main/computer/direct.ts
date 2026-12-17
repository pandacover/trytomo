import { isDeepStrictEqual } from 'node:util'
import type { ToolModule } from '../agent/module'
import type { SdkTool } from '../agent/runtime'
import { ACT_TOOLS } from '../agent/runtime/batch'
import { hasSecretRef } from '../agent/secrets'
import { sameWindow } from './control'
import type { WindowInfo } from './platform/types'
import type { PolicyDecision } from './policy'

const desktop = 'mcp__computer__'
const tools = new Set([
  'look_at_screen', 'ui_elements', 'list_windows', 'wait', 'ask_approval',
  'click', 'move_mouse', 'type_text', 'press_keys', 'scroll', 'drag', 'pointer_path', 'focus_window'
].map(name => desktop + name))
type Input = Record<string, unknown>
type Permission = NonNullable<ToolModule['canUseTool']>
const stopped = 'This desktop revision has ended. Do not continue.'
const denied = (message: string) => ({ isError: true, content: [{ type: 'text' as const, text: message }] })

/** One immutable lifetime for the policy, MCP handlers and input gate. */
export const makeDirectRevision = (
  revision: number, signal: AbortSignal, control: { controls: boolean; forgetShot(): void },
  decide: (name: string, input: Input) => PolicyDecision,
  pointIds: WeakMap<WindowInfo, string>,
  point?: WindowInfo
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
  const ids = new Set<number>()
  const observe = (window: WindowInfo, listed?: readonly number[]) => {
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
    observed = window
    for (const id of listed ?? []) ids.add(id)
  }

  const running = new Set<Promise<unknown>>()
  const track = <A>(operation: Promise<A>) => {
    running.add(operation)
    return operation.finally(() => running.delete(operation))
  }
  const screen = () => decide(desktop + 'look_at_screen', {}).verdict
  let grant: { name: string; input: Input; request: AbortSignal; screen: boolean } | undefined
  let active: { name: string; input: Input; approved: boolean; screen: boolean } | undefined
  const canObserve = () => {
    const access = screen()
    return !signal.aborted && (access === 'allow' || (access === 'ask' && !!active?.screen))
  }
  const mayAct = () => {
    if (!active || !observed || !canObserve()) return false
    const access = decide(active.name, active.input).verdict
    return access === 'allow' || (access === 'ask' && active.approved)
  }
  const blocked = (name: string, input: Input) => {
    if (signal.aborted) return stopped
    if (point && name === desktop + 'focus_window') return 'Stay in the window selected with Point.'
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
    const decision = await permit(name, input, AbortSignal.any([signal, request]))
    if (signal.aborted || request.aborted) return { behavior: 'deny' as const, message: stopped }
    if (decision?.behavior === 'allow' && decision.approved)
      grant = { name, input: action, request, screen: check }
    return decision
  })())

  // The SDK can be called after a policy decision, even after cancellation.
  // Recheck the current rules and consume a human decision only once.
  const wrap = (defs: readonly SdkTool<any>[]) => defs.filter(t =>
    tools.has(desktop + t.name) && !(point && t.name === 'focus_window')).map(t => ({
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
      const acting = ACT_TOOLS.has(name)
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
        return result
      } finally {
        if (acting) active = undefined
      }
    })())
  }))
  return {
    revision, signal, policy, wrap, withScreenCheck, canObserve, mayAct, observe,
    matchesPoint: point ? matchesPoint : undefined,
    observed: () => observed,
    idle: async () => { while (running.size) await Promise.allSettled(running) }
  }
}

export type DirectRevision = ReturnType<typeof makeDirectRevision>
