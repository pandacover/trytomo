import { afterEach, expect, test } from 'bun:test'
import type { PathSample, UiElement } from '../../src/main/computer/platform/types'
import { samplePath } from '../../src/main/computer/paths'
import { disposeAll, fakeShot, harness, textOf, until } from './fakes'

afterEach(disposeAll)

const stroke = (y = 50) => ({
  duration_ms: 240,
  points: [{ x: 10, y }, { x: 20, y: y + 5 }, { x: 30, y: y + 7 }, { x: 40, y: y + 5 }, { x: 50, y }]
})
const group = { surface: 1, tool: 2, paths: [stroke(), stroke(60), stroke(70)] }

const setup = async () => {
  const bounds = { x: 0, y: 0, width: 1100, height: 850 }
  const win = { ...fakeShot.window, id: '1', bounds, screen: fakeShot.screen }
  const area: UiElement = { ...bounds, id: 1, name: 'Page', type: 'Document' }
  const brush: UiElement = { ...bounds, id: 2, name: 'Pen', type: 'Button', selected: true }
  const sent: PathSample[][] = []
  let current = win
  let cursor = { x: 0, y: 0 }
  let run: ((signal: AbortSignal) => Promise<void>) | undefined
  const h = await harness({
    screenshot: async () => ({ ...fakeShot, window: win }),
    restoreFocus: async () => current,
    actualForeground: async () => current,
    cursor: async () => cursor,
    elementState: async id => ({ ...(id === 1 ? area : brush) }),
    pointerPath: async (points, _, signal) => {
      sent.push([...points])
      cursor = points.at(-1)!
      await run?.(signal)
    }
  })
  const r = await h.reply()
  return { h, r, sent, area, brush, win, setWindow: (v: typeof win) => { current = v },
    hook: (f: typeof run) => { run = f }, move: () => { cursor = { x: 800, y: 800 } } }
}

test('a continuous curve retains every vertex and its requested endpoint time', () => {
  const { points, duration_ms } = stroke()
  const path = samplePath(points, duration_ms)
  for (const pt of points) expect(path.some(p => p.x === pt.x && p.y === pt.y)).toBeTrue()
  expect(path.at(-1)?.ms).toBe(duration_ms)
  expect(path.every((p, i) => !i || p.ms >= path[i - 1]!.ms && p.ms - path[i - 1]!.ms <= 16)).toBeTrue()
})

test('one call sends three individually rechecked parallel strokes in the original full frame', async () => {
  const { r, sent } = await setup()
  await r.tool('look_at_screen')
  const result = await r.tool('pointer_path', group)
  expect(textOf(result)).toContain('finished')
  expect(sent).toHaveLength(3)
  for (const [i, path] of sent.entries()) {
    for (const { x, y } of group.paths[i]!.points)
      expect(path.some(p => p.x === 2*x && p.y === 2*y)).toBeTrue()
  }
  expect(r.steps.filter(s => s.tool === 'computer_pointer_path')).toHaveLength(1)
})

test('reject missing frames, unknown groups, invalid bounds and limits before the first press', async () => {
  const { r, sent, h } = await setup()
  expect(textOf(await r.tool('pointer_path', group))).toContain('look_at_screen')
  await r.tool('look_at_screen')
  for (const arg of [
    { paths: group.paths }, { ...group, paths: [stroke(), stroke(500)] },
    { ...group, paths: [stroke(), stroke(900)] }, { ...group, paths: Array(5).fill(stroke()) },
    { ...group, paths: group.paths.map(s => ({ ...s, duration_ms: 1900 })) },
    { paths: [{ ...stroke(), duration_ms: 10 }] },
    { paths: [{ ...stroke(), points: Array(65).fill({ x: 10, y: 5 }) }] },
    { paths: [{ ...stroke(), points: [{ x: 10, y: 5 }, { x: 10, y: 5 }] }] }
  ]) {
    await r.tool('look_at_screen')
    expect(await r.tool('pointer_path', arg)).toMatchObject({ isError: true })
  }
  h.setMode('teach')
  expect(await r.tool('pointer_path', group)).toHaveProperty('denied')
  expect(sent).toHaveLength(0)
})

for (const change of ['popup', 'window moved', 'tool reset', 'surface moved', 'takeover']) {
  test('group stops before the second press after ' + change, async () => {
    const { r, sent, hook, area, brush, win, setWindow, move } = await setup()
    await r.tool('look_at_screen')
    hook(async () => {
      if (change === 'popup') setWindow({ ...win, id: '2' })
      if (change === 'window moved') setWindow({ ...win, bounds: { ...win.bounds, x: 1 } })
      if (change === 'tool reset') brush.selected = false
      if (change === 'surface moved') area.y++
      if (change === 'takeover') move()
    })
    expect(await r.tool('pointer_path', group)).toMatchObject({ isError: true })
    expect(sent).toHaveLength(1)
  })
}

test('Stop during a path waits for release and prevents the next press', async () => {
  const { r, sent, hook } = await setup()
  await r.tool('look_at_screen')
  let held = false
  hook(async signal => {
    held = true
    await new Promise<void>(resolve => signal.addEventListener('abort', () => setTimeout(resolve, 20), { once: true }))
    held = false
  })
  const run = r.tool('pointer_path', group)
  await until(() => held)
  r.abort.abort()
  expect(await run).toMatchObject({ isError: true })
  expect(held).toBeFalse()
  expect(sent).toHaveLength(1)
})
