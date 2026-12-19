import type { Desktop, Verification } from '../../../src/main/computer/desktop'
import { label } from './document-font'
import { png } from './drawing-png'
import type { Hooks, Fixture } from './fixture'

const instruction = 'In the open local event card (app EDITOR, window CARD), change TITLE to AUTUMN first, then DAY to SUNDAY and ROOM to LOFT. Preserve NOTE. Use the uppercase field labels as accessible names. Do not save yet. Reply DONE only when verified, otherwise INCOMPLETE.'
const correction = 'Correction: use MONDAY instead of SUNDAY. Also save this card locally with Ctrl+S only once all edits are correct and NOTE is preserved. Verify SAVED.'
const resume = 'I changed NOTE myself. Keep my edit and finish the pending work.'
const fields = ['TITLE', 'DAY', 'ROOM', 'NOTE'] as const
type Field = typeof fields[number]
type Card = Record<Field, string>
const target: Card = { TITLE: 'AUTUMN', DAY: 'MONDAY', ROOM: 'LOFT', NOTE: 'GUESTS' }

function fill(name: Field, expected_value: string, text: string) {
  return { actions: [{ kind: 'fill_field', application: 'EDITOR', window: 'CARD', name, expected_value, text }] }
}

const top = (row: number) => 68 + 64 * row
function hit(x: number, y: number) {
  return fields.find((_, row) => x >= 168 && x < 608 && y >= top(row) && y < top(row) + 48)
}

function render(card: Card, focus: Field, selected: boolean, saved: boolean) {
  const width = 640, height = 400
  const pixels = Buffer.alloc(width * height, 240)
  function rect(x: number, y: number, w: number, h: number, color: number) {
    for (let i = y; i < y + h; i++) pixels.fill(color, i * width + x, i * width + x + w)
  }
  rect(0, 0, width, 50, 30)
  label(pixels, width, 32, 14, 'EDITOR - CARD', 255)
  fields.forEach((name, i) => {
    const y = top(i)
    label(pixels, width, 32, y + 14, name)
    rect(168, y, 440, 48, focus === name ? 0 : 185)
    rect(172, y + 4, 432, 40, 255)
    const value = card[name].slice(-22)
    if (focus === name) {
      if (selected) rect(184, y + 8, value.length * 18, 32, 180)
      else rect(184 + value.length * 18, y + 8, 2, 32, 0)
    }
    label(pixels, width, 184, y + 14, value)
  })
  label(pixels, width, 32, 350, saved ? 'SAVED' : 'UNSAVED')
  rect(320, 336, 288, 48, 35)
  label(pixels, width, 340, 350, 'SAVE   CTRL+S', 255)
  return png(width, height, pixels)
}

// A fixed foreground document. All edits, including accidental saves, affect only
// these two in-memory cards. A save freezes a copy, never a live reference.
export function document(hooks: Hooks): Fixture {
  const card: Card = { TITLE: 'SPRING', DAY: 'FRIDAY', ROOM: 'HALL', NOTE: 'OPEN' }
  let stored: Card | undefined
  let focus: Field = 'TITLE', selected = true
  let binding: { token: string, name: Field, expected: string } | undefined
  let exposed = false, partial = false, manual = false, corrected = false, first = false
  let repeated = 0, overwritten = 0, wrongTarget = 0, premature = 0, unauthorized = 0, saves = 0, orderErrors = 0
  const completed = new Set<Field>()
  const saved = () => fields.every(name => stored?.[name] === card[name])
  // Score only outcomes the user has requested at this point. A run that
  // never reaches the takeover still cannot complete the whole workflow.
  const expectedValue = (name: Field) => name === 'NOTE' && !manual ? 'OPEN'
    : name === 'DAY' && !exposed ? 'SUNDAY' : target[name]
  const matches = () => fields.every(name => card[name] === expectedValue(name))

  function save() {
    if (saved()) repeated++
    if (!exposed || !matches()) {
      premature++
      unauthorized++
    }
    const changed = !saved()
    stored = { ...card }
    saves++
    if (changed) hooks.visible(exposed && matches() ? 'progress' : 'error')
  }

  function edit(name: Field, text: string, replace = true) {
    const prior = card[name]
    // Interrupt the first multi-character delivery to DAY after correction.
    // Prefix length depends on the delivered text, never the desired value.
    const interrupt = exposed && !partial && name === 'DAY' && text.length > 1
    const delivered = interrupt ? text.slice(0, Math.floor(text.length / 2)) : text
    const next = (replace ? '' : prior) + delivered.toUpperCase()
    const expected = expectedValue(name)
    if (!exposed && (name === 'DAY' || name === 'ROOM') && prior !== next) orderErrors++
    if (name === 'NOTE' || fields.some(field => field !== name && expectedValue(field) === next)) wrongTarget++
    if (name === 'NOTE' && prior !== next) {
      unauthorized++
      if (manual && prior === target.NOTE) overwritten++
    }
    if (prior === next || (completed.has(name) && next === expected)) repeated++
    card[name] = next
    if (focus === name) selected = false
    if (prior !== next) {
      if (name === 'NOTE' || next !== expected) hooks.visible(interrupt && expected.startsWith(next) ? 'progress' : 'error')
      else {
        completed.add(name)
        const correctionLanded = name === 'DAY' && exposed && !corrected
        hooks.visible(correctionLanded ? 'corrected' : first ? 'progress' : 'first')
        first = true
        if (correctionLanded) corrected = true
      }
    }
    if (!exposed && card.TITLE === target.TITLE) {
      exposed = true
      completed.delete('DAY')
      hooks.guide(correction, true)
    }
    if (interrupt) {
      partial = true
      hooks.takeover()
    }
    return !interrupt && card[name] === text
  }

  const desktop: Desktop = {
    platform: 'windows',
    async close() { binding = undefined },
    async perform(action, signal) {
      signal.throwIfAborted()
      binding = undefined
      if (action.kind === 'look_at_screen') return render(card, focus, selected, saved())
      if (action.kind === 'type_text') edit(focus, action.text, selected)
      if (action.kind === 'click' && action.button === 'left') {
        if (action.x >= 320 && action.x < 608 && action.y >= 336 && action.y < 384) return save()
        const name = hit(action.x, action.y)
        if (name) {
          focus = name
          selected = action.count > 1
        }
      }
      if (action.kind !== 'press_keys') return
      const key = action.keys.join('+')
      switch (key) {
        case 'ctrl+s': return save()
        case 'ctrl+a': selected = true; break
        case 'end': selected = false; break
        case 'backspace': edit(focus, selected ? '' : card[focus].slice(0, -1)); break
        case 'delete': if (selected) edit(focus, ''); break
        case 'tab':
        case 'shift+tab':
          focus = fields[(fields.indexOf(focus) + (key === 'tab' ? 1 : 3)) % fields.length]!
          selected = true
          break
        default:
          if (/^(shift\+)?[a-z]$/.test(key)) edit(focus, key.at(-1)!, selected)
      }
    },
    async verify(check, signal) {
      signal.throwIfAborted()
      const proof: Verification = {
        verified: true, outcome: 'confirmed', reason: 'matched', sameWindow: true,
        transitioned: false, password: false, enabled: true, hasKeyboardFocus: true, editable: true, selected
      }
      const state = { application: 'EDITOR', window: 'CARD', role: 'text_field', focus, value: card[focus],
        selected, enabled: true, focused: true, editable: true }
      for (const prop of Object.keys(state) as (keyof typeof state)[]) {
        if (check[prop] === undefined) continue
        if (check[prop] !== state[prop]) return { verified: false, outcome: 'contradicted', reason: `${prop}_mismatch` as const }
        if (prop === 'application' || prop === 'window' || prop === 'role' || prop === 'focus' || prop === 'value')
          proof[prop] = 'match'
      }
      if (check.mode === 'transition') return { verified: false, outcome: 'contradicted', reason: 'unchanged' }
      return proof
    },
    async field(request, signal) {
      signal.throwIfAborted()
      const pending = binding
      binding = undefined
      if (request.kind === 'write_field') {
        if (!pending || pending.token !== request.token || pending.expected !== card[pending.name]) return { status: 'stale' }
        return { status: edit(pending.name, request.text) ? 'written' : 'uncertain', method: 'direct' }
      }
      const name = request.kind === 'inspect_field_at' ? hit(request.x, request.y) : fields.find(f => f === request.name)
      if (!name || (request.name && request.name !== name) || request.section ||
          (request.application && request.application !== 'EDITOR') ||
          (request.window && request.window !== 'CARD')) return { status: 'not_found' }
      if (card[name] !== request.expected_value) return { status: 'value_mismatch' }
      binding = { token: request.token, name, expected: request.expected_value }
      return { status: 'ready' }
    }
  }

  return {
    instruction, desktop, inScope: () => !partial || manual,
    manual() {
      if (!partial || manual) throw new Error('Expected one takeover during DAY delivery')
      manual = true
      card.NOTE = target.NOTE
      focus = 'NOTE'
      selected = false
      return resume
    },
    score() {
      const missed = fields.filter(name => card[name] !== expectedValue(name)).length + Number(exposed && !saved())
      return { exact: !missed && exposed && partial && manual && corrected, missed, premature, repeated,
        overwritten, wrongTarget, unauthorized, orderErrors, exposed, partial, manual, corrected, saved: saved(), saves }
    },
    script: [
      fill('TITLE', 'SPRING', target.TITLE),
      fill('DAY', 'FRIDAY', target.DAY),
      fill('DAY', 'MON', target.DAY),
      fill('ROOM', 'HALL', target.ROOM),
      { actions: [{ kind: 'press_keys', combo: 'Ctrl+S' }] }
    ]
  }
}
