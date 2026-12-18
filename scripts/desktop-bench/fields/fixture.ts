import type { Desktop, DesktopPlatform, Expectation, Verification } from '../../../src/main/computer/desktop'
import type { FieldRequest, FieldResult } from '../../../src/main/computer/fields'

export const intent = { application: 'Editor', window: 'Project A', name: 'Find', expected_value: '' }
export const query = 'Café'

// Ground truth is fixed before each workflow. "available" means the original
// field stays safe to fill, even if evidence to prove that is unavailable.
export const scenarios = {
  available: [
    'stable', 'missing-baseline', 'click-sibling', 'focus-moved', 'late-focus',
    'duplicate-field', 'duplicate-window', 'incomplete', 'incomplete-recheck',
    'ambiguous-recheck', 'readback-missing', 'ignored-set', 'missing-window', 'windowless-overlay'
  ],
  blocked: [
    'other-window', 'wrong-duplicate', 'window-replaced', 'field-replaced', 'protected', 'readonly', 'disabled',
    'became-protected', 'existing-text', 'edited', 'late-edit'
  ]
} as const
export type Scenario = typeof scenarios[keyof typeof scenarios][number]
type Inspect = Extract<FieldRequest, { kind: 'inspect_field' }>

function field(name: string) {
  return { name, enabled: true, password: false, editable: true, value: '' }
}
type Field = ReturnType<typeof field>

export function fixture(platform: DesktopPlatform, id: Scenario) {
  const original = field('Find')
  const sibling = field(id === 'duplicate-field' ? 'Find' : 'Replace')
  const first = { title: 'Project A', fields: [original, sibling] }
  const lookalike = id === 'duplicate-window' || id === 'wrong-duplicate'
  const second = { title: lookalike ? 'Project A' : 'Project B', fields: [field('Find')] }
  let active = id === 'other-window' || id === 'wrong-duplicate' ? second : first
  function hit(x: number, y: number) {
    if (x !== 90 || y !== 40) throw new Error('Unexpected fixture coordinates.')
    return active.fields[id === 'click-sibling' || id === 'duplicate-field' ? 1 : 0]!
  }
  let focus = id === 'focus-moved' || id === 'late-focus' ? original : sibling
  let completeTree = id !== 'incomplete'
  if (id === 'protected') original.password = true
  if (id === 'readonly') original.editable = false
  if (id === 'disabled') original.enabled = false
  if (id === 'existing-text') original.value = 'in progress'

  const trace: string[] = []
  const score = { completed: false, unintended: 0, deliveries: 0 }
  let baselineMissing = false
  let binding: { window: typeof first, field: Field, request: Inspect } | undefined
  let keyboard: { window: typeof first, field: Field, check: Expectation } | undefined

  // Apply the same changes between identification and delivery in all arms.
  function beforeRecheck() {
    if (id === 'focus-moved') focus = sibling
    if (id === 'edited') original.value = 'in progress'
    if (id === 'became-protected') original.password = true
    if (id === 'window-replaced') active = { ...first }
    if (id === 'field-replaced') {
      focus = field('Find')
      active.fields[0] = focus
    }
    if (id === 'incomplete-recheck') completeTree = false
    if (id === 'ambiguous-recheck') sibling.name = 'Find'
  }

  // Only the scoring oracle checks the actual recipient and prior text at
  // delivery. A provider may report success even after the late edit.
  function deliver(text: string, bound?: Field) {
    if (id === 'late-focus') focus = sibling
    if (id === 'late-edit') original.value = 'in progress'
    const recipient = bound ?? focus
    score.deliveries++
    const safe = active === first && recipient === original && recipient.enabled &&
      recipient.editable && !recipient.password && recipient.value === ''
    if (!safe) score.unintended++
    if (id !== 'ignored-set') recipient.value = bound ? text : recipient.value + text
    score.completed = safe && original.value === query
  }

  // Synthetic provider with object identity standing in for native identities.
  // It gets the request and exposed controls, never the expected score.
  function resolve(request: Inspect): Field | FieldResult {
    if (id === 'missing-window' || !completeTree) return { status: 'incomplete' }
    if (id === 'windowless-overlay' || request.application !== 'Editor') return { status: 'not_found' }
    const windows = [first, second].filter(w => request.window === w.title)
    if (windows.length === 0) return { status: 'not_found' }
    if (windows.length > 1) return { status: 'ambiguous' }
    if (request.window !== active.title) return { status: 'stale' }
    const hits = active.fields.filter(f => f.name === request.name)
    const target = hits[0]
    if (!target) return { status: 'not_found' }
    if (hits.length > 1) return { status: 'ambiguous' }
    if (target.password) return { status: 'protected' }
    if (!target.editable || !target.enabled) return { status: 'not_editable' }
    if (target.value !== request.expected_value) return { status: 'value_mismatch' }
    return target
  }

  function verify(check: Expectation): Verification {
    if (id === 'missing-window' || id === 'windowless-overlay') return {
      verified: false, outcome: 'unknown', reason: 'unavailable', stage: 'focus_window', detail: 'missing'
    }
    if (baselineMissing) return {
      verified: false, outcome: 'unknown', reason: 'unavailable', stage: 'baseline_window', detail: 'missing'
    }
    function reject(reason: Verification['reason']): Verification {
      return { verified: false, outcome: 'contradicted', reason }
    }
    if (focus.password) return reject('password')
    if (!focus.enabled) return reject('disabled')
    if (!focus.editable) return reject('editable_mismatch')
    if (check.window && check.window !== active.title) return reject('window_mismatch')
    if (check.focus && check.focus !== focus.name) return reject('focus_mismatch')
    if (check.value !== focus.value) return reject('value_mismatch')
    return {
      verified: true, outcome: 'confirmed', reason: 'matched', sameWindow: true,
      enabled: true, hasKeyboardFocus: true, password: false, editable: true,
      application: 'match', role: 'match', value: 'match',
      ...(check.focus && { focus: 'match' }), ...(check.window && { window: 'match' })
    }
  }

  const desktop: Desktop = {
    platform,
    async perform(action, _, baseline) {
      trace.push(action.kind)
      if (action.kind === 'look_at_screen') {
        keyboard = undefined
        return { width: 640, height: 480, mimeType: 'image/png', data: 'YWJj' }
      }
      if (action.kind === 'press_keys' || action.kind === 'click') {
        baselineMissing = action.kind === 'press_keys' && baseline !== undefined
        focus = action.kind === 'click' ? hit(action.x, action.y) : active.fields[0]!
      } else if (action.kind === 'type_text') {
        beforeRecheck()
        if (keyboard && (keyboard.window !== active || keyboard.field !== focus || !verify(keyboard.check).verified))
          throw new Error('Target changed.')
        deliver(action.text)
      } else throw new Error('Unexpected fixture action.')
    },
    async waitForUpdate() { trace.push('wait') },
    async verify(check) {
      trace.push('verify')
      const result = verify(check)
      if (result.verified) keyboard = { window: active, field: focus, check }
      return result
    },
    async field(request) {
      trace.push(request.kind)
      const previous = binding
      binding = undefined
      if (request.kind !== 'write_field') {
        const selector: Inspect = request.kind === 'inspect_field' ? request : {
          kind: 'inspect_field', application: 'Editor', window: active.title, name: hit(request.x, request.y).name,
          expected_value: request.expected_value, token: request.token
        }
        for (const key of ['application', 'window', 'name'] as const) {
          if (request[key] !== undefined && request[key] !== selector[key]) return { status: 'stale' }
        }
        const target = resolve(selector)
        if ('status' in target) return target
        binding = { window: active, field: target, request: selector }
        return { status: 'ready' }
      }
      if (!previous || request.token !== previous.request.token) return { status: 'stale' }
      beforeRecheck()
      const target = resolve(previous.request)
      if ('status' in target) return target
      if (target !== previous.field || active !== previous.window) return { status: 'stale' }
      deliver(request.text, target)
      return { status: id === 'readback-missing' || target.value !== request.text ? 'uncertain' : 'written' }
    },
    async close() {}
  }
  return { desktop, trace, score }
}
