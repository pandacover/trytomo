import type { ToolDef } from './tools'
import { hasSecretRef, scrubSecrets } from '../secrets'

export interface PlannedCall {
  call_id: string
  name: string
  input: Record<string, unknown>
  def: ToolDef | undefined
}

const desktop = 'mcp__computer__'
const browser = 'mcp__browser__'
export const approvalRequest = (name: string) => name === 'mcp__approval__ask_approval' || name === desktop + 'ask_approval'
// Only these reads have their own page. A read of the shared panel can depend
// on a failed navigation, and must not report the previous page as its result.
const independentRead = ({ name, input, def }: PlannedCall) =>
  def?.readOnly && (name === browser + 'search' ||
    (name === browser + 'read' && typeof input.url === 'string' && input.url.trim().length > 0))
const ACT = ['click', 'type_text', 'press_keys', 'scroll', 'drag', 'pointer_path', 'move_mouse', 'open', 'focus_window'] as const
export const ACT_TOOLS = new Set<string>(ACT.map(n => desktop + n))
export const desktopAction = (call: PlannedCall) => ACT_TOOLS.has(call.name) || call.name === desktop + 'reveal_file'
const browserInputs = new Set(['navigate', 'history', 'click', 'type', 'press', 'scroll'].map(name => browser + name))
export const browserAction = (call: PlannedCall) => browserInputs.has(call.name)
const observation = new Set(['look_at_screen', 'ui_elements', 'list_windows', 'find_files', 'wait'])

// Private MCP metadata. The model supplies ordinary type calls, never the
// sequence index, its deadline or permission to reuse the observation.
export interface BrowserDraft {
  refs: string[]
  index: number
  deadline: number
}

export const draftText = (text: unknown) => typeof text === 'string' && !!text.trim() && text.length <= 256 &&
  !/[\r\n\t]/.test(text) && !hasSecretRef(text) && scrubSecrets(text, 1) === text

const draftRefs = (calls: PlannedCall[]) => {
  if (calls.length < 2 || calls.length > 6) return
  const refs: string[] = []
  for (const { name, input: { ref, text, submit } } of calls) {
    if (name !== browser + 'type' || (submit !== undefined && submit !== false) || !draftText(text) ||
        typeof ref !== 'string' || !/^e[a-z0-9]+-\d+$/.test(ref) || refs.includes(ref)) return
    refs.push(ref)
  }
  if (refs.every(ref => ref.split('-')[0] === refs[0]!.split('-')[0])) return refs
}

const liveStep = ({ name, input }: PlannedCall) =>
  ((name === desktop + 'click' || name === desktop + 'type_text') && input.target != null) ||
  (name === desktop + 'focus_window' && (input.expect as { target?: unknown } | undefined)?.target != null)

// A navigation key can bridge named steps when the next focus is known.
// Do not turn ordinary key-only plans into bounded named plans.
const focusStep = ({ name, input }: PlannedCall) =>
  name === desktop + 'press_keys' && typeof input.combo === 'string' &&
  /^(?:(?:shift\+)?tab|(?:ctrl|cmd)\+f)$/i.test(input.combo) &&
  typeof (input.expect as { focus?: unknown } | undefined)?.focus === 'string'

/**
 * A response can contain several browser and desktop actions. The model has only seen the
 * screen from before that response. A local check can authorize the next
 * semantic step, but cannot reinterpret preplanned pixels on a new screen.
 */
export const desktopBatch = (calls: PlannedCall[]) => {
  if (!calls.some(({ name }) => name.startsWith(desktop) || name.startsWith(browser) || approvalRequest(name))) return null
  const refs = draftRefs(calls)
  const deadline = refs || calls.some(liveStep) ? performance.now() + 12_000 : undefined
  let steps = 0
  let changed = false
  let needsCheck = false
  let skipped: string | undefined
  let reason: 'pixels' | 'unverified' | 'failed' | 'replan' = 'replan'
  return {
    deadline,
    draft(call: PlannedCall): BrowserDraft | undefined {
      if (refs && deadline != null) return { refs, index: calls.indexOf(call), deadline }
    },
    get reason() { return reason },
    before(call: PlannedCall): string | undefined {
      if (independentRead(call)) return undefined
      const { name, input, def } = call
      if (skipped) return skipped
      const tool = name.startsWith(desktop) ? name.slice(desktop.length) : ''
      const approval = approvalRequest(name)
      if (changed && tool && (input.x != null || input.from_x != null || input.paths != null || input.region != null || input.inspect != null)) {
        reason = 'pixels'
        return (skipped = 'The screen may have changed since you chose these pixels. Inspect the latest frame and choose the target again.')
      }
      if (needsCheck && !observation.has(tool) && (approval || !def?.readOnly)) {
        reason = 'unverified'
        return (skipped = 'The preceding action has no verified outcome. Check its result before deciding what to do next.')
      }
      if (deadline != null) {
        if (++steps > 6 || performance.now() >= deadline)
          return (skipped = 'Plan limit reached. Review completed steps and plan again.')
        if (approval || tool === 'teach_step')
          return (skipped = 'End the plan before approval or guidance. Request it separately.')
        if (!refs && (!(liveStep(call) || focusStep(call)) || (changed && tool === 'focus_window')))
          return (skipped = 'Use a separate response for other actions. Only an initial window switch may precede named steps.')
      }
      return undefined
    },
    after({ name, def }: PlannedCall, result: { failed?: boolean; replan?: boolean; verified?: boolean }) {
      if (result.failed || result.replan) {
        reason = result.failed ? 'failed' : 'replan'
        skipped = 'Review the preceding result and any new instructions before deciding what to do next.'
        return
      }
      const tool = name.startsWith(desktop) ? name.slice(desktop.length) : ''
      // An approval or wait may have taken minutes. A refresh can also replace
      // the coordinate frame even if no input was sent.
      const approval = approvalRequest(name)
      if (approval || tool === 'look_at_screen' || tool === 'wait') {
        changed = true
        if (!approval) needsCheck = true
        return
      }
      if (tool === 'clear_highlight' || tool === 'remember') return
      if (observation.has(tool) || def?.readOnly) return
      changed = true
      needsCheck = !(tool || name.startsWith(browser)) || !result.verified
    }
  }
}
