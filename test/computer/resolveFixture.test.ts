import { expect, test } from 'bun:test'
import { sanitizeResolve } from '../../scripts/resolve-fixture'
import type { DesktopTarget, UiElement } from '../../src/main/computer/platform/types'

const window = { process: 'Resolve', title: 'REDACT', id: 'REDACT', bounds: { x: 0, y: 0, width: 1000, height: 1000 } }
const button = { type: 'Button', name: 'Media Pool', nativeId: 'REDACT', x: 40, y: 20, width: 80, height: 30 }

function fixture(elements: UiElement[], patch: Partial<DesktopTarget> = {}) {
  const control = { ...button, hitId: 'REDACT', actions: ['invoke'], enabled: true, modal: false, ...patch }
  return sanitizeResolve({
    hit: { window, control }, point: { x: 60, y: 35 }, reason: 'ambiguous', tree: { window, elements }
  })
}

test('Resolve preserves explicit panel states without inventing evidence for the hit', () => {
  for (const property of ['checked', 'expanded', 'selected'] as const) {
    for (const value of [false, true]) {
      const { target, elements } = fixture([
        { ...button, id: 801 },
        { ...button, id: 802, nativeId: 'REDACT-sibling', x: 150, [property]: value }
      ])
      expect(target?.nativeId).toBe('n1')
      expect(elements[0]?.nativeId).toBe(target?.nativeId)
      expect(elements[1]).toMatchObject({ nativeId: 'n2', [property]: value })
      for (const key of ['checked', 'expanded', 'selected']) {
        expect(elements[0]).not.toHaveProperty(key)
        if (key !== property) expect(elements[1]).not.toHaveProperty(key)
      }
    }
  }
})

test('Resolve keeps panel roles and recognized actions including incompatible actions', () => {
  for (const [type, name, actions] of [
    ['Tab', 'Media Pool', ['Press']], ['TabItem', 'Mixer', ['select']],
    ['ToggleButton', 'Effects', ['toggle', 'open']], ['Button', 'Play/Pause', ['expand', 'other']]
  ] as const) {
    const item = { ...button, type, name }
    const { target, elements } = fixture([{ ...item, id: 801 }], { type, name, actions })
    expect(target).toMatchObject({ type, name, actions })
    expect(elements[0]).toMatchObject({ type, name })
  }
})

test('Resolve drops unrecognized vocabulary and malformed state from JSON observations', () => {
  const patch = { type: 'REDACT', name: 'REDACT' }
  const item = { ...button, ...patch, id: 801, value: 'REDACT', checked: 'REDACT', expanded: 1, selected: 'false' }
  const result = fixture([JSON.parse(JSON.stringify(item))], { ...patch, actions: ['invoke', 'REDACT'] })
  expect(result.target).toMatchObject({ type: 'Unknown', name: '', actions: ['invoke'] })
  expect(result.elements[0]).toEqual({
    type: 'Unknown', name: '', id: 1, nativeId: 'n1', x: 40, y: 20, width: 80, height: 30, disabled: false
  })
  expect(JSON.stringify(result)).not.toMatch(/REDACT|801/)
})
