import { afterEach, expect, test } from 'bun:test'
import { FRAME_LIMIT, MAX_FRAME_CHARS, recentFrames } from '../../src/main/computer/recentFrames'
import { visibleArea, type Screenshot, type WindowInfo } from '../../src/main/computer/platform/types'
import { disposeAll, fakePlatform, fakeShot, harness, sleep, until } from './fakes'

const window: WindowInfo = {
  ...fakeShot.window, id: 'one', screen: { ...fakeShot.screen, x: -2048 },
  bounds: { x: -400, y: 100, width: 800, height: 450 }
}
const shot = { ...fakeShot, window, screen: { x: -400, y: 100, width: 400, height: 450 }, data: 'private pixels' }
const signal = () => new AbortController().signal
afterEach(disposeAll)

test('negative-origin display clips the observed window, drops oldest frames and never captures a cursor', async () => {
  expect(visibleArea(window)).toEqual(shot.screen)
  let count = 0
  const { p } = fakePlatform({ screenshot: async (_, options) => {
    expect(options?.observation).toEqual(window)
    expect(options?.cursor).toBe(false)
    return { ...shot, data: String(++count) }
  } })
  const frames = recentFrames(p, () => true)
  frames.start(window, signal())
  try {
    for (let i = 0; i < 10; i++) await frames.sample()
    expect(frames.size).toBe(FRAME_LIMIT)
    expect(frames.latest()?.version).toBe(10)
    expect(frames.latest(-1)).toBeUndefined()
    expect(JSON.stringify(frames)).not.toContain('pixels')
  } finally { frames.clear() }
})

for (const reason of ['permission', 'stop', 'protected', 'app', 'display', 'size', 'task', 'modal']) {
  test('revokes recent and pending frames on ' + reason, async () => {
    let allowed = true
    let later = false
    const pending = Promise.withResolvers<Screenshot>()
    const { p } = fakePlatform({ screenshot: async () => later ? pending.promise : shot })
    const frames = recentFrames(p, () => allowed)
    const other = recentFrames(p, () => true)
    const abort = new AbortController()
    frames.start(window, abort.signal)
    await frames.sample()
    expect(frames.latest()?.shot.data).toBe(shot.data)
    expect(other.latest()).toBeUndefined()
    later = true
    const current = frames.sample()
    switch (reason) {
      case 'permission': allowed = false; break
      case 'stop': abort.abort(); break
      case 'task': frames.start({ ...window, id: 'new' }, signal()); break
      case 'app': pending.resolve({ ...shot, window: { ...window, id: 'other' } }); break
      case 'display': pending.resolve({ ...shot, window: { ...window, screen: fakeShot.screen } }); break
      case 'modal': pending.resolve({ ...shot, window: { ...window, modal: true } }); break
      case 'size': pending.resolve({ ...shot, data: 'x'.repeat(MAX_FRAME_CHARS + 1) }); break
      case 'protected': pending.reject(new Error('Unavailable')); break
    }
    pending.resolve(shot)
    expect(await current).toBeUndefined()
    expect(frames.size).toBe(0)
    expect(frames.latest()).toBeUndefined()
    frames.clear()
  })
}

test('one active reply samples after an authorized read, another cannot borrow it and Stop ends capture', async () => {
  let reads = 0
  const h = await harness({
    uiTree: async () => ({ window, elements: [] }),
    screenshot: async () => { reads++; return shot }
  })
  const old = process.env.TOMO_CONTINUOUS_OBSERVATION
  process.env.TOMO_CONTINUOUS_OBSERVATION = '1'
  const first = await h.reply(), second = await h.reply()
  try {
    expect(reads).toBe(0)
    await first.tool('ui_elements')
    await until(() => reads >= 2)
    expect(await second.mod.initialObservation!(signal())).toBeNull()
    await h.run(h.cu.stop)
    const stopped = reads
    await sleep(180)
    expect(reads).toBe(stopped)
    expect(JSON.stringify(first.steps)).not.toContain('pixels')
    expect(h.calls.filter(c => c !== 'remember')).toEqual([])
  } finally {
    if (old == null) delete process.env.TOMO_CONTINUOUS_OBSERVATION
    else process.env.TOMO_CONTINUOUS_OBSERVATION = old
    await first.mod.end?.()
    await second.mod.end?.()
    await first.client.close()
    await second.client.close()
  }
})

test('an embedded dialog hint calls for target revalidation without revoking the entire window', async () => {
  let dialogHint = false
  const { p } = fakePlatform({ screenshot: async () => ({ ...shot, window: { ...window, dialogHint } }) })
  const events: string[] = []
  const frames = recentFrames(p, () => true, {
    changed: (reason, _, blocking) => events.push(blocking ? 'blocking' : reason)
  })
  frames.start(window, signal())
  try {
    frames.pin((await frames.sample())!)
    dialogHint = true
    await frames.sample()
    await frames.sample()
    expect(events).toEqual(['dialog'])
    expect(frames.active).toBe(true)
    expect(frames.source()?.version).toBe(1)
  } finally { frames.clear() }
})
