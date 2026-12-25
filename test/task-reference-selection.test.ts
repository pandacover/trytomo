import { expect, test } from 'bun:test'
import type { Frame } from '../src/main/computer/desktop'
import type { Input } from '../src/main/computer/inputs'
import { createTaskReference } from '../src/main/computer/task-reference'

function frame(data: string): Frame {
  return { data, width: 960, height: 720, mimeType: 'image/jpeg' }
}
const drag = (x: number, y: number): Input => ({ kind: 'drag', from_x: x, from_y: y, x: x + 50, y })
const click: Input = { kind: 'click', x: 50, y: 50, count: 1, button: 'left' }

test('a spatial revisit beats both a larger earlier batch and later work in another area', () => {
  const memory = createTaskReference()
  memory.edit(frame('empty'), [drag(150, 124), drag(150, 168), drag(150, 230)], 1)
  memory.edit(frame('original'), [{
    kind: 'pointer_path', mode: 'drag', paths: [{ points: [[80, 125], { x: 300, y: 125 }] }]
  }], 1)
  memory.edit(frame('overdraw'), [click], 2)
  memory.edit(frame('tool selected'), [drag(400, 300), drag(430, 600)], 3)
  for (let i = 0; i < 12; i++) memory.edit(frame(String(i)), [click], 3)
  expect(memory.recall(frame('current'))).toEqual({
    frame: frame('original'), kind: 'pointer_path', count: 1, version: 1
  })
})

test('a new instruction beats a larger unrelated batch, a visual refresh preserves the first edit on ties', () => {
  const memory = createTaskReference()
  memory.edit(frame('earlier'), [drag(200, 500), drag(400, 100)], 1, 0)
  memory.edit(frame('before'), [drag(50, 100)], 2, 2)
  memory.edit(frame('later'), [drag(400, 500)], 3, 2)
  expect(memory.recall(frame('now'))?.frame.data).toBe('before')
})

test('the pre-extension view stays available to compare later cleanup against the same originals', () => {
  const memory = createTaskReference()
  const originals = [110, 140, 170, 200, 230, 260].map(y => drag(100, y))
  const extensions = [110, 140, 170, 200, 230, 260].map(y => drag(130, y))
  memory.edit(frame('initial'), [drag(90, 110)], 1)
  memory.edit(frame('before originals'), originals.slice(0, 4), 1)
  memory.edit(frame('partial originals'), originals.slice(4), 1)
  memory.edit(frame('originals'), extensions.slice(0, 4), 3)
  memory.edit(frame('partial extension'), extensions.slice(4), 4, 3)
  memory.edit(frame('extended'), [drag(600, 600)], 5)
  const reference = memory.recall(frame('tail'), 6)
  expect(reference?.frame.data).toBe('originals')
  memory.edit(frame('cleanup'), [drag(130, 110)], 6)
  expect(memory.recall(frame('redrawn'), 6)).toEqual(reference)
  expect(memory.recall(frame('redrawn'), 7)?.frame.data).toBe('cleanup')
  expect(memory.recall(frame('redrawn'), 1)).toBeUndefined()
})

test('typing and field edits can be recalled without retaining their arguments', () => {
  const memory = createTaskReference()
  memory.edit(frame('document'), [click, { kind: 'type_text', text: 'private' }], 1)
  expect(memory.recall(frame('typed'))).toEqual({
    frame: frame('document'), kind: 'type_text', count: 1, version: 1
  })
  memory.edit(frame('typed'), [{
    kind: 'fill_field', window: 'private', application: 'private', name: 'private',
    expected_value: 'private', text: 'private'
  }], 2)
  expect(memory.recall(frame('result'))).toEqual({
    frame: frame('typed'), kind: 'fill_field', count: 1, version: 2
  })
})

test('navigation, hover, identical views, geometry changes, and cleared history supply no reference', () => {
  const memory = createTaskReference()
  memory.edit(frame('start'), [click, { kind: 'press_keys', combo: 'Tab' },
    { kind: 'pointer_path', mode: 'move', paths: [{ points: [[1, 2], [3, 4]] }] }], 1)
  expect(memory.recall(frame('selected'))).toBeUndefined()
  memory.edit(frame('selected'), [drag(10, 10)], 2)
  expect(memory.recall(frame('selected'))).toBeUndefined()
  expect(memory.recall({ ...frame('resized'), width: 800 })).toBeUndefined()
  expect(memory.recall(frame('back'))).toBeUndefined()
  memory.edit(frame('fresh'), [drag(50, 100)], 3)
  memory.checkSize({ ...frame('changed'), height: 400 })
  expect(memory.recall(frame('now'))).toBeUndefined()
  memory.edit(frame('fresh'), [drag(50, 100)], 3)
  memory.clear()
  expect(memory.recall(frame('now'))).toBeUndefined()
})

test('history is limited by edit count, aggregate encoded bytes and bytes per view', () => {
  const memory = createTaskReference()
  memory.edit(frame('a'.repeat(256 * 1024 + 1)), [drag(10, 10)], 1)
  expect(memory.recall(frame('now'))).toBeUndefined()
  for (const [size, limit] of [[1, 8], [256 * 1024, 4]] as const) {
    memory.clear()
    for (let i = 0; i <= limit; i++) {
      memory.edit(frame(String(i).repeat(size)), [drag(30, 30 * i)], 1)
      expect(memory.recall(frame('now'))?.frame.data[0]).toBe(i < limit ? '0' : '1')
    }
  }
})

test('a long correction keeps one baseline in budget only until the next instruction', () => {
  const memory = createTaskReference()
  memory.edit(frame('initial'), [drag(30, 30)], 1)
  memory.edit(frame('baseline'), [drag(30, 30)], 2)
  const reference = memory.recall(frame('now'), 3)
  expect(reference?.frame.data).toBe('baseline')
  for (let i = 1; i <= 12; i++) {
    memory.edit(frame(String(i).padStart(256 * 1024, 'x')), [drag(100, i * 30)], 3)
    expect(memory.recall(frame('new'), 3)).toEqual(reference)
  }
  // One small baseline plus three large views fit. The oldest remaining
  // unpinned edit becomes eligible at the next instruction.
  expect(memory.recall(frame('later'), 4)?.frame.data.endsWith('10')).toBe(true)
})
