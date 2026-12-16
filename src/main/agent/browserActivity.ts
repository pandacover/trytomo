import { SECRET_REF } from '@shared/asks'
import { scrubSecrets, shownText } from './secrets'

// Activity, approvals and the session journal can be written before a live target
// is resolved. Only an entire saved-secret placeholder is safe to name here.
const placeholder = new RegExp('^' + SECRET_REF.source + '$')
export const typedLabel = (text: string) => placeholder.test(text) ? shownText(text) : '[text hidden]'

// Individual printable keys can reconstruct a password or a split verification code.
const shortcut = /^(?:(?:alt|option|control|ctrl|meta|cmd|command|win|super|shift)\+)*(?:enter|return|tab|escape|esc|backspace|delete|del|insert|ins|(?:arrow)?(?:up|down|left|right)|home|end|pageup|pgup|pagedown|pgdn|space|spacebar|f(?:[1-9]|1[0-2]))$|^(?:ctrl|control|cmd|command|meta|alt)\+[a-z]$/i
export const pressedLabel = (keys: string) => shortcut.test(keys) ? keys : '[key hidden]'

/** The original arguments go to permission checks and dispatch only. */
export const toolLogInput = (name: string, input: Record<string, unknown>): Record<string, unknown> => {
  if (name === 'mcp__approval__ask_approval' || name === 'mcp__computer__ask_approval') {
    const { action, detail } = input
    return { action: typeof action === 'string' ? scrubSecrets(action) : action, detail: typeof detail === 'string' ? scrubSecrets(detail) : detail }
  }
  if (name.startsWith('mcp__computer__')) {
    // Any desktop action can check a field value, even a window switch or a
    // Tab key. Keep the check intact for dispatch and mask its journal copy.
    const logged = { ...input }
    if (name === 'mcp__computer__type_text') logged.text = typedLabel(String(input.text ?? ''))
    if (name === 'mcp__computer__press_keys') logged.combo = pressedLabel(String(input.combo ?? ''))
    const check = input.expect
    if (check && typeof check === 'object' && 'value' in check)
      logged.expect = { ...check, value: '[text hidden]' }
    return logged
  }
  switch (name) {
    case 'mcp__browser__type':
      return { ref: input.ref, text: typedLabel(String(input.text ?? '')), submit: input.submit === true }
    case 'mcp__browser__press':
      return { keys: pressedLabel(String(input.keys ?? '')) }
    case 'mcp__browser__evaluate':
      return { code: '[script hidden]' }
    default:
      return input
  }
}
