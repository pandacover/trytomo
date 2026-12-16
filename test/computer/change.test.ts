import { expect, test } from 'bun:test'
import { detectChange, imageRect } from '../../src/main/computer/change'
import { fakeShot } from './fakes'

const screen = { x: -200, y: 20, width: 200, height: 100 }
const before = { ...fakeShot, data: 'start', imageWidth: 100, imageHeight: 50, screen,
  window: { ...fakeShot.window, id: 'a', screen } }
const after = { ...before, data: 'end' }
const target = { x: -120, y: 40, width: 60, height: 40 }
const decoder = (x: number, width: number) => (data: string) => {
  const pixels = Buffer.alloc(100 * 50 * 4)
  if (data === 'end') for (let y = 10; y < 20; y++) pixels.fill(255, 4 * (y * 100 + x), 4 * (y * 100 + x + width))
  return { width: 100, height: 50, pixels }
}
test('only the monitored native area signals, across scaling, including clipping and caret noise', () => {
  expect(imageRect(before, target)).toEqual({ x: 40, y: 10, width: 30, height: 20 })
  expect(imageRect(before, { ...target, x: -220 })).toEqual({ x: 0, y: 10, width: 20, height: 20 })
  expect(detectChange(before, after, target, decoder(40, 8))).toBe('target')
  expect(detectChange(before, after, target, decoder(40, 2))).toBeUndefined()
  expect(detectChange(before, after, target, decoder(70, 25))).toBeUndefined()
  expect(detectChange(before, { ...after, cursor: { x: 40, y: 10 } }, target, decoder(40, 8))).toBeUndefined()
  expect(detectChange(before, after, undefined, decoder(40, 8))).toBeUndefined()
})
test('independent loading and modal signals require no pixel transfer or model request', () => {
  expect(detectChange({ ...before, window: { ...before.window, busy: true } },
    { ...after, window: { ...after.window, busy: false } })).toBe('loaded')
  expect(detectChange({ ...before, window: { ...before.window, busy: true } }, after)).toBeUndefined()
  expect(detectChange(before, { ...after, window: { ...after.window, modal: true } })).toBe('dialog')
})
