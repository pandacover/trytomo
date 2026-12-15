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

const setup = async (checksPathSurface = true) => {
  const bounds = { x: 0, y: 0, width: 1100, height: 850 }
  const win = { ...fakeShot.window, id: '1', bounds, screen: fakeShot.screen }
  const area: UiElement = { ...bounds, id: 1, name: 'Page', type: 'Document' }
  const brush: UiElement = { ...bounds, id: 2, name: 'Pen', type: 'Button', selected: true }
  const sent: PathSample[][] = []
  let current = win
  let covered = false
  let unavailable = false
  let cursor = { x: 0, y: 0 }
  let run: ((signal: AbortSignal) => Promise<void>) | undefined
  const h = await harness({
    screenshot: async () => ({ ...fakeShot, window: win }),
    restoreFocus: async () => current,
    actualForeground: async () => current,
    cursor: async () => cursor,
    elementState: async id => {
      if (unavailable) throw new Error('Control no longer available')
      return { ...(id === 1 ? area : brush) }
    },
    checksPathSurface,
    pointerPath: async (points, _, signal, guard) => {
      if (guard && (covered || guard.surface !== area.id || guard.tool !== brush.id)) throw new Error('Surface covered')
      sent.push([...points])
      cursor = points.at(-1)!
      await run?.(signal)
    }
  })
  const r = await h.reply()
  return { h, r, sent, area, brush, win, setWindow: (v: typeof win) => { current = v },
    cover: () => { covered = true }, loseTree: () => { unavailable = true },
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

for (const change of ['popup', 'window moved', 'tool reset', 'surface moved', 'takeover', 'same-window popup', 'lost control tree']) {
  test('group stops before the second press after ' + change, async () => {
    const { r, sent, hook, area, brush, win, setWindow, move, cover, loseTree } = await setup()
    await r.tool('look_at_screen')
    hook(async () => {
      if (change === 'popup') setWindow({ ...win, id: '2' })
      if (change === 'window moved') setWindow({ ...win, bounds: { ...win.bounds, x: 1 } })
      if (change === 'tool reset') brush.selected = false
      if (change === 'surface moved') area.y++
      if (change === 'takeover') move()
      if (change === 'same-window popup') cover()
      if (change === 'lost control tree') loseTree()
    })
    const result = await r.tool('pointer_path', group)
    expect(result).toMatchObject({ isError: true })
    expect(textOf(result)).toContain('1 of 3 strokes completed')
    expect(textOf(result)).toContain('Do not repeat')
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

test('a new reply cannot claim the computer while the aborted reply is releasing a stroke', async () => {
  const { h, r, hook, sent } = await setup()
  const release = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  hook(async () => { started.resolve(); await release.promise })
  await r.tool('look_at_screen')
  const run = r.tool('pointer_path', group)
  await started.promise
  r.abort.abort()
  const next = await h.reply()
  try {
    expect(await next.tool('look_at_screen')).toMatchObject({ denied: expect.stringContaining('in use') })
  } finally {
    release.resolve()
  }
  await r.mod.end!()
  expect(await run).toMatchObject({ isError: true })
  expect(sent).toHaveLength(1)
  expect(await next.tool('look_at_screen')).not.toHaveProperty('denied')
  expect(await next.tool('pointer_path', { paths: [stroke()] })).not.toHaveProperty('isError')
  expect(sent).toHaveLength(2)
})

test('a selected browser tab or unrelated toolbar item is not a drawing tool', async () => {
  const { r, brush, sent } = await setup()
  for (const [type, name] of [['TabItem', 'Pen'], ['Button', 'Home']] as const) {
    brush.type = type
    brush.name = name
    await r.tool('look_at_screen')
    expect(await r.tool('pointer_path', group)).toMatchObject({ isError: true })
  }
  expect(sent).toHaveLength(0)
})

test('a platform without exact hit-testing can only execute single paths', async () => {
  const { r, sent } = await setup(false)
  await r.tool('look_at_screen')
  expect(await r.tool('pointer_path', group)).toMatchObject({ isError: true })
  expect(sent).toHaveLength(0)
  await r.tool('look_at_screen')
  expect(await r.tool('pointer_path', { paths: [stroke()] })).not.toHaveProperty('isError')
  expect(sent).toHaveLength(1)
})

test('drags and unverified paths cannot substitute for a button click', async () => {
  const win = { ...fakeShot.window, id: '1', bounds: fakeShot.screen }
  const button = { type: 'Button', name: 'Enviar', x: 0, y: 0, width: 300, height: 150 }
  let sent = 0, hit = false
  const h = await harness({
    screenshot: async () => ({ ...fakeShot, window: win }),
    restoreFocus: async () => win, foreground: async () => win,
    pointAt: async () => ({ window: win, control: hit ? button : null }),
    drag: async () => { sent++ }, pointerPath: async () => { sent++ }
  })
  const r = await h.reply()
  const start = { x: 10, y: 10 }
  const path = async (points: (typeof start)[]) => {
    await r.tool('look_at_screen')
    expect(await r.tool('pointer_path', { paths: [{ points, duration_ms: 200 }] })).toMatchObject({ isError: true })
  }
  await r.tool('look_at_screen')
  for (const to_x of [10, 11]) {
    expect(await r.tool('drag', { from_x: 10, from_y: 10, to_x, to_y: 10 })).toMatchObject({ isError: true })
  }
  await path([start, { x: 11, y: 10 }])
  await path([start, { x: 40, y: 10 }, start])
  hit = true
  await path([start, { x: 60, y: 10 }])
  await r.tool('look_at_screen')
  expect(await r.tool('drag', { from_x: 10, from_y: 10, to_x: 60, to_y: 10 })).toMatchObject({ isError: true })
  expect(sent).toBe(0)
})
