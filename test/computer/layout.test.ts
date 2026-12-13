import { expect, test } from 'bun:test'
import { notchPosition, overlaps, pinnedPosition } from '../../src/renderer/src/computer/layout'

test('the status bar leaves a highlighted tab clickable, with or without a camera', () => {
  const tab = { x: 660, y: 0, w: 120, h: 40 }
  const card = { x: 660, y: 58, w: 320, h: 150 }
  for (const camera of [null, { width: 200, height: 37 }]) {
    const position = notchPosition(1440, 900, camera, 0, tab, card)
    expect(overlaps(position, tab)).toBe(false)
    expect(overlaps(position, card)).toBe(false)
    expect(position.camera).toBe(false)
    const next = notchPosition(1440, 900, camera, 0, { ...tab, y: 850 }, { ...card, y: 640 })
    expect(next.y).toBe(0)
    expect(next.camera).toBe(!!camera)
    const pinned = notchPosition(1440, 900, camera, 0, tab, { ...card, y: 750 })
    expect(overlaps(pinned, { ...card, y: 750 })).toBe(false)
    expect(overlaps(pinned, tab)).toBe(false)
  }
})

test('a pin is rechecked after resizing a display, growing the instruction or changing the target', () => {
  const pin = { left: 1080, top: 690 }
  const tab = { x: 350, y: 0, w: 110, h: 40 }
  expect(pinnedPosition(pin, 1440, 900, 320, 150, tab, false)).toEqual(pin)
  expect(pinnedPosition(pin, 800, 600, 320, 150, tab, false)).toEqual({ left: 472, top: 442 })
  expect(pinnedPosition(pin, 800, 600, 320, 260, tab, false)).toEqual({ left: 472, top: 332 })
  const moved = { ...tab, x: 560, y: 380 }
  expect(pinnedPosition(pin, 800, 600, 320, 260, moved, false)).toBeNull()
})
