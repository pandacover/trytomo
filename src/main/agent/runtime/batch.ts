import type { ToolDef } from './tools'

export interface PlannedCall {
  call_id: string
  /** Minimal mode uses a local ID outside the provider's call/output pair. */
  providerCallId?: string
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
const observation = new Set(['look_at_screen', 'ui_elements', 'list_windows', 'find_files', 'wait'])

const liveStep = ({ name, input }: PlannedCall) =>
  ((name === desktop + 'click' || name === desktop + 'type_text') && input.target != null) ||
  (name === desktop + 'focus_window' && (input.expect as { target?: unknown } | undefined)?.target != null)

/**
 * A response can contain several browser and desktop actions. The model has only seen the
 * screen from before that response. A local check can authorize the next
 * semantic step, but cannot reinterpret preplanned pixels on a new screen.
 */
export const desktopBatch = (calls: PlannedCall[], planning: boolean | 'minimal' = false) => {
  if (!planning && !calls.some(({ name }) => name.startsWith(desktop) || name.startsWith(browser) || approvalRequest(name))) return null
  // Check the order before the first dispatch. A previously accepted plan
  // might still authorize input even if this response tries to revise it.
  const plan = planning === true && calls[0]?.name === 'mcp__plan__update_plan' ? calls[0] : undefined
  const combined = plan && (Object.hasOwn(plan.input, 'computer') || Object.hasOwn(plan.input, 'reply'))
  const invalidOrder = planning && calls.length > 1 &&
    !(plan && !combined && calls.length === 2 && [desktop + 'computer', desktop + 'look_at_screen'].includes(calls[1]!.name))
  const deadline = calls.some(liveStep) ? performance.now() + 12_000 : undefined
  let steps = 0
  let changed = false
  let needsCheck = false
  let skipped: string | undefined
  return {
    deadline, invalidOrder,
    before(call: PlannedCall): string | undefined {
      if (invalidOrder && planning === 'minimal') return 'No inputs sent. Send one tool call alone.'
      if (invalidOrder && combined)
        return 'No inputs sent. Send update_plan with computer or reply alone, without any other tool calls.'
      if (invalidOrder && call !== plan)
        return 'No inputs sent. Send one computer call alone if the plan is current and input is authorized, or put update_plan first followed by one computer call. Ask for clarification separately.'
      if (independentRead(call)) return undefined
      const { name, input, def } = call
      if (skipped) return skipped
      const tool = name.startsWith(desktop) ? name.slice(desktop.length) : ''
      const approval = approvalRequest(name)
      if (changed && tool && (input.x != null || input.from_x != null || input.paths != null || input.region != null || input.inspect != null)) {
        return (skipped = 'The screen may have changed since you chose these pixels. Inspect the latest frame and choose the target again.')
      }
      if (needsCheck && !observation.has(tool) && (approval || !def?.readOnly)) {
        return (skipped = 'The preceding action has no verified outcome. Check its result before deciding what to do next.')
      }
      if (deadline != null) {
        if (++steps > 6 || performance.now() >= deadline)
          return (skipped = 'Named plan limit reached. Review completed steps and plan again.')
        if (approval || tool === 'teach_step')
          return (skipped = 'End the plan before approval or guidance. Request it separately.')
        if (!liveStep(call) || (changed && tool === 'focus_window'))
          return (skipped = 'Use a separate response for other actions. Only an initial window switch may precede named steps.')
      }
      return undefined
    },
    after(call: PlannedCall, result: { failed?: boolean; replan?: boolean; verified?: boolean }) {
      if (result.failed || result.replan) {
        skipped = 'Review the preceding result and any new instructions before deciding what to do next.'
        return
      }
      if (call === plan) return
      const { name, def } = call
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
