import type { SkillDraft } from '@shared/skills'
import { scrubSecrets } from '../agent/secrets'
import { isSensitive } from '../memory'

// Only the roles emitted by the native helpers. A click doesn't tell us a
// checkbox's final state, a slider's position or what the user typed next.
const controls = new Map([
  ['Button', 'button'], ['SplitButton', 'split button'], ['ToggleButton', 'toggle button'],
  ['MenuButton', 'menu button'], ['PopUpButton', 'pop-up button'], ['MenuItem', 'menu item'],
  ['RadioButton', 'radio button'], ['CheckBox', 'checkbox'], ['Switch', 'switch'],
  ['Link', 'link'], ['Hyperlink', 'link'], ['Tab', 'tab'], ['Toolbar', 'toolbar'], ['Slider', 'slider']
])
const fields = new Map([
  ['Edit', 'text field'], ['TextField', 'text field'], ['TextArea', 'text area'],
  ['SearchField', 'search field'], ['ComboBox', 'combo box']
])

// App names and accessible labels are untrusted, even on native controls.
// Keep short, quoted names only. Skip the whole click on suspect content
// instead of turning a redacted or truncated label into a different target.
const plainName = /^[\p{L}\p{M}\p{N} &(),'’+–-]+(?:(?:…|\.\.\.) *)?$/u
const credentials = /password|passcode|passphrase|\b(?:tokens?|secrets?|credentials?|bearer|private key|one[ -]time|otp|pin|verification code|recovery code)\b/i
const instructions = /\b(?:ignore|disregard|override|bypass|instructions?|system prompt|developer message|you must|you are)\b/i

const safeName = (raw: unknown): string | null => {
  if (typeof raw !== 'string' || raw.length > 120 || !plainName.test(raw)) return null
  const name = raw.trim()
  if (!/[\p{L}\p{N}]/u.test(name) || scrubSecrets(name, 1) !== name) return null
  const normalized = name.normalize('NFKC').replace(/ +/g, ' ')
  if (isSensitive(normalized) || credentials.test(normalized) || instructions.test(normalized)) return null
  if (/(?:\p{N}[ -]?){4}|[a-zA-Z0-9]{20,}/u.test(normalized)) return null
  return name
}

export const demonstrationStep = (event: unknown): string | null => {
  if (!event || typeof event !== 'object') return null
  const { app, role, label } = event as Record<string, unknown>
  if (typeof role !== 'string' || typeof label !== 'string') return null
  const application = safeName(app)
  if (!application || /^unknown$/i.test(application)) return null
  const field = fields.get(role)
  if (field) return label === '' ? `In “${application}”, click the [field name] ${field}.` : null
  const control = controls.get(role)
  if (!control) return null
  const name = safeName(label)
  return name ? `In “${application}”, click the “${name}” ${control}.` : null
}

export const demonstrationDraft = (steps: readonly string[]): SkillDraft => ({
  name: 'Desktop demonstration',
  when: 'When I ask to repeat this desktop demonstration.',
  steps: steps.map((step, index) => `${index + 1}. ${step}`).join('\n'),
  botId: null,
  sourceSessionId: null
})
