import { expectation } from '../../computer/desktop'
import { inputSchema } from '../../computer/inputs'

// The platform affects shortcut documentation only. Keep malformed values
// and unrecognized keys out of the journal before any permission callbacks.
const actionSchema = inputSchema()

// Individual printable keys can reconstruct a password or a split verification code.
const shortcut = /^(?:(?:alt|option|control|ctrl|meta|cmd|command|win|super|shift)\+)*(?:enter|return|tab|escape|esc|backspace|delete|del|insert|ins|(?:arrow)?(?:up|down|left|right)|home|end|pageup|pgup|pagedown|pgdn|space|spacebar|f(?:[1-9]|1[0-2]))$|^(?:ctrl|control|cmd|command|meta|alt)\+[a-z]$/i
const pressedLabel = (keys: string) => shortcut.test(keys) ? keys : '[key hidden]'

// This copy also becomes model history. Validation hasn't run yet, so never
// copy unknown properties or malformed values from an expectation.
function maskExpectation(logged: Record<string, unknown>) {
  if (!('expect' in logged)) return
  const check = logged.expect
  const masked: Record<string, string | boolean> = {}
  if (check && typeof check === 'object' && !Array.isArray(check)) {
    for (const field of ['window', 'focus', 'value', 'application'])
      if (Object.hasOwn(check, field)) masked[field] = '[text hidden]'
    for (const field of ['mode', 'role', 'editable', 'focused', 'selected', 'enabled'] as const) {
      if (!Object.hasOwn(check, field)) continue
      const result = expectation.shape[field].safeParse(Reflect.get(check, field))
      if (result.success && result.data !== undefined) masked[field] = result.data
    }
  }
  logged.expect = masked
}

/** The original arguments go to permission checks and dispatch only. */
export const toolLogInput = (name: string, input: Record<string, unknown>, planning = false): Record<string, unknown> => {
  if (name === 'mcp__plan__update_plan') {
    const computer = input.computer
    return {
      steps: '[hidden]',
      ...(Object.hasOwn(input, 'reply') && { reply: '[hidden]' }),
      ...(Object.hasOwn(input, 'computer') && { computer: toolLogInput('mcp__computer__computer',
        computer && typeof computer === 'object' && !Array.isArray(computer) ? computer as Record<string, unknown> : {}, true) })
    }
  }
  if (name === 'mcp__task__ask_user') return { question: '[hidden]' }
  if (name === 'mcp__approval__ask_approval' || name === 'mcp__computer__ask_approval') {
    return { action: '[hidden]', detail: '[hidden]' }
  }
  // Discard unexpected properties too. This runs before schema validation.
  if (name === 'mcp__computer__inspect_field')
    return { application: '[text hidden]', window: '[text hidden]', name: '[text hidden]', expected_value: '[text hidden]' }
  if (name === 'mcp__computer__inspect_field_at') return { expected_value: '[text hidden]' }
  if (name === 'mcp__computer__write_field') return { token: '[hidden]', text: '[text hidden]' }
  if (name === 'mcp__computer__computer') {
    // Validation happens after journaling, so also mask malformed actions.
    if (!Array.isArray(input.actions)) return { actions: [] }
    const actions = input.actions.map(action => {
      const parsed = actionSchema.safeParse(action)
      if (!parsed.success) return '[invalid action]'
      if (planning) {
        const { data } = parsed
        return data.kind === 'pointer_path' ? { kind: data.kind, mode: data.mode } : { kind: data.kind }
      }
      if (action.kind === 'fill_field') return { kind: 'fill_field', text: '[text hidden]' }
      const logged = { ...action }
      if ('text' in logged) logged.text = '[text hidden]'
      if ('combo' in logged) logged.combo = pressedLabel(String(action.combo))
      maskExpectation(logged)
      return logged
    })
    return { actions }
  }
  // Observation takes no logged arguments. Unknown tools can carry the
  // same sensitive nested arguments as a misspelled plan or computer call.
  if (planning) return {}
  if (name.startsWith('mcp__computer__')) {
    const logged = { ...input }
    for (const key of ['application', 'window', 'name', 'section', 'expected_value', 'token', 'text'])
      if (Object.hasOwn(input, key)) logged[key] = '[text hidden]'
    if (name === 'mcp__computer__press_keys') logged.combo = pressedLabel(String(input.combo ?? ''))
    maskExpectation(logged)
    return logged
  }
  switch (name) {
    case 'mcp__browser__type':
      return { ref: input.ref, text: '[text hidden]', submit: input.submit === true }
    case 'mcp__browser__press':
      return { keys: pressedLabel(String(input.keys ?? '')) }
    case 'mcp__browser__evaluate':
      return { code: '[script hidden]' }
    default:
      return input
  }
}

// Summarize intent before minimal mode drops the inputs. Even a malformed call
// can contain private text. Use only fixed labels and array lengths here.
const inputLabels = new Map([
  ['click', 'click'], ['move_mouse', 'move pointer'], ['scroll', 'scroll'], ['drag', 'drag'],
  ['pointer_path', 'trace path'], ['type_text', 'type text'], ['press_keys', 'press keys'], ['fill_field', 'fill field']
])

function describeBatch(input: unknown): string {
  const batch = input && typeof input === 'object' && 'batch' in input ? input.batch : input
  if (!batch || typeof batch !== 'object') return 'unrecognized input batch'
  if ('strokes' in batch && Array.isArray(batch.strokes))
    return 'draw ' + batch.strokes.length + (batch.strokes.length === 1 ? ' stroke' : ' strokes')
  if (!('actions' in batch) || !Array.isArray(batch.actions) || !batch.actions.length) return 'unrecognized input batch'
  return batch.actions.map(action => {
    if (action?.kind === 'pointer_path' && action.mode === 'drag') return 'draw path'
    return inputLabels.get(action?.kind) ?? 'unknown action'
  }).join(' → ')
}

export function decisionSummary(calls: { name: string; input: Record<string, unknown>; invalid?: string }[], reply: boolean) {
  if (!calls.length) return reply ? 'Reply to user' : 'No action or reply'
  return calls.map(({ name, input, invalid }) => {
    if (invalid) return 'Malformed tool call'
    switch (name) {
      case 'mcp__computer__look_at_screen': return 'Inspect screen'
      case 'mcp__computer__computer': return 'Proposal · ' + describeBatch(input)
      case 'mcp__plan__update_plan': return 'Update plan' + (input.computer ? ' · propose ' + describeBatch(input.computer)
        : input.reply != null ? ' and reply' : '')
      case 'mcp__task__ask_user': return 'Ask for clarification'
      case 'mcp__approval__ask_approval':
      case 'mcp__computer__ask_approval': return 'Request approval'
      case 'mcp__computer__inspect_field':
      case 'mcp__computer__inspect_field_at': return 'Inspect field'
      case 'mcp__computer__write_field': return 'Write to field'
      default: return 'Other tool request'
    }
  }).join(' · ')
}
