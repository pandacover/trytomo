import { afterEach, expect, test } from 'bun:test'
import { Effect } from 'effect'
import { makeControl } from '../../src/main/computer/control'
import { frameFeedback } from '../../src/main/computer/frameFeedback'
import { recentFrames } from '../../src/main/computer/recentFrames'
import { disposeAll, fakePlatform, fakeShot, harness } from './fakes'
import { fakeApi, opts, run, text } from '../fakeResponses'

const screen = { x: -200, y: 10, width: 200, height: 100 }
const window = { ...fakeShot.window, id: 'one', screen, bounds: { ...screen, width: 180 } }
const shot = { ...fakeShot, window, screen: window.bounds, imageWidth: 90, imageHeight: 50, data: 'initial' }
afterEach(disposeAll)

test('only a stable changed region is cropped and a later ambiguous view replaces the coordinate frame', async () => {
  let data = 'before'
  const { p } = fakePlatform({ screenshot: async () => ({ ...shot, data }) })
  const c = makeControl(p)
  const frames = recentFrames(p, () => true)
  const feedback = frameFeedback(frames, c, undefined,
    data => ({ width: 90, height: 50, pixels: Buffer.alloc(90 * 50 * 4, data === 'after' ? 255 : 0) }),
    () => ({ data: 'crop', mime: 'image/jpeg' }))
  frames.start(window, new AbortController().signal)
  try {
    const first = (await frames.sample())!
    frames.pin(first)
    c.adopt(first.shot)
    data = 'after'
    feedback.request(performance.now(), { x: -120, y: 20, width: 60, height: 40 })
    await frames.sample()
    const crop = await feedback.take()
    expect(crop).toMatchObject({ image: { data: 'crop' } })
    expect(JSON.stringify(crop)).toContain('(40, 5)')
    expect(frames.source({ x: -100, y: 32 })?.shot.data).toBe("after")
    expect(frames.source({ x: -190, y: 32 })?.shot.data).toBe("before")
    expect(await feedback.take()).toBeUndefined()
    expect(await Effect.runPromise(c.toScreen(40, 5))).toEqual({ x: -120, y: 20 })
    feedback.request(performance.now())
    expect(await feedback.take()).toMatchObject({ image: { data: 'after' } })
    feedback.request(performance.now())
    frames.clear()
    expect(await feedback.take()).toBeUndefined()
  } finally { frames.clear() }
})

test('incomplete accessibility on a second display supplies only the selected visual frame on the first HTTP request', async () => {
  const old = process.env.TOMO_CONTINUOUS_OBSERVATION
  process.env.TOMO_CONTINUOUS_OBSERVATION = '1'
  const h = await harness({ foreground: async () => window, actualForeground: async () => window,
    uiTree: async () => ({ window, elements: [], truncated: true }),
    screenshot: async () => shot })
  const r = await h.reply()
  try {
    const api = fakeApi(text('Done'))
    const output = await run('Inspect my active window', opts(api.fetch, {
      initialObservation: { source: 'computer', prepare: r.mod.initialObservation! }
    }))
    expect(JSON.stringify(api.requests[0]?.body.input)).toContain('data:image/jpeg;base64,initial')
    expect(JSON.stringify(output)).not.toContain('base64,initial')
    expect(api.requests).toHaveLength(1)
    expect(h.calls.filter(x => x !== 'remember')).toEqual([])
  } finally {
    if (old === undefined) delete process.env.TOMO_CONTINUOUS_OBSERVATION
    else process.env.TOMO_CONTINUOUS_OBSERVATION = old
    await r.mod.end?.()
    await r.client.close()
  }
})

for (const event of ['moved', 'animation', 'dialog', 'field', 'restore', 'display', 'takeover'] as const)
  test('an action arriving after visual planning rechecks only its dependencies on ' + event, async () => {
    const old = process.env.TOMO_CONTINUOUS_OBSERVATION
    process.env.TOMO_CONTINUOUS_OBSERVATION = '1'
    let changed = false, restored = false, samples = 0
    const front = async () => ({ ...window, busy: !changed,
      displayId: changed && event === 'display' ? 'other' : 'one',
      modal: changed && event === 'dialog' })
    const h = await harness({
      foreground: front, actualForeground: front,
      restoreFocus: async () => { restored = true; return front() },
      focused: async () => ({ type: 'Edit', name: changed && (event === 'field' || (event === 'restore' && restored)) ? 'Other' : 'Original' }),
      uiTree: async () => ({ window: await front(), elements: [], truncated: true }),
      screenshot: async (_, options) => {
        if (!options?.observation) throw Error('unexpected full display')
        samples++
        return { ...shot, window: await front(), data: changed ? event : 'initial' }
      }
    }, { decodeFrame: data => {
      const pixels = Buffer.alloc(90 * 50 * 4)
      if (data === 'moved') pixels.fill(255)
      if (data === 'animation') pixels.fill(255, 0, 90 * 4 * 4)
      return { width: 90, height: 50, pixels }
    } })
    const r = await h.reply()
    try {
      const read = await r.mod.initialObservation!(r.ctx.signal)
      expect(await read?.read()).toMatchObject({ image: { data: 'initial' } })
      changed = true
      if (event === 'takeover') h.cu.pointing(true)
      await Bun.sleep(120)
      if (event !== 'takeover') expect(samples).toBeGreaterThan(1)
      expect(h.calls.filter(x => x !== 'remember')).toEqual([])
      const keyboard = ['dialog', 'field', 'restore', 'display'].includes(event)
      const result = keyboard ? await r.tool('type_text', { text: 'test', screenshot: false })
        : await r.tool('move_mouse', { x: 45, y: 25, screenshot: false })
      if (event === 'animation') expect(h.calls).toContain('move -110,60')
      else {
        expect('denied' in result || result.isError).toBe(true)
        expect(h.calls.filter(x => x !== 'remember')).toEqual([])
      }
    } finally {
      if (old === undefined) delete process.env.TOMO_CONTINUOUS_OBSERVATION
      else process.env.TOMO_CONTINUOUS_OBSERVATION = old
      await r.mod.end?.()
      await r.client.close()
    }
  })

test('cancelling during a stalled post-action capture releases the request and drops the late result', async () => {
  const gate = Promise.withResolvers<typeof shot>()
  const started = Promise.withResolvers<void>()
  const { p } = fakePlatform({ screenshot: () => { started.resolve(); return gate.promise } })
  const frames = recentFrames(p, () => true)
  const controller = new AbortController()
  const feedback = frameFeedback(frames, makeControl(p))
  frames.start(window, controller.signal)
  feedback.request(performance.now())
  const waiting = feedback.take()
  await started.promise
  controller.abort()
  expect(await waiting).toBeUndefined()
  gate.resolve(shot)
  expect(frames.source()).toBeUndefined()
})
