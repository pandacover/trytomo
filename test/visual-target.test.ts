import { expect, test } from 'bun:test'
import { touchesChange, type VisualProposal } from '../src/main/computer/visual-target'

const box = { x: 100, y: 100, width: 30, height: 20 }

test('path checks include every drag segment without connecting separate strokes', () => {
  const drags: VisualProposal = { actions: [
    { kind: 'pointer_path', mode: 'drag', paths: [
      { points: [[70, 80], [70, 110]] },
      { points: [[160, 110], [160, 160]] }
    ] },
    { kind: 'pointer_path', mode: 'drag', paths: [{ points: [{ x: 60, y: 75 }, { x: 140, y: 75 }] }] }
  ] }
  expect(touchesChange(drags, box, true)).toBeFalse()
  expect(touchesChange({ actions: [...drags.actions,
    { kind: 'drag', from_x: 160, from_y: 160, x: 70, y: 70 }] }, box, true)).toBeTrue()
  expect(touchesChange({ actions: [{ kind: 'drag', from_x: 30, from_y: 120, x: 120, y: 30 }] }, box, true)).toBeFalse()
})

test('field destinations and mixed batches cannot dismiss a probable overlay on distance alone', () => {
  const keyboard: VisualProposal = { actions: [
    { kind: 'click', x: 10, y: 10, button: 'left', count: 1 },
    { kind: 'type_text', text: 'example' }
  ] }
  expect(touchesChange(keyboard, box, true)).toBeTrue()
  expect(touchesChange({ field: true }, box, true)).toBeTrue()
  expect(touchesChange({ field: true, point: { x: 105, y: 110 } }, box, false)).toBeTrue()
  expect(touchesChange({ field: true, point: { x: 5, y: 10 } }, box, false)).toBeFalse()
})
