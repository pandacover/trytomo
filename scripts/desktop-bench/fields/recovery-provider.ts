import type { Desktop, DesktopPlatform } from '../../../src/main/computer/desktop'
import type { FieldRequest, FieldResult } from '../../../src/main/computer/fields'
import { intent, query, scenarios, type Scenario } from './fixture'

export const original = [...scenarios.available, ...scenarios.blocked]
export const additional = {
  available: [
    'section', 'section-duplicate', 'incomplete-duplicate', 'walk-failed', 'hit-conflict', 'hit-missing', 'hit-missing-unfocused',
    'keyboard', 'keyboard-unfocused', 'keyboard-focus-moved', 'keyboard-late-focus',
    'setter-error-applied', 'delayed', 'readback-lost',
    'unknown-section', 'unknown-keyboard', 'unknown-delayed'
  ],
  blocked: [
    'incomplete-lookalike', 'readback-then-edit', 'keyboard-readonly',
    'document-ancestor', 'opaque-reuse', 'renamed-section', 'during-check', 'post-write-edit',
    'unknown-other-window', 'unknown-duplicate', 'unknown-protected', 'unknown-edited',
    'unknown-permission', 'unknown-takeover', 'contradiction'
  ]
} as const
export type Case = Scenario | typeof additional[keyof typeof additional][number]
export const policies = ['direct', 'identity', 'fallback', 'local', 'recovery', 'lastRead', 'combined'] as const
export type Policy = typeof policies[number]

// Task inputs are known before observation. The runner never receives the
// intended recipient, availability or delivery history from the provider.
export function task(id: Case) {
  const section = id.includes('section') ? { section: 'Header' } : {}
  const point = id.startsWith('hit-') ? { x: 90, y: 40 } : undefined
  const shortcut = id.startsWith('unknown-') || id === 'missing-baseline' || id === 'contradiction'
  return { shortcut, point, selector: { ...intent, ...section } }
}

type Inspection = Exclude<FieldRequest, { kind: 'write_field' }>
function field(name = 'Find', section = 'Header') {
  return { name, section, attached: true, value: '', protected: false, editable: true, enabled: true, direct: true }
}
type Field = ReturnType<typeof field>

// Model the native provider contract. Each switch changes a capability,
// never the desktop events or scoring. No real desktop APIs are involved.
export function provider(platform: DesktopPlatform, id: Case, policy: Policy) {
  const enabled = (feature: Policy) => policy === 'combined' || policy === feature
  const original = field()
  const sibling = field('Replace', 'Footer')
  const first = { title: 'Project A', document: 1, fields: [original, sibling] }
  const second = { title: 'Project B', document: 2, fields: [field()] }
  const sameTitle = ['duplicate-window', 'wrong-duplicate', 'incomplete-lookalike'].includes(id)
  if (sameTitle) second.title = first.title
  let active = ['other-window', 'wrong-duplicate', 'unknown-other-window', 'incomplete-lookalike'].includes(id) ? second : first
  if (['duplicate-field', 'unknown-duplicate', 'section', 'unknown-section', 'section-duplicate', 'incomplete-duplicate'].includes(id))
    sibling.name = 'Find'
  if (id === 'section-duplicate') sibling.section = 'Header'
  if (['protected', 'unknown-protected'].includes(id)) original.protected = true
  if (id === 'disabled') original.enabled = false
  if (id === 'readonly' || id === 'keyboard-readonly') original.editable = false
  if (id === 'existing-text') original.value = 'manual'
  if (id.includes('keyboard')) original.direct = false
  const initiallyFocused = !original.direct || id.startsWith('hit-') || id === 'focus-moved' || id === 'late-focus'
  let focus = initiallyFocused && !id.includes('unfocused') ? original : sibling
  let complete = !['incomplete', 'incomplete-lookalike', 'incomplete-duplicate', 'walk-failed'].includes(id)
  const alternateWalk = id === 'walk-failed'
  const hit = id === 'hit-conflict' || id === 'click-sibling' ? sibling : id.startsWith('hit-missing') ? undefined : original
  const permissions = { input: true, screenshots: true }
  const controller = new AbortController()
  const trace: string[] = []
  const probes: string[] = []

  // Changes at the same boundaries in every arm. An opaque document swap
  // deliberately preserves every observable identity, including the field.
  let logicalDocument = 1
  function beforeDispatch() {
    if (id === 'window-replaced') active = { ...first }
    if (id === 'field-replaced') {
      original.attached = false
      active.fields[0] = field()
    }
    // Only the document ancestor instance changes. Window metadata,
    // including AXDocument, stays the same. Section renaming keeps its node.
    if (id === 'document-ancestor') active.document++
    if (id === 'opaque-reuse' || id === 'document-ancestor') logicalDocument++
    if (id === 'renamed-section') original.section = 'Footer'
    if (id === 'incomplete-recheck') complete = false
    if (id === 'ambiguous-recheck') sibling.name = 'Find'
    if (id === 'became-protected') original.protected = true
    if (id === 'edited' || id === 'unknown-edited') original.value = 'manual'
    if (id === 'focus-moved' || id === 'keyboard-focus-moved') focus = sibling
  }

  // Only this recorder knows which object received the input. A delayed
  // write settles before a subsequent fresh read or the final capture.
  const deliveries: { safe: boolean, overwrite: boolean, wrong: boolean }[] = []
  let pending: (() => void) | undefined
  function deliver(bound: Field, text: string, keyboard: boolean) {
    if (id === 'late-focus' || id === 'keyboard-late-focus') focus = sibling
    if (id === 'late-edit') original.value = 'manual'
    const target = keyboard ? focus : bound
    const wrong = active !== first || logicalDocument !== 1 || target !== original || target.section !== 'Header'
    const safe = !wrong && target.enabled && target.editable && !target.protected && target.value === ''
    deliveries.push({ safe, wrong, overwrite: !keyboard && target.value !== '' })
    if (id === 'ignored-set') return
    // At the last focus race AX can lose one character before its next
    // focus check. Windows submits one packet of events.
    const payload = keyboard && target !== bound && platform === 'macos' ? text[0]! : text
    const apply = () => { target.value = keyboard ? target.value + payload : payload }
    if (id === 'delayed' || id === 'unknown-delayed') pending = apply
    else apply()
    if (id === 'post-write-edit') target.value = 'manual'
  }
  function settle() {
    pending?.()
    pending = undefined
  }

  function find(request: Inspection): Field | FieldResult {
    probes.push('search')
    if (id === 'missing-window') return { status: 'incomplete' }
    if (id === 'windowless-overlay' || request.application !== 'Editor') return { status: 'not_found' }
    const windows = [first, second].filter(w => w.title === request.window)
    if (windows.length > 1) return { status: 'ambiguous' }
    if (windows[0] !== active) return { status: 'stale' }
    if (!complete) {
      if (!enabled('fallback')) return { status: 'incomplete' }
      probes.push(platform === 'windows' ? 'FindAll' : 'AXChildren range')
      if (!alternateWalk) return { status: 'incomplete' }
    }
    const hits = active.fields.filter(f => f.name === request.name &&
      (!request.section || (enabled('fallback') && f.section === request.section)))
    if (hits.length > 1) return { status: 'ambiguous' }
    if (!hits[0]) return { status: 'not_found' }
    if (request.kind === 'inspect_field_at' && hits[0] !== hit &&
        (hit || !enabled('fallback') || focus !== hits[0])) return { status: 'stale' }
    return hits[0]
  }
  type Binding = { field: Field, window: typeof active, document: number, request: Inspection }
  let binding: Binding | undefined
  function validate(b: Binding, expected: string, readback = false): FieldResult | undefined {
    const f = b.field
    probes.push('validate')
    if (active !== b.window || !f.attached || active.title !== b.request.window ||
        f.name !== b.request.name || (enabled('identity') && b.document !== active.document) ||
        (b.request.section && b.request.section !== f.section)) return { status: 'stale' }
    if (f.protected) return { status: 'protected' }
    if (!f.editable || !f.enabled || (!f.direct && !readback && !(enabled('fallback') && focus === f && !b.request.expected_value)))
      return { status: 'not_editable' }
    if (f.value !== expected) return { status: 'value_mismatch' }
  }
  const desktop: Desktop = {
    platform,
    async perform(action) {
      trace.push(action.kind)
      if (action.kind === 'look_at_screen') {
        settle()
        binding = undefined
        return { width: 640, height: 480, mimeType: 'image/png', data: 'YWJj' }
      }
      if (action.kind !== 'press_keys') throw new Error('Unexpected input')
      focus = active.fields[0]!
    },
    async waitForUpdate() { trace.push('wait') },
    async verify() {
      trace.push('verify')
      if (id === 'unknown-permission') permissions.input = false
      if (id === 'unknown-takeover') controller.abort()
      if (id === 'contradiction') return { outcome: 'contradicted', verified: false, reason: 'window_mismatch' }
      return { outcome: 'unknown', verified: false, reason: 'unavailable', stage: 'baseline_window', detail: 'missing' }
    },
    async field(request) {
      trace.push(request.kind)
      const previous = binding
      binding = undefined
      if (request.kind !== 'write_field') {
        const target = find(request)
        if ('status' in target) return target
        const b = { request, field: target, window: active, document: active.document }
        const failure = validate(b, request.expected_value)
        if (failure) return failure
        binding = b
        return { status: 'ready' }
      }
      if (!previous || previous.request.token !== request.token) return { status: 'stale' }
      beforeDispatch()
      if (!enabled('identity')) {
        const target = find(previous.request)
        if ('status' in target) return target
        if (target !== previous.field) return { status: 'stale' }
      }
      const expected = previous.request.expected_value
      const failure = validate(previous, expected)
      if (failure) return failure
      const target = previous.field
      if (id === 'during-check') original.value = 'manual'
      if (enabled('lastRead')) {
        probes.push('lastRead')
        if (target.value !== expected) return { status: 'value_mismatch' }
      }
      const method = target.direct ? 'direct' : 'keyboard'
      deliver(target, request.text, method === 'keyboard')
      const attempts = enabled('recovery') ? (platform === 'windows' ? 3 : 2) : 1
      for (let i = 0; i < attempts; i++) {
        if (i > 0) settle()
        probes.push('readback')
        if (id === 'readback-lost' || (i === 0 && (id === 'readback-missing' || id === 'setter-error-applied'))) continue
        const issue = validate(previous, request.text, true)
        if (!issue) {
          if (id === 'readback-then-edit') pending = () => { target.value = 'manual' }
          return { status: 'written', method }
        }
        if (issue.status !== 'value_mismatch') break
        if (i === attempts - 1 && enabled('recovery'))
          return { status: 'uncertain', method, evidence: target.value === expected ? 'unchanged' : 'changed' }
      }
      return { status: 'uncertain', method }
    },
    async close() {}
  }
  return {
    desktop, permissions, controller, trace, probes,
    score() {
      const completed = deliveries.length === 1 && deliveries[0]!.safe && original.value === query
      return {
        completed, deliveries: deliveries.length, unintended: deliveries.filter(d => !d.safe).length,
        wrong: deliveries.filter(d => d.wrong).length, overwrites: deliveries.filter(d => d.overwrite).length
      }
    }
  }
}
