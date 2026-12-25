import { expect, test } from 'bun:test'
import type { Frame } from '../src/main/computer/desktop'
import { compareEdit, describeEdit } from '../src/main/computer/edit-evidence'
import { rgbScreen } from './visual-screen'

// Two clusters of short strokes beside a filled outline. The renderer knows
// which objects survived. Only JPEGs and screenshot regions reach the checker.
const targets = [24, 216].flatMap(x => [88, 112, 136].map(y => ({ x, y, width: 80, height: 16 })))
const preserve = [{ x: 104, y: 48, width: 112, height: 112 }]

async function scene(old: number, redraw?: 'offset' | 'coincident', missing?: 'eye' | 'outline'): Promise<Frame> {
  const frame = rgbScreen(320, 208, (row, y) => {
    row.fill(250)
    for (let x = 104; x < 216; x++) {
      const radius = Math.hypot(x - 160, y - 104)
      if (radius < 52 && missing !== 'outline')
        row.set(radius > 49 ? [25, 25, 25] : [255, 200, 125], x * 3)
      if ((x > 160 || missing !== 'eye') && Math.hypot(Math.abs(x - 160) - 20, y - 86) < 5)
        row.fill(25, x * 3, x * 3 + 3)
    }
    targets.forEach(({ x, y: top }, index) => {
      const ink = (offset: number, length: number) => {
        if (y < top + offset || y >= top + offset + 2) return
        const start = x + (x < 160 ? 76 - length : 4)
        row.fill(25, start * 3, (start + length) * 3)
      }
      if (index < old) ink(4, 30)
      if (redraw) ink(redraw === 'offset' ? 9 : 4, 72)
    })
  })
  const data = await new Bun.Image(Buffer.from(frame.data, 'base64')).jpeg({ quality: 80 }).toBase64()
  return { ...frame, mimeType: 'image/jpeg', data }
}

async function compare(intent: 'remove' | 'add', before: Frame, after: Frame, reference?: Frame) {
  const result = await compareEdit({ targets, preserve, before, after, reference, intent })
  if (result.status !== 'compared') throw new Error(result.status)
  expect(result.targets).toHaveLength(6)
  expect(describeEdit(result)).toMatch(/unresolved/i)
  return result
}

test('separate erasure and redraw expose losses and additions without certifying success', async () => {
  const reference = await scene(6)
  const cleared = await scene(0)
  const erase = await compare('remove', reference, cleared)
  const draw = await compare('add', cleared, await scene(0, 'offset'), reference)
  for (const result of [erase, draw]) {
    expect(result.preserve[0]?.changed).toBe(0)
    expect(describeEdit(result)).not.toMatch(/partial cleanup|possible collateral|overdraw/i)
  }
  for (const target of erase.targets) {
    expect(target.lost).toBeGreaterThan(0)
    expect(target.remaining).toBe(0)
  }
  for (const target of draw.targets) {
    expect(target.added).toBeGreaterThan(0)
    expect(target.historical).toBeGreaterThan(0)
    expect(target.surviving).toBe(0)
  }
})

test('historical comparison distinguishes partial cleanup from keeping only the replacements', async () => {
  const before = await scene(6, 'offset')
  const reference = await scene(6)
  const result = await compare('remove', before, await scene(4, 'offset'), reference)
  expect(result.targets.map(t => !!t.surviving)).toEqual([true, true, true, true, false, false])
  expect(describeEdit(result)).toMatch(/partial cleanup.*1, 2, 3, 4\./i)
  expect(describeEdit(result)).toMatch(/historical/i)
  const clean = await compare('remove', before, await scene(0, 'offset'), reference)
  expect(clean.targets.every(t => t.remaining > 0 && t.surviving === 0)).toBe(true)
  expect(describeEdit(clean)).not.toMatch(/partial cleanup/i)
})

test('exact overlap renders the same pixels whether or not the old objects survived', async () => {
  const before = await scene(6)
  const after = await scene(6, 'coincident')
  expect(after.data).toEqual((await scene(0, 'coincident')).data)
  const result = await compare('add', before, after, before)
  for (const target of result.targets) {
    expect(target.added).toBeGreaterThan(0)
    expect(target.surviving).toBeGreaterThan(0)
  }
  expect(describeEdit(result)).toMatch(/overdraw/i)
})

for (const missing of ['outline', 'eye'] as const) {
  test('clean target removal also lost the neighboring ' + missing, async () => {
    const result = await compare('remove', await scene(6), await scene(0, undefined, missing))
    expect(result.outsideLost).toBeGreaterThan(0)
    expect(result.preserve[0]?.lost).toBeGreaterThan(0)
    expect(describeEdit(result)).toMatch(/possible collateral/i)
  })
}

test('a change outside every target cannot stand in for removing the requested marks', async () => {
  const before = await scene(6)
  const after = await scene(6, undefined, 'eye')
  const result = await compareEdit({ before, after, targets, intent: 'remove' })
  if (result.status !== 'compared') throw new Error(result.status)
  expect(result.outside).toBeGreaterThan(0)
  expect(result.changed).toBe(result.outside)
  expect(result.targets.every(t => t.changed === 0 && t.remaining > 0)).toBe(true)
  expect(describeEdit(result)).toMatch(/possible collateral/i)
})

test('unrelated content in a whole-view comparison does not imply overdraw', async () => {
  const before = await scene(0)
  const after = await scene(0, 'offset')
  const reference = { ...before, height: before.height * 2 }
  const result = await compareEdit({ before, after, reference })
  if (result.status !== 'compared') throw new Error(result.status)
  expect(result.changed).toBeGreaterThan(0)
  expect(result.targets[0]?.historical).toBeUndefined()
  expect(describeEdit(result)).toMatch(/whole view/i)
  expect(describeEdit(result)).not.toMatch(/overdraw|partial cleanup/i)
})

test('inferred targets alone cannot establish which surrounding content should stay', async () => {
  const before = await scene(6)
  const after = await scene(0)
  const result = await compareEdit({ before, after, targets: targets.slice(0, 1) })
  if (result.status !== 'compared') throw new Error(result.status)
  expect(result.outsideLost).toBeGreaterThan(0)
  expect(describeEdit(result)).not.toMatch(/possible collateral/i)
})

test('a reused frame object with new data must not reuse old pixels', async () => {
  const before = await scene(0)
  const frame = await scene(6)
  const draw = await compare('add', before, frame)
  expect(draw.changed).toBeGreaterThan(0)
  frame.data = before.data
  const unchanged = await compare('remove', frame, before)
  expect(unchanged.changed).toBe(0)
})

test('withdrawal cancels comparison without returning stale evidence', async () => {
  const before = await scene(6)
  const after = await scene(0)
  const signal = AbortSignal.abort(new Error('withdrawn'))
  await expect(compareEdit({ before, after, signal })).rejects.toThrow('withdrawn')
})

test('an unchanged view, missing baseline, resize and unreadable pixels stay distinct', async () => {
  const after = await scene(6)
  const unchanged = await compare('remove', after, after)
  expect(describeEdit(unchanged)).toMatch(/no clear change/i)
  expect((await compareEdit({ after })).status).toBe('missing')
  expect((await compareEdit({ before: { ...after, width: 640 }, after })).status).toBe('geometry')
  expect((await compareEdit({ before: { ...after, data: 'AA==' }, after })).status).toBe('undecodable')
  expect((await compareEdit({ before: after, after, targets: [{ x: 319, y: 8, width: 3, height: 5 }] })).status).toBe('geometry')
})
