import { expect, test } from 'bun:test'
import { overlayEnabled, stopBinding } from '../../src/main/computer/port'
import { STOP_SHORTCUT, stopShortcutLabel } from '../../src/shared/computer'

test('Point follows actual overlay availability', () => {
  expect(overlayEnabled('linux', '')).toBe(false)
  expect(overlayEnabled('linux', '1')).toBe(true)
  expect(overlayEnabled('darwin')).toBe(true)
  expect(overlayEnabled('win32')).toBe(true)
})

test('Stop reports a refused key, retries on the next run and releases once', () => {
  const events: boolean[] = []
  const released: string[] = []
  let held = true
  const binding = stopBinding({
    register: (key) => key === STOP_SHORTCUT && !held,
    unregister: (key) => released.push(key)
  }, () => {}, (on) => events.push(on))
  binding.stopKey(true)
  expect(binding.hasStopKey()).toBe(false)
  binding.stopKey(false)
  expect(released).toHaveLength(0)
  held = false
  binding.stopKey(true)
  binding.stopKey(true)
  expect(binding.hasStopKey()).toBe(true)
  binding.stopKey(false)
  binding.stopKey(false)
  expect(released).toEqual([STOP_SHORTCUT])
  expect(events).toEqual([false, true, false])
  expect(stopShortcutLabel(true)).toBe('⌃ ⌥ Esc')
  expect(stopShortcutLabel(false)).toBe('Ctrl Alt Esc')
})
