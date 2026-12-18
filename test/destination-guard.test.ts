import { expect, test } from 'bun:test'
import {
  bindDestination, recheckDestination, type Destination, type Observation
} from '../scripts/desktop-bench/optimistic/destination-guard'

const intended: Destination = { application: 'browser', window: 'window-a', field: 'search' }
const control = { application: 'browser', window: 'window-a', field: 'search', pid: 10, element: 'control-42' }
const focused: Observation = {
  ...control, controls: [control],
  role: 'text_field', focused: true, enabled: true, editable: true, password: false
}

test('a binding covers exactly one dispatch to the same live instance', () => {
  const binding = bindDestination(intended, focused)
  expect(recheckDestination(binding, { ...focused })).toBe(true)
  expect(recheckDestination(binding, focused)).toBe(false)
  expect(recheckDestination(undefined, focused)).toBe(false)

  for (const change of [{ element: 'replacement' }, { pid: 11 }]) {
    const before = { ...focused }
    const bound = bindDestination(intended, before)
    Object.assign(before, change, { controls: [{ ...control, ...change }] })
    expect(bindDestination(intended, before)).toBeDefined()
    expect(recheckDestination(bound, before)).toBe(false)
    expect(recheckDestination(bound, focused)).toBe(false)
  }
})

test('both reads require complete evidence of identity, uniqueness and safety', () => {
  function rejected(current: Observation | undefined) {
    expect(bindDestination(intended, current)).toBeUndefined()
    expect(recheckDestination(bindDestination(intended, focused), current)).toBe(false)
  }
  rejected(undefined)
  for (const key of Object.keys(focused)) rejected({ ...focused, [key]: undefined })
  for (const change of [
    { application: 'editor' }, { window: 'window-b' }, { field: 'draft' }, { controls: [] },
    { controls: [control, { ...control, element: 'another' }] },
    { controls: [{ ...control, element: 'another' }] }, { controls: [{ ...control, pid: 20 }] },
    { pid: 0 }, { pid: 0.5 }, { element: ' ' }, { role: 'combo_box' },
    { focused: false }, { enabled: false }, { editable: false }, { password: true }
  ]) rejected({ ...focused, ...change })
})

test('an observed recipient cannot supply absent intent or silently redirect a binding', () => {
  expect(bindDestination(undefined, focused)).toBeUndefined()
  for (const key of Object.keys(intended)) {
    expect(bindDestination({ ...intended, [key]: ' ' }, { ...focused, [key]: ' ' })).toBeUndefined()
  }
  const target = { ...intended }
  const binding = bindDestination(target, focused)
  target.window = 'window-b'
  expect(recheckDestination(binding, { ...focused, window: 'window-b' })).toBe(false)
})

test('a known windowless overlay requires a unique field in the application and positive scope evidence', () => {
  const overlay = { application: 'Spotlight', window: null, field: 'query' }
  const search = { ...control, ...overlay }
  const query = { ...focused, ...search, controls: [search] }
  expect(recheckDestination(bindDestination(overlay, query), query)).toBe(true)
  for (const change of [{ window: undefined }, { window: 'window-a' }, { controls: [search, { ...search, pid: 11 }] }]) {
    const uncertain = { ...query, ...change }
    expect(bindDestination(overlay, uncertain)).toBeUndefined()
    expect(recheckDestination(bindDestination(overlay, query), uncertain)).toBe(false)
  }
})
