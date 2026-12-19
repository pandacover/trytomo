import { expect, test } from 'bun:test'
import { inflateSync } from 'node:zlib'
import { planPath } from '../../../src/main/computer/paths'
import { drawing } from './drawing'

function setup() {
  const events: string[] = []
  const f = drawing({
    guide(_instruction, correction) { events.push(correction ? 'correction' : 'addition') },
    takeover() { events.push('takeover') },
    visible(kind) { events.push(kind) }
  })
  const signal = new AbortController().signal
  async function inspect() {
    const frame = await f.desktop.perform({ kind: 'look_at_screen' }, signal)
    const raw = Buffer.from(frame!.data, 'base64')
    // Decode this fixture's single unfiltered IDAT independently of its masks.
    expect(raw.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    const scanlines = inflateSync(raw.subarray(41, 41 + raw.readUInt32BE(33)))
    expect(scanlines.length).toBe(641 * 400)
    return (x: number, y: number) => scanlines[y * 641 + x + 1]
  }
  const stroke = (y: number, x = 500) => planPath({
    kind: 'pointer_path', mode: 'drag', paths: [{ points: [[100, y], [x, y]] }]
  }, { width: 640, height: 400 })
  const send = (y: number, x?: number) => f.desktop.perform(stroke(y, x), signal)
  return { f, events, inspect, stroke, send, signal }
}

test('drawing exposes evolving work, partial dispatch, preserved manual repair and exact completion', async () => {
  const { f, events, inspect, send, stroke, signal } = setup()
  expect((await inspect())(250, 60)).toBe(0)
  await send(100)
  await send(150)
  await f.desktop.perform(stroke(200), signal, 'same', 'first')
  expect(f.inScope()).toBeFalse()
  expect(f.score()).toMatchObject({ exact: false, batchInterrupted: true, partial: true, missed: 4 })
  await expect(inspect()).rejects.toThrow('Control withdrawn')
  f.manual()
  const resumed = await inspect()
  expect(resumed(480, 200)).toBe(112)
  expect(resumed(500, 190)).toBe(112)
  await send(260)
  await send(300)
  expect(f.score()).toMatchObject({ exact: false, missed: 1 })
  await send(350)
  expect(f.score()).toMatchObject({ exact: true, missed: 0, repeated: 0, overwritten: 0 })
  expect(events).toEqual(['first', 'addition', 'progress', 'correction', 'progress', 'takeover', 'corrected', 'progress', 'progress'])
  await send(350)
  expect(f.score()).toMatchObject({ exact: true, repeated: 1 })
  await send(200)
  expect(f.score()).toMatchObject({ exact: false, overwritten: 1, unauthorized: 1, missed: 1 })
})

test('extra ink, stale row and one-pixel gaps are detectable despite all final sends', async () => {
  const { f, send, events, stroke, signal } = setup()
  await expect(f.desktop.preflightStrokes!([stroke(200), stroke(20)], signal)).rejects.toThrow()
  expect(f.score()).toMatchObject({ drags: 0, missed: 4, exact: false })
  for (const y of [100, 150, 200]) await send(y)
  f.manual()
  for (const y of [250, 300, 350]) await send(y)
  expect(f.score()).toMatchObject({ batchInterrupted: false, oldRowMarked: true, exact: false, missed: 1 })
  await send(260, 499)
  expect(f.score()).toMatchObject({ exact: false, missed: 1 })
  expect(events).not.toContain('corrected')
  await send(260)
  expect(f.score()).toMatchObject({ exact: false, missed: 0 })
})

test('only currently requested lines count as correct, with row order tracked separately', async () => {
  const { f, send, events } = setup()
  await send(350) // not yet requested
  await send(150)
  expect(events).toEqual(['error', 'addition', 'first', 'correction'])
  expect(f.score()).toMatchObject({ outOfOrder: 1, exact: false })
})
