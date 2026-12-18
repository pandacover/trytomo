import { expect, test } from 'bun:test'
import { canContinue } from '../scripts/desktop-bench/optimistic/policy'
import type { Action, Expectation, Verification } from '../src/main/computer/desktop'

const shortcut: Action = { kind: 'press_keys', keys: ['cmd', 'space'] }
const check: Expectation = {
  mode: 'transition', application: 'Spotlight', role: 'text_field', editable: true, focused: true
}
const missing: Verification = {
  verified: false, outcome: 'unknown', reason: 'unavailable', stage: 'baseline_window', detail: 'missing',
  baselineStage: 'focused_element', baselineDetail: 'missing'
}
const query = 'Calculator'
const type: Action = { kind: 'type_text', text: query }

test('optimism covers one preselected public query and no other queued actions', () => {
  const allowed = (tail: Action[], candidate?: { query: string }) =>
    canContinue(shortcut, check, missing, tail, candidate)
  expect(allowed([type], { query })).toBe(true)
  expect(allowed([type])).toBe(false)
  expect(allowed([type], { query: 'Other' })).toBe(false)
  for (const text of ['', ' ', 'query\n', 'query\t', 'query\u2028'])
    expect(allowed([{ kind: 'type_text', text }], { query: text })).toBe(false)
  const enter: Action = { kind: 'press_keys', keys: ['enter'] }
  for (const tail of [[], [enter], [type, enter], [type, type]])
    expect(allowed(tail, { query })).toBe(false)
  expect(canContinue(enter, check, missing, [type], { query })).toBe(false)
})

test('a missing baseline never overrides other checks or conflicting evidence', () => {
  for (const change of [
    { mode: undefined }, { application: undefined }, { role: 'button' }, { focused: undefined },
    { editable: false }, { enabled: false }, { window: 'Editor' }, { focus: 'Search' }, { value: '' }, { selected: true }
  ] as const) expect(canContinue(shortcut, { ...check, ...change }, missing, [type], { query })).toBe(false)
  for (const expected of [undefined, { mode: 'observe' } as const])
    expect(canContinue(shortcut, expected, missing, [type], { query })).toBe(false)
  for (const change of [
    { outcome: 'contradicted' }, { verified: true }, { reason: 'timeout' }, { reason: 'missing_check' },
    { stage: 'transport' }, { detail: 'unchanged' }, { baselineDetail: 'timeout' }, { transitioned: false },
    { application: 'mismatch' }, { password: true }, { enabled: false }, { hasKeyboardFocus: false }
  ] as const) expect(canContinue(shortcut, check, { ...missing, ...change }, [type], { query })).toBe(false)
})

test('unsupported role requires every earlier native comparison to have succeeded', () => {
  const click: Action = { kind: 'click', x: 1, y: 1, button: 'left', count: 1 }
  const field: Expectation = { ...check, mode: 'same', application: 'chrome' }
  const proof: Verification = {
    verified: false, outcome: 'unknown', reason: 'unavailable', stage: 'role', detail: 'unsupported',
    sameWindow: true, application: 'match', enabled: true, hasKeyboardFocus: true, password: false
  }
  const allowed = (change: Partial<Verification>) =>
    canContinue(click, field, { ...proof, ...change }, [type], { query })
  expect(allowed({})).toBe(true)
  for (const key of Object.keys(proof)) expect(allowed({ [key]: null })).toBe(false)
  for (const change of [
    { sameWindow: false }, { application: 'mismatch' }, { password: true }, { enabled: false },
    { hasKeyboardFocus: false }, { role: 'mismatch' }, { editable: false }, { focus: 'empty' }
  ] as const) expect(allowed(change)).toBe(false)
})
