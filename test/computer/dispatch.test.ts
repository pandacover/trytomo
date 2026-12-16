import { afterEach, expect, test } from 'bun:test'
import { Effect } from 'effect'
import { makeControl } from '../../src/main/computer/control'
import { makeDispatch, type Delivery, type Input } from '../../src/main/computer/dispatch'
import { DesktopInputError, type DesktopTarget, type PointHit } from '../../src/main/computer/platform/types'
import { disposeAll, fakePlatform, fakeShot, harness } from './fakes'

afterEach(disposeAll)

const window = { process: 'editor', title: 'Untitled', id: 'editor-id' }
const control: DesktopTarget = { type: 'Button', name: '次へ', nativeId: 'control', hitId: 'hit',
  x: 0, y: 0, width: 100, height: 100, enabled: true }
const click: Input = { kind: 'click', x: 20, y: 20, button: 'right', count: 2, modifiers: ['shift'] }

for (const name of ['windows', 'macos', 'linux'] as const) {
  test(name + ' uses the model-selected input in an unfamiliar UI', async () => {
    const sent: Delivery[] = []
    const { p } = fakePlatform({
      name, foreground: async () => window,
      pointAt: async () => ({ window, control }),
      uiTree: async () => { throw Error('Ordinary action should not require the containing panel') }
    })
    const dispatch = makeDispatch(p)
    const run = (input: Input) => Effect.runPromise(dispatch(window, input, () => true, async d => { sent.push(d) }))
    await run(click)
    await run({ kind: 'keys', combo: 'enter' })
    await run({ kind: 'entry', text: 'one\ntwo' })
    expect(sent).toEqual([{ hitId: 'hit' }, {}, {}])
  })
}

test('a missing control description leaves screenshot input available', async () => {
  for (const reason of ['missing_identity', 'ambiguous', 'budget_exhausted', 'provider_failed', 'unsafe_ancestor'] as const) {
    const { p } = fakePlatform({ pointAt: async () => ({ window, control: null, reason }) })
    const dispatch = makeDispatch(p)
    expect(await Effect.runPromise(dispatch(window, click, () => true, async d => d))).toEqual({})
  }
})

test('a point in a different window, an out-of-bounds hit and a disabled hit stop input', async () => {
  const lookups: PointHit[] = [
    { window: { ...window, id: 'other' }, control },
    { window: { ...window, modal: true }, control },
    { window, control: { ...control, x: 30 } },
    { window, control: { ...control, enabled: false } }
  ]
  const { p } = fakePlatform({ pointAt: async () => lookups.shift() ?? null })
  const dispatch = makeDispatch(p)
  for (const reason of ['target_changed', 'target_changed', 'target_changed', 'stale_hit']) {
    expect(await Effect.runPromise(Effect.result(dispatch(window, click, () => true, async () => {
      throw Error('Dispatched a known wrong target')
    })))).toMatchObject({ _tag: 'Failure', failure: { reason } })
  }
})

test('a canceled lookup, a hover replacement and uncertain native delivery each end the action', async () => {
  let active = true
  let calls = 0
  let stopOnLookup = true
  const { p } = fakePlatform({ pointAt: async () => {
    if (stopOnLookup) active = false
    return { window, control }
  } })
  const dispatch = makeDispatch(p)
  const act = (send: () => Promise<void>) => Effect.runPromise(Effect.result(dispatch(window, click, () => active, send)))
  expect(await act(async () => { calls++ })).toMatchObject({ _tag: 'Failure', failure: { reason: 'stopped' } })
  expect(calls).toBe(0)
  stopOnLookup = false
  active = true
  for (const [reason, failure] of [['target_changed', new DesktopInputError('target_changed')],
    ['uncertain_delivery', new Error('private provider response')]] as const) {
    expect(await act(async () => { calls++; throw failure })).toMatchObject({ _tag: 'Failure', failure: { reason } })
  }
  expect(calls).toBe(2)
})

test('uncertain click cannot repeat until a fresh explicit screenshot of that window', async () => {
  const events: { x: number; count: number }[] = []
  let foreground = window
  let cursor = { x: 0, y: 0 }
  const other = { ...window, id: 'other' }
  const { p } = fakePlatform({
    restoreFocus: async () => foreground,
    screenshot: async () => ({ ...fakeShot, window: foreground }),
    cursor: async () => cursor,
    click: async (x, y, _button, count) => {
      cursor = { x, y }
      events.push({ x, count })
      if (events.length === 1) throw Error('Lost native response after the first press')
    }
  })
  const control = makeControl(p)
  const run = (x = 20, count = 1) => Effect.runPromise(Effect.result(control.click(x, 20, 'left', count)))
  const blocked = { _tag: 'Failure', failure: { decision: { reason: 'repeat_blocked' } } }
  expect(await run()).toMatchObject({ _tag: 'Failure', failure: { decision: { reason: 'uncertain_delivery' } } })
  expect(await run()).toMatchObject(blocked)
  expect((await run(30))._tag).toBe('Success')
  await Effect.runPromise(control.screenshot())
  expect(await run()).toMatchObject(blocked)
  foreground = other
  await Effect.runPromise(control.screenshot(true))
  foreground = window
  control.forgetShot()
  expect(await run()).toMatchObject(blocked)
  await Effect.runPromise(control.screenshot(true))
  expect((await run())._tag).toBe('Success')
  expect((await run())._tag).toBe('Success')
  expect((await run(20, 2))._tag).toBe('Success')
  expect(events).toEqual([{ x: 20, count: 1 }, { x: 30, count: 1 }, { x: 20, count: 1 },
    { x: 20, count: 1 }, { x: 20, count: 2 }])
})

test('two retained element IDs for one native control cannot repeat the same uncertain invocation', async () => {
  const { p } = fakePlatform({ elementState: async id => ({ ...control, id }) })
  const dispatch = makeDispatch(p)
  const invoke = (id: number, send: () => Promise<void>) =>
    Effect.runPromise(Effect.result(dispatch(window, { kind: 'invoke', id }, () => true, send)))
  expect(await invoke(1, async () => { throw Error('Lost invocation result') }))
    .toMatchObject({ _tag: 'Failure', failure: { reason: 'uncertain_delivery' } })
  expect(await invoke(2, async () => {}))
    .toMatchObject({ _tag: 'Failure', failure: { reason: 'repeat_blocked' } })
})

const invokeAtPoint: Input = { kind: 'invoke', id: 1 }
const clickAtPoint: Input = { kind: 'click', x: 50, y: 50, button: 'left', count: 1, modifiers: [] }

const row = { id: 1, type: 'Row', name: 'Clip', x: 0, y: 0, width: 100, height: 100 }

for (const first of ['element', 'point'] as const) {
  test(`a lost macOS ${first} click blocks the equivalent retry without a native identifier`, async () => {
    const presses: string[] = []
    const press = async (via: string) => {
      presses.push(via)
      if (presses.length === 1) throw Error('Lost reply after mouse-up')
      return 'clicked'
    }
    const { p } = fakePlatform({
      name: 'macos',
      elementRect: async () => row, elementState: async () => row,
      pointAt: async () => ({ window: fakeShot.window, control: null, reason: 'missing_identity' }),
      cursor: async () => ({ x: 50, y: 50 }),
      invoke: () => press('invoke'),
      click: async (x, y) => { await press(`click ${x},${y}`) }
    })
    const c = makeControl(p)
    const element = () => Effect.runPromise(Effect.result(c.invoke(row.id)))
    const point = () => Effect.runPromise(Effect.result(c.click(50, 50, 'left', 1)))
    const [send, retry] = first === 'element' ? [element, point] as const : [point, element] as const
    expect(await send()).toMatchObject({ failure: { decision: { reason: 'uncertain_delivery' } } })
    await Effect.runPromise(c.screenshot())
    expect(await retry()).toMatchObject({ failure: { decision: { reason: 'repeat_blocked' } } })
    expect(presses).toEqual(['click 50,50'])
    await Effect.runPromise(c.screenshot(true))
    expect((await retry())._tag).toBe('Success')
    expect(presses).toEqual(['click 50,50', 'click 50,50'])
  })
}

test('a macOS row without a native identifier uses the revalidated centre for input and pointer tracking', async () => {
  const { p, calls } = fakePlatform({
    name: 'macos',
    elementRect: async () => row,
    elementState: async () => ({ ...row, x: 100, width: 101 }),
    pointAt: async () => null
  })
  const c = makeControl(p)
  expect(await Effect.runPromise(c.invoke(row.id))).toBe('clicked')
  await Effect.runPromise(c.keys('enter'))
  expect(calls).toEqual(['click 151,50', 'keys enter'])
})

test('losing screen access during a Mac element lookup cannot bypass click dispatch', async () => {
  let inspect = true
  const { p, calls } = fakePlatform({
    name: 'macos',
    elementRect: async () => { inspect = false; return row },
    invoke: async () => { calls.push('invoke'); return 'clicked' }
  })
  const c = makeControl(p)
  c.bind(() => true, () => inspect)
  expect(await Effect.runPromise(Effect.result(c.invoke(row.id))))
    .toMatchObject({ failure: { decision: { reason: 'target_changed' } } })
  expect(calls).toEqual([])
})

test('an asynchronous checkbox update before dispatch cannot toggle the goal back off', async () => {
  let reads = 0, presses = 0
  const { p } = fakePlatform({
    name: 'macos',
    elementState: async id => ({ ...control, type: 'CheckBox', id, checked: ++reads > 1, canPress: true }),
    prefersNativeInvoke: el => !!el.canPress,
    invoke: async () => { presses++; return 'invoked' }
  })
  const c = makeControl(p)
  expect(await Effect.runPromise(Effect.result(c.invoke(1, { checked: true }))))
    .toMatchObject({ failure: { decision: { reason: 'target_changed' } } })
  expect(await Effect.runPromise(c.invoke(1, { checked: true }))).toBe('already set')
  expect(presses).toBe(0)
})

test('a native press is bound to live state and cannot be retried by clicking its centre after a lost response', async () => {
  const live = { ...control, id: 1, canPress: true }
  const calls: string[] = []
  let invoked: unknown
  const { p } = fakePlatform({
    name: 'macos',
    elementState: async () => live,
    prefersNativeInvoke: el => el.canPress === true,
    pointAt: async () => { calls.push('lookup'); return { window, control } },
    restoreFocus: async () => window,
    invoke: async (id, expected) => {
      calls.push('invoke')
      invoked = { id, expected }
      throw Error('Lost native response')
    },
    click: async () => { calls.push('click') }
  })
  const c = makeControl(p)
  expect(await Effect.runPromise(Effect.result(c.invoke(1))))
    .toMatchObject({ failure: { decision: { reason: 'uncertain_delivery' } } })
  expect(await Effect.runPromise(Effect.result(c.click(50, 50, 'left', 1))))
    .toMatchObject({ failure: { decision: { reason: 'repeat_blocked' } } })
  expect(calls).toEqual(['invoke', 'lookup'])
  expect(invoked).toEqual({ id: 1, expected: live })
})

for (const [first, retry] of [[invokeAtPoint, clickAtPoint], [clickAtPoint, invokeAtPoint]] as const) {
  test(`uncertain ${first.kind} blocks an equivalent ${retry.kind} until the outcome is checked`, async () => {
    const { p } = fakePlatform({
      elementState: async id => ({ ...control, id }),
      pointAt: async () => ({ window, control })
    })
    const dispatch = makeDispatch(p)
    const sent: Delivery[] = []
    const run = (input: Input) => Effect.runPromise(Effect.result(dispatch(window, input, () => true, async delivery => {
      sent.push(delivery)
      if (sent.length === 1) throw Error('Lost response after the first press')
    })))

    expect(await run(first)).toMatchObject({ _tag: 'Failure', failure: { reason: 'uncertain_delivery' } })
    expect(await run(retry)).toMatchObject({ _tag: 'Failure', failure: { reason: 'repeat_blocked' } })
    expect(sent).toHaveLength(1)
    expect((await run({ ...clickAtPoint, count: 2 }))._tag).toBe('Success')
    dispatch.beginReview()(window)
    expect((await run(retry))._tag).toBe('Success')
    expect(sent).toHaveLength(3)
    expect(sent[first.kind === 'invoke' ? 0 : 2]).toEqual({ hitId: 'hit', point: { x: 50, y: 50 } })
  })
}

test('an observation begun while an input is still in flight cannot clear later uncertainty', async () => {
  const { p } = fakePlatform()
  const dispatch = makeDispatch(p)
  const run = (send: () => Promise<void>) => Effect.runPromise(Effect.result(dispatch(window, click, () => true, send)))
  const started = Promise.withResolvers<void>()
  const lost = Promise.withResolvers<void>()
  const sending = run(async () => { started.resolve(); await lost.promise })
  await started.promise
  const staleReview = dispatch.beginReview()
  lost.reject(Error('Lost the native response'))
  expect(await sending).toMatchObject({ _tag: 'Failure', failure: { reason: 'uncertain_delivery' } })
  staleReview(window)
  expect(await run(async () => {})).toMatchObject({ _tag: 'Failure', failure: { reason: 'repeat_blocked' } })
  dispatch.beginReview()(window)
  expect((await run(async () => {}))._tag).toBe('Success')
})

test('a definitely rejected press can retry without a new observation', async () => {
  const { p } = fakePlatform()
  const dispatch = makeDispatch(p)
  const run = (send: () => Promise<void>) => Effect.runPromise(Effect.result(dispatch(window, click, () => true, send)))
  expect(await run(async () => { throw new DesktopInputError('target_changed') }))
    .toMatchObject({ _tag: 'Failure', failure: { reason: 'target_changed' } })
  expect((await run(async () => {}))._tag).toBe('Success')
})

test('a known foreground change stops a raw fallback even when hit lookup finds no control', async () => {
  let front = window
  const { p } = fakePlatform({
    pointAt: async () => { front = { ...window, id: 'other' }; return null },
    actualForeground: async () => front
  })
  const dispatch = makeDispatch(p)
  expect(await Effect.runPromise(Effect.result(dispatch(window, click, () => true, async () => {
    throw Error('Dispatched into a changed foreground')
  })))).toMatchObject({ _tag: 'Failure', failure: { reason: 'target_changed' } })
})

test('a replaced native ID cannot redirect a named action or a selected element', async () => {
  const observed = { ...control, id: 1 }
  const replacement = { ...observed, nativeId: 'replacement' }
  const { p } = fakePlatform({ pointAt: async () => ({ window, control: replacement }), elementState: async () => observed })
  const dispatch = makeDispatch(p)
  const invoke: Input = { kind: 'invoke', id: observed.id }
  for (const input of [invoke, { ...invoke, expected: replacement }] as Input[]) {
    expect(await Effect.runPromise(Effect.result(dispatch(window, input, () => true, async () => {
      throw Error('Dispatched a replacement target')
    })))).toMatchObject({ _tag: 'Failure', failure: { reason: 'target_changed' } })
  }
})

test('the normal computer tools work without an accessibility provider and without extra approval', async () => {
  const h = await harness({ name: 'linux', controls: false, pointAt: async () => { throw Error('No accessibility') },
    screenshot: async () => ({ ...fakeShot, window }), restoreFocus: async () => window })
  const r = await h.reply()
  await r.tool('look_at_screen')
  expect(await r.tool('click', { x: 20, y: 20, button: 'right' })).not.toMatchObject({ isError: true })
  expect(await r.tool('press_keys', { combo: 'enter' })).not.toMatchObject({ isError: true })
  expect(await r.tool('type_text', { text: 'one\ntwo' })).not.toMatchObject({ isError: true })
  expect(h.calls).toEqual(expect.arrayContaining(['click 40,40', 'keys enter', 'type one\ntwo']))
  expect(h.cu.waiting()).toBeFalsy()
  expect(r.steps.every(s => s.label !== 'Approval')).toBe(true)
})
