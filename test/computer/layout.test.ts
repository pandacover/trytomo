import { expect, test } from 'bun:test'
import { GUTTER, lessonHeightLimit, lessonPosition, notchPosition, overlaps, pinnedPosition, spotlight } from '../../src/renderer/src/computer/layout'

test('the status bar leaves a highlighted tab clickable, with or without a camera', () => {
  const tab = { x: 660, y: 0, w: 120, h: 40 }
  const card = { x: 660, y: 58, w: 320, h: 150 }
  for (const camera of [null, { width: 200, height: 37 }]) {
    const position = notchPosition(1440, 900, camera, 0, tab, card)
    expect(overlaps(position, tab)).toBe(false)
    expect(overlaps(position, card)).toBe(false)
    expect(position.camera).toBe(false)
    const next = notchPosition(1440, 900, camera, 0, { ...tab, y: 850 }, { ...card, y: 640 })
    expect(next.y).toBe(camera ? 0 : GUTTER)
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

test('keyboard instructions leave the app switcher clear and remain draggable without a target', () => {
  const card = lessonPosition(1280, 720, 336, 145, null)
  expect(card.side).toBe('free')
  expect(card.left + 168).toBe(640)
  expect(card.top).toBeGreaterThan(360)
  const pin = pinnedPosition({ left: 520, top: 8 }, 1280, 720, 336, 145, null, false)!
  expect(pin).toEqual({ left: 520, top: 8 })
  const pinned = { x: pin.left, y: pin.top, w: 336, h: 145 }
  expect(overlaps(notchPosition(1280, 720, null, 0, null, pinned), pinned)).toBe(false)
})

test('lesson and status avoid small controls along every screen edge and at common scale factors', () => {
  for (const [vw, vh] of [[1440, 900], [1152, 720], [960, 600], [720, 450]] as const) {
    for (const x of [-5, vw / 2 - 18, vw - 31]) {
      for (const y of [-5, vh / 2 - 18, vh - 31]) {
        const hole = { x, y, w: 36, h: 36 }
        const { left, top } = lessonPosition(vw, vh, 336, 145, hole)
        const card = { x: left, y: top, w: 336, h: 145 }
        const bar = notchPosition(vw, vh, null, 0, hole, card)
        expect(overlaps(card, bar)).toBe(false)
        for (const area of [bar, card]) {
          expect(overlaps(area, hole)).toBe(false)
          expect(area.x).toBeGreaterThanOrEqual(GUTTER)
          expect(area.y).toBeGreaterThanOrEqual(GUTTER)
          expect(area.x + area.w).toBeLessThanOrEqual(vw - GUTTER)
          expect(area.y + area.h).toBeLessThanOrEqual(vh - GUTTER)
        }
      }
    }
  }
})

test('a tall sidebar leaves the instruction on the other side, even with too little room for the tail', () => {
  const hole = { x: 0, y: 0, w: 300, h: 500 }
  expect(lessonPosition(700, 500, 336, 145, hole).side).toBe('right')
  expect(lessonPosition(700, 500, 336, 145, { ...hole, x: 400 }).side).toBe('left')
  const compact = lessonPosition(650, 500, 336, 145, hole)
  expect(compact.side).toBe('free')
  expect(compact.left).toBeGreaterThanOrEqual(hole.w)
})

test('the locator keeps its keyline on screen and the status shadow clear of a toolbar', () => {
  expect(spotlight({ x: 1415, y: 1, width: 24, height: 24 }, 1440, 900)).toEqual({ x: 1409, y: 4, w: 27, h: 27 })
  const oval = { x: 560, y: 54, w: 80, h: 80 }
  const card = { x: 432, y: 156, w: 336, h: 124 }
  const bar = notchPosition(1440, 900, null, 0, oval, card)
  expect(overlaps({ x: 546, y: 40, w: 108, h: 108 }, bar)).toBe(false)
})

test('zoomed displays keep controls separate even when the lesson fills its scroll area', () => {
  for (const hole of [null, spotlight({ x: 250, y: 5, width: 100, height: 30 }, 600, 375)]) {
    const h = lessonHeightLimit(375, hole, true)
    const { left, top } = lessonPosition(600, 375, 336, h, hole)
    const card = { x: left, y: top, w: 336, h }
    const bar = notchPosition(600, 375, null, 0, hole, card)
    expect(overlaps(card, bar)).toBe(false)
    if (hole) expect(overlaps(hole, bar)).toBe(false)
  }
})
