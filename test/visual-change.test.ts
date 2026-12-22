import { expect, test } from 'bun:test'
import { screen } from './visual-screen'
import type { Frame } from '../src/main/computer/desktop'
import { createVisualChangeDetector } from '../src/main/computer/visual-change'

async function jpeg(frame: Frame): Promise<Frame> {
  const data = await new Bun.Image(Buffer.from(frame.data, 'base64')).jpeg().toBase64()
  return { ...frame, mimeType: 'image/jpeg', data }
}

for (const format of ['png', 'jpeg']) {
  test(format + ' ignores noise and transient motion but detects a moved control despite a blinking caret', async () => {
    const detector = createVisualChangeDetector()
    const frames = await Promise.all([screen(50), screen(50, true, 242), screen(110), screen(150), screen(250), screen(250, true)]
      .map(frame => format === 'png' ? frame : jpeg(frame)))
    detector.reset(frames[0]!)
    for (const i of [0, 1, 1, 2, 3, 4, 0, 4]) expect(await detector.changed(frames[i]!)).toBe(false)
    expect(await detector.changed(frames[5]!)).toBe(true)
    for (const i of [4, 5, 5, 0]) expect(await detector.changed(frames[i]!)).toBe(false)
    expect(await detector.changed(frames[0]!)).toBe(true)
  })
}

test('a slow repeating animation must settle before it can keep displacing decisions', async () => {
  const a = screen(10)
  const b = screen(110)
  const detector = createVisualChangeDetector()
  detector.reset(a)
  for (const view of [b, a]) {
    expect(await detector.changed(view)).toBe(false)
    expect(await detector.changed(view)).toBe(true)
    detector.reset(view)
  }
  for (const view of [b, b, a, a, b, b, a, a, b, b, b]) expect(await detector.changed(view)).toBe(false)
  expect(await detector.changed(b)).toBe(true)
})

test('a gradual full-screen fade waits for the final view', async () => {
  const detector = createVisualChangeDetector()
  detector.reset(screen(10))
  for (let shade = 240; shade >= 200; shade -= 5)
    expect(await detector.changed(screen(10, false, shade))).toBe(false)
  expect(await detector.changed(screen(10, false, 200))).toBe(true)
})

test('reset, decision end and withdrawal discard partial or late evidence', async () => {
  const detector = createVisualChangeDetector()
  const a = screen(10)
  const b = screen(110)
  detector.reset(a)
  expect(await detector.changed(b)).toBe(false)
  detector.clearPending()
  expect(await detector.changed(b)).toBe(false)
  const comparison = detector.changed(b)
  detector.reset(a)
  expect(await comparison).toBe(false)
  const decision = new AbortController()
  expect(await detector.changed(b, decision.signal)).toBe(false)
  const late = detector.changed(b, decision.signal)
  decision.abort()
  expect(await late).toBe(false)
  expect(await detector.changed(b)).toBe(false)
  detector.reset()
  expect(await detector.changed(b)).toBe(false)
})

test('geometry alone can change coordinate mapping, even with identical content', async () => {
  const detector = createVisualChangeDetector()
  const a = screen(10)
  const resized = { ...a, width: 800 }
  detector.reset(a)
  expect(await detector.changed(resized)).toBe(false)
  expect(await detector.changed(resized)).toBe(true)
  expect(await detector.changed(resized)).toBe(false)
})

test('opaque frames require consecutive equal payloads', async () => {
  const frame = (data: string): Frame => ({ width: 10, height: 10, mimeType: 'image/png', data })
  const detector = createVisualChangeDetector()
  detector.reset(frame('AA=='))
  for (const data of ['AQ==', 'Ag==', 'Aw==']) expect(await detector.changed(frame(data))).toBe(false)
  expect(await detector.changed(frame('Aw=='))).toBe(true)
})
