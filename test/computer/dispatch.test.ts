import { afterEach, expect, test } from 'bun:test'
import { Effect } from 'effect'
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
