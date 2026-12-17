import { expectation } from '../../computer/desktop'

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
export const toolLogInput = (name: string, input: Record<string, unknown>): Record<string, unknown> => {
  if (name === 'mcp__approval__ask_approval' || name === 'mcp__computer__ask_approval') {
    return { action: '[hidden]', detail: '[hidden]' }
  }
  if (name === 'mcp__computer__computer') {
    // Validation happens after journaling, so also mask malformed actions.
    if (!Array.isArray(input.actions)) return { actions: [] }
    const actions = input.actions.map(action => {
      if (!action || typeof action !== 'object' || Array.isArray(action)) return '[invalid action]'
      const logged = { ...action }
      if ('text' in logged) logged.text = '[text hidden]'
      if ('combo' in logged) logged.combo = pressedLabel(String(action.combo))
      maskExpectation(logged)
      return logged
    })
    return { actions }
  }
  if (name.startsWith('mcp__computer__')) {
    const logged = { ...input }
    if (name === 'mcp__computer__type_text') logged.text = '[text hidden]'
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
