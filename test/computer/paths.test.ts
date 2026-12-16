import { afterEach, expect, test } from 'bun:test'
import { Effect } from 'effect'
import { makeControl } from '../../src/main/computer/control'
import type { PathSample, PointHit, UiElement } from '../../src/main/computer/platform/types'
import { samplePath } from '../../src/main/computer/paths'
import { disposeAll, fakePlatform, fakeShot, harness, textOf, until } from './fakes'

afterEach(disposeAll)

const stroke = (y = 50) => ({
  duration_ms: 240,
  points: [{ x: 10, y }, { x: 20, y: y + 5 }, { x: 30, y: y + 7 }, { x: 40, y: y + 5 }, { x: 50, y }]
})
const group = { surface: 1, tool: 2, paths: [stroke(), stroke(60), stroke(70)] }

const setup = async (checksPathSurface = true) => {
  const bounds = { x: 0, y: 0, width: 1100, height: 850 }
  const win = { ...fakeShot.window, id: '1', bounds, screen: fakeShot.screen }
  const area: UiElement = { ...bounds, id: 1, nativeId: 'page', name: 'Page', type: 'Document' }
  const brush: UiElement = { ...bounds, id: 2, nativeId: 'pen', name: 'Pen', type: 'Button', selected: true }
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

// A closed outline from the reported failure. A fresh screenshot is 1024×576
// while the native screen is 1920×1080. The last vertex returns to the first.
const outline = {
  duration_ms: 1800,
  points: [[421,290], [400,260], [399,225], [403,182], [432,208], [459,198], [486,208],
    [516,182], [520,225], [517,260], [497,290], [470,302], [444,301], [421,290]].map(([x,y]) => ({ x: x!, y: y! }))
}

for (const name of ['windows', 'macos', 'linux'] as const) {
  test(name + ' single strokes can close or nearly close on a canvas without classifying the selected tool', async () => {
    const screen = { x: 0, y: 0, width: 1920, height: 1080 }
    const window = { ...fakeShot.window, id: 'editor', bounds: { x: 4, y: 36, width: 1873, height: 993 }, screen }
    const canvas = { ...window.bounds, type: 'Canvas', name: 'Drawing canvas', enabled: true, modal: false,
      hitId: 'canvas', nativeId: 'image', actions: [name === 'macos' ? 'Press' : 'invoke'],
      ancestors: [{ type: 'Document', name: 'Page' }] }
    const sent: PathSample[][] = []
    let cursor = { x: 0, y: 0 }, scans = 0
    const h = await harness({
      name, screenshot: async () => ({ ...fakeShot, screen, window }), cursor: async () => cursor,
      restoreFocus: async () => window, foreground: async () => window,
      checksPathSurface: name === 'windows',
      verifyCanvasStroke: name === 'windows' ? async () => { throw Error('unexpected tool lookup') } : undefined,
      pointAt: async () => ({ window, control: canvas }),
      uiTree: async () => { scans++; return { window, elements: [], truncated: true } },
      pointerPath: async (points, _, __, guard) => {
        if (name === 'windows') expect(guard).toEqual({ hitId: 'canvas' })
        sent.push([...points])
        cursor = points.at(-1)!
      }
    })
    const r = await h.reply()
    for (const offset of [0, 1]) {
      const points = [...outline.points.slice(0, -1), { x: 421 + offset, y: 290 }]
      await r.tool('look_at_screen')
      const result = await r.tool('pointer_path', { paths: [{ ...outline, points }] })
      expect(textOf(result)).toContain('finished')
      expect(sent).toHaveLength(offset + 1)
      const actual = sent[offset]!
      for (const pt of points)
        expect(actual.some(p => p.x === Math.round(pt.x * 1.875) && p.y === Math.round(pt.y * 1.875))).toBeTrue()
      expect(actual.at(-1)?.ms).toBe(1800)
    }
    expect(scans).toBe(0)
  })
}

test('a tiny loop and an intermediate point outside the window have distinct errors before input', async () => {
  const { r, sent } = await setup()
  for (const [x, reason] of [[11, '8 native pixels'], [700, 'outside the active window']] as const) {
    await r.tool('look_at_screen')
    const points = [{ x: 10, y: 50 }, { x, y: 50 }, { x: 10, y: 50 }]
    const result = await r.tool('pointer_path', { paths: [{ points, duration_ms: 200 }] })
    expect(result).toMatchObject({ isError: true })
    expect(textOf(result)).toContain(reason)
  }
  expect(sent).toHaveLength(0)
})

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

for (const change of ['popup', 'window moved', 'tool reset', 'surface moved', 'tool replaced', 'surface replaced',
  'takeover', 'same-window popup', 'lost control tree']) {
  test('group stops before the second press after ' + change, async () => {
    const { r, sent, hook, area, brush, win, setWindow, move, cover, loseTree } = await setup()
    await r.tool('look_at_screen')
    hook(async () => {
      if (change === 'popup') setWindow({ ...win, id: '2' })
      if (change === 'window moved') setWindow({ ...win, bounds: { ...win.bounds, x: 1 } })
      if (change === 'tool reset') brush.selected = false
      if (change === 'surface moved') area.y++
      if (change === 'tool replaced') brush.nativeId = 'other-pen'
      if (change === 'surface replaced') area.nativeId = 'other-page'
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

for (const name of ['windows', 'macos', 'linux'] as const) {
  test(name + ' gestures allow passive surfaces without classification and block failed or actionable hits', async () => {
    const window = { ...fakeShot.window, id: 'editor', bounds: fakeShot.screen }
    const canvas = { type: 'Canvas', name: 'Drawing canvas', ...fakeShot.screen, hitId: 'hit', nativeId: 'canvas',
      enabled: true, modal: false, actions: [] }
    let lookup: PointHit | null = null, scans = 0, sent = 0
    const { p } = fakePlatform({
      name, restoreFocus: async () => window, screenshot: async () => ({ ...fakeShot, window }),
      cursor: async () => ({ x: 100, y: 100 }),
      pointAt: async (_, __, budget, purpose) => {
        expect(budget).toBe(1500)
        expect(purpose).toBe('click')
        return lookup
      },
      uiTree: async () => { scans++; return { window, elements: [] } },
      drag: async () => { sent++ }, pointerPath: async () => { sent++ }
    })
    const control = makeControl(p)
    const drag = () => Effect.runPromise(Effect.result(control.drag(20, 100, 100, 100)))
    const draw = async () => {
      await Effect.runPromise(control.screenshot())
      return Effect.runPromise(Effect.result(control.pointerPath({ paths: [stroke()] },
        new AbortController().signal, { attempted: 0, completed: 0 })))
    }
    const blocked: Array<PointHit | null> = [
      null, { window, control: null, reason: 'ambiguous' }, { window, control: canvas, reason: 'provider_failed' },
      { window, control: null, reason: 'unsafe_ancestor' }, { window, control: null, reason: 'stale_hit' },
      { window, control: null, reason: 'missing_identity' }, { window, control: null, reason: 'target_changed' },
      { window: { ...window, blocked: true }, control: null },
      { window: { ...window, bounds: {...window.bounds, x: 9} }, control: null },
      { window: { ...window, modal: true }, control: canvas }, { window: { ...window, id: 'other' }, control: canvas },
      ...[{ type: 'Button' }, { actions: ['Press'] }, { actions: ['Submit'] }, { actions: ['invoke'], type: 'Image' }, { name: 'Send' },
        { actions: ['invoke'], nativeId: undefined }, { actions: ['invoke'], hitId: undefined },
        { actions: ['invoke'], name: 'Preview' }, { actions: ['invoke'], width: 64 },
        { modal: true }, { enabled: false }, { x: 21 }, { ancestors: [{ type: 'Link', name: 'Send' }] }]
        .map(change => ({ window, control: { ...canvas, ...change } }))
    ]
    for (lookup of blocked) {
      expect((await drag())._tag).toBe('Failure')
      expect((await draw())._tag).toBe('Failure')
    }
    expect(sent).toBe(0)
    const passive = [null, { ...fakeShot.screen, type: 'Unfamiliar', name: '' }, canvas,
      { ...canvas, type: 'Slider', actions: ['range'] }]
    for (const surface of passive) {
      lookup = { window, control: surface }
      expect((await draw())._tag).toBe('Success')
      expect((await drag())._tag).toBe('Success')
    }
    expect(sent).toBe(passive.length * 2)
    expect(scans).toBe(0)
  })
}

for (const [name, action] of [['macos', 'Press'], ['linux', 'invoke']] as const) {
  test(name + ' allows one gesture on a native pressable canvas inside a document', async () => {
    const window = { ...fakeShot.window, id: 'editor', bounds: fakeShot.screen }
    const doc = { type: 'Document', name: 'Page' }
    const canvas = { ...fakeShot.screen, type: 'Canvas', name: 'Drawing canvas', enabled: true, modal: false,
      hitId: 'hit', nativeId: 'image', actions: [action], ancestors: [doc] }
    let lookup: PointHit = { window, control: canvas }
    const sent: string[] = []
    const { p } = fakePlatform({
      name, restoreFocus: async () => window, screenshot: async () => ({ ...fakeShot, window }),
      pointAt: async () => lookup,
      drag: async () => { sent.push('drag') },
      pointerPath: async () => { sent.push('stroke') }
    })
    const drag = () => Effect.runPromise(Effect.result(makeControl(p).drag(20, 100, 100, 100)))
    const draw = async (paths = [stroke()]) => {
      const c = makeControl(p)
      await Effect.runPromise(c.screenshot())
      return Effect.runPromise(Effect.result(c.pointerPath({ paths },
        new AbortController().signal, { attempted: 0, completed: 0 })))
    }
    expect((await drag())._tag).toBe('Success')
    expect((await draw())._tag).toBe('Success')
    expect((await draw([stroke(), stroke(60)]))._tag).toBe('Failure')
    // Both endpoints are inside. The middle of the stroke leaves the canvas.
    lookup = { window, control: { ...canvas, height: 114 } }
    expect((await draw())._tag).toBe('Failure')
    for (lookup of [
      { window: { ...fakeShot.window, id: window.id }, control: canvas },
      ...[{ ancestors: [] }, { ancestors: [doc, { type: 'Link', name: 'More' }] }, { actions: [action, 'other'] },
        { actions: ['select'] }, { type: 'Image' }, { name: 'Preview' }, { width: 100 },
        { nativeId: '' }, { hitId: '' }, { modal: undefined }, { enabled: undefined }]
        .map(change => ({ window, control: { ...canvas, ...change } }))
    ]) {
      expect((await drag())._tag).toBe('Failure')
      expect((await draw())._tag).toBe('Failure')
    }
    expect(sent).toEqual(['drag', 'stroke'])
  })
}

test('Windows only needs a selected tool for a grouped request or an indirect canvas lookup', async () => {
  const window = { ...fakeShot.window, id: 'editor', bounds: fakeShot.screen }
  const area = { ...fakeShot.screen, type: 'Document', name: 'Page', id: 2, nativeId: 'doc' }
  const brush = { ...fakeShot.screen, type: 'Button', name: 'Draw', id: 4, checked: true, nativeId: 'tool' }
  let elements: UiElement[] = [area, brush], proof: string | null = 'canvas', truncated = false
  let verified = 0, sent = 0, drags = 0
  let lookup: PointHit = { window, control: null, reason: 'unsafe_ancestor' }
  const { p } = fakePlatform({
    restoreFocus: async () => window, screenshot: async () => ({ ...fakeShot, window }),
    pointAt: async () => lookup,
    drag: async () => { drags++ },
    uiTree: async () => ({ window: {...window, modal: true}, elements, truncated }),
    elementState: async id => id === 2 ? area : brush,
    checksPathSurface: true,
    verifyCanvasStroke: async (x,y,id,tool) => {
      expect([x,y,id,tool]).toEqual([20,100,2,brush])
      verified++
      return proof
    },
    pointerPath: async (_, __, ___, guard) => {
      if (lookup.control) expect(guard).toEqual({hitId:'canvas'})
      else expect(guard).toEqual({surface: 2, tool: 4, canvas: {hitId:'canvas', brush}})
      sent++
    }
  })
  const draw = async (explicit = false) => {
    const c = makeControl(p)
    await Effect.runPromise(c.screenshot())
    return Effect.runPromise(Effect.result(c.pointerPath({ paths: [stroke()], ...(explicit && { surface: 2, tool: 4 }) },
      new AbortController().signal, { attempted: 0, completed: 0 })))
  }
  expect((await draw())._tag).toBe('Success')
  expect((await draw(true))._tag).toBe('Success')
  expect((await Effect.runPromise(Effect.result(makeControl(p).drag(20,100,100,100))))._tag).toBe('Failure')
  lookup = {window, control: { ...fakeShot.screen, type: 'Canvas', name: 'Drawing canvas', enabled: true, modal: false,
    nativeId: 'image', hitId: 'canvas', actions: ['invoke'], ancestors: [{ type: 'Document', name: 'Page' }] }}
  expect((await draw())._tag).toBe('Success')
  elements = [area, {...brush, name: 'Rectangle'}]
  expect((await Effect.runPromise(Effect.result(makeControl(p).drag(20,100,100,100))))._tag).toBe('Success')
  expect(drags).toBe(1)
  lookup = { window, control: null, reason: 'unsafe_ancestor' }
  elements = [area, brush]
  proof = null
  expect((await draw())._tag).toBe('Failure')
  proof = 'canvas'
  truncated = true
  expect((await draw())._tag).toBe('Failure')
  truncated = false
  for (elements of [[area], [area, {...brush, checked:false}], [area, brush, {...brush, id:5}],
    [area, brush, {...area,id:3}], [{...area,width:40},brush], [area,{...brush,name:'Share'}]]) {
    expect((await draw())._tag).toBe('Failure')
  }
  expect(verified).toBe(3)
  expect(sent).toBe(3)
})

test('drags respect window bounds, modal state and screen access even without an accessibility provider', async () => {
  let window = { ...fakeShot.window, bounds: { x: 0, y: 0, width: 110, height: 110 }, modal: false }
  let sent = 0
  const {p} = fakePlatform({ controls: false, restoreFocus: async () => window, drag: async () => { sent++ } })
  const c = makeControl(p)
  const drag = (x: number) => Effect.runPromise(Effect.result(c.drag(20, 100, x, 100)))
  expect((await drag(110))._tag).toBe('Failure')
  window = {...window, modal: true}
  expect((await drag(100))._tag).toBe('Failure')
  window = {...window, modal: false}
  c.bind(() => true, () => false, () => Effect.succeed(false))
  expect((await drag(100))._tag).toBe('Failure')
  expect(sent).toBe(0)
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
  hit = true
  await path([start, { x: 40, y: 10 }, start])
  await path([start, { x: 60, y: 10 }])
  await r.tool('look_at_screen')
  expect(await r.tool('drag', { from_x: 10, from_y: 10, to_x: 60, to_y: 10 })).toMatchObject({ isError: true })
  expect(sent).toBe(0)
})

test('indirect shape drags bind the selected tool to the native canvas and never retry an uncertain stroke', async () => {
  const window = { ...fakeShot.window, id: 'editor', bounds: fakeShot.screen }
  const area = { ...fakeShot.screen, type: 'Document', name: 'Page', id: 2, nativeId: 'doc' }
  const shape = { ...fakeShot.screen, type: 'RadioButton', name: 'Ellipse', id: 4, selected: true, nativeId: 'tool' }
  let tools: UiElement[] = [shape]
  let proof: string | null = 'canvas'
  let rejected = false
  let strokes = 0, drags = 0
  const { p } = fakePlatform({
    restoreFocus: async () => window, screenshot: async () => ({ ...fakeShot, window }),
    pointAt: async () => ({ window, control: null, reason: 'unsafe_ancestor' }),
    uiTree: async () => ({ window, elements: [area, ...tools] }),
    checksPathSurface: true,
    verifyCanvasStroke: async () => proof,
    drag: async () => { drags++ },
    pointerPath: async (samples, win, signal, guard) => {
      strokes++
      expect(guard).toEqual({ surface: 2, tool: 4, canvas: { hitId: 'canvas', brush: shape } })
      expect(win).toEqual(window)
      expect(signal.aborted).toBe(false)
      expect(samples[0]).toMatchObject({ x: 40, y: 50 })
      expect(samples.at(-1)).toMatchObject({ x: 240, y: 170 })
      if (rejected) throw Error('Canvas changed on hover')
    }
  })
  const drag = async () => {
    const c = makeControl(p)
    await Effect.runPromise(c.screenshot())
    const result = await Effect.runPromise(Effect.result(c.drag(40, 50, 240, 170)))
    expect(c.pathRelease()).toBeNull()
    return result._tag
  }
  expect(await drag()).toBe('Success')
  rejected = true
  expect(await drag()).toBe('Failure')
  rejected = false
  for (tools of [[{ ...shape, selected: false }], [shape, { ...shape, id: 5 }], [{ ...shape, name: 'Delete rectangle' }],
    [{ ...shape, type: 'ListItem' }], [{ ...shape, disabled: true }]]) expect(await drag()).toBe('Failure')
  tools = [shape]
  proof = null
  expect(await drag()).toBe('Failure')
  expect(strokes).toBe(2)
  expect(drags).toBe(0)
})
