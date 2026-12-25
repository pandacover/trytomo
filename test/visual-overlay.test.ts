import { expect, test } from 'bun:test'
import type { Frame } from '../src/main/computer/desktop'
import { createVisualChangeDetector } from '../src/main/computer/visual-change'
import { overlayScreen, trigger } from './visual-overlay-screen'
import { rgbScreen } from './visual-screen'

const clean = overlayScreen()
const tooltip = overlayScreen('tooltip')
const status = overlayScreen('status')

async function jpeg(frame: Frame): Promise<Frame> {
  const data = await new Bun.Image(Buffer.from(frame.data, 'base64')).jpeg({ quality: 75 }).toBase64()
  return { ...frame, data, mimeType: 'image/jpeg' }
}

for (const format of ['png', 'jpeg']) {
  test(format + ' defers a tooltip near the pointer and reserves the whole strip until it disappears', async () => {
    const detector = createVisualChangeDetector({ overlays: true })
    const initial = format === 'png' ? clean : await jpeg(clean)
    const tip = format === 'png' ? tooltip : await jpeg(tooltip)
    detector.reset(initial, trigger)
    expect(await detector.changed(tip)).toBeFalse()
    expect(detector.hasPending()).toBeTrue()
    expect(detector.overlay()).toBeUndefined()
    for (let i = 0; i < 3; i++) {
      expect(await detector.changed(tip)).toBeFalse()
      expect(detector.hasPending()).toBeFalse()
      expect(detector.overlay()?.kind).toBe('tooltip')
    }
    const box = detector.overlay()!.bounds
    expect(box.x).toBeLessThanOrEqual(230)
    expect(box.y).toBeLessThanOrEqual(146)
    expect(box.x + box.width).toBeGreaterThanOrEqual(310)
    expect(box.y + box.height).toBeGreaterThanOrEqual(166)
    expect(await detector.changed(initial)).toBeFalse()
    expect(detector.overlay()).toBeUndefined()
    expect(detector.hasPending()).toBeFalse()
  })

  test(format + ' defers a disappearing status tile only when the preceding view agrees', async () => {
    const initial = format === 'png' ? clean : await jpeg(clean)
    const mic = format === 'png' ? status : await jpeg(status)
    for (const previous of [undefined, mic, initial]) {
      const detector = createVisualChangeDetector({ overlays: true })
      detector.reset(previous)
      detector.reset(mic)
      expect(await detector.changed(initial)).toBeFalse()
      expect(await detector.changed(initial)).toBe(previous !== initial)
      expect(detector.overlay()?.kind).toBe(previous === initial ? 'status' : undefined)
    }
  })
}

test('a distant pointer, a flat control or a colored selection of the same size still replaces', async () => {
  const strip = (color: number[]) => rgbScreen(1440, 810, (row, y) => {
    row.fill(255)
    if (y >= 146 && y < 166) row.fill(Buffer.from(color), 230 * 3, 310 * 3)
  })
  for (const frame of [tooltip, strip([35, 35, 35]), strip([20, 85, 110])]) {
    const detector = createVisualChangeDetector({ overlays: true })
    detector.reset(clean, frame === tooltip ? { x: 500, y: 130 } : trigger)
    expect(await detector.changed(frame)).toBeFalse()
    expect(await detector.changed(frame)).toBeTrue()
    expect(detector.overlay()).toBeUndefined()
  }
})

test('a remote change, even a small one, cannot hide behind a deferred tooltip', async () => {
  const detector = createVisualChangeDetector({ overlays: true })
  detector.reset(clean, trigger)
  await detector.changed(tooltip)
  await detector.changed(tooltip)
  expect(detector.overlay()?.kind).toBe('tooltip')
  const changed = overlayScreen('tooltip', 600)
  const replaced = await detector.changed(changed)
  expect(detector.overlay()).toBeUndefined()
  expect(replaced || detector.hasPending()).toBeTrue()
  if (!replaced) expect(await detector.changed(changed)).toBeTrue()
})

test('an old region returning after deletion does not by itself identify a status tile', async () => {
  const square = rgbScreen(1440, 810, (row, y) => {
    row.fill(255)
    if (y >= 550 && y < 665) row.fill(159, 663 * 3, 777 * 3)
  })
  const detector = createVisualChangeDetector({ overlays: true })
  detector.reset(clean)
  detector.reset(square)
  await detector.changed(clean)
  expect(await detector.changed(clean)).toBeTrue()
})

test('a moving 12px control reports both footprints without treating the space between as changed', async () => {
  const detector = createVisualChangeDetector({ overlays: true })
  detector.reset(overlayScreen(undefined, 600))
  expect(await detector.changed(overlayScreen(undefined, 720))).toBeFalse()
  expect(detector.hasPending()).toBeFalse()
  const inside = (x: number) => detector.minorChanges().some(box => box.x <= x && x < box.x + box.width)
  expect(inside(606)).toBeTrue()
  expect(inside(660)).toBeFalse()
  expect(inside(726)).toBeTrue()
  detector.clearPending()
  expect(detector.minorChanges()).toEqual([])
})
