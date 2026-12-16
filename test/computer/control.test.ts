import { describe, expect, test } from 'bun:test'
import { Effect } from 'effect'
import { TYPE_CHUNK, makeControl, typeChunks, type Control } from '../../src/main/computer/control'
import type { Platform } from '../../src/main/computer/platform/types'
import { sameContext } from '../../src/main/computer/verification'
import { fakePlatform } from './fakes'

const run = <A, E>(p: Platform, f: (c: Control) => Effect.Effect<A, E>) => Effect.runPromise(f(makeControl(p)))

// A 2560x1440 monitor at x=1920, captured down to 1280x720.
const secondMonitor = {
  screenshot: async () => ({
    data: '',
    mime: 'image/jpeg' as const,
    imageWidth: 1280,
    imageHeight: 720,
    screen: { x: 1920, y: 0, width: 2560, height: 1440 },
    window: { title: 'Notepad', process: 'notepad' }
  })
}

describe('Control', () => {
  test('the same coordinates on a changed or missing display do not preserve a frame', async () => {
    const shot = await secondMonitor.screenshot()
    const window = { ...shot.window, screen: shot.screen, displayId: 'first' }
    expect(sameContext(window, { ...window })).toBe(true)
    for (const displayId of ['replacement', undefined]) {
      const next = { ...window, displayId }
      expect(sameContext(window, next)).toBe(false)
      const f = fakePlatform({ restoreFocus: async () => next })
      const c = makeControl(f.p)
      c.adopt({ ...shot, window })
      const r = await Effect.runPromise(Effect.result(c.click(1925, 60, 'left', 1)))
      expect(r._tag).toBe('Failure')
      expect(c.lastWindow()).toBeNull()
      expect(f.calls).toEqual([])
    }
  })

  test("maps screenshot pixels to the monitor's physical pixels, and back", async () => {
    const { p } = fakePlatform(secondMonitor)
    const c = makeControl(p)
    const pt = await Effect.runPromise(Effect.andThen(c.screenshot(), c.toScreen(640, 360)))
    expect(pt).toEqual({ x: 1920 + 1280, y: 720 })
    expect(await Effect.runPromise(c.rectToScreen({ x: 10, y: 20, width: 30, height: 40 }))).toEqual({ x: 1940, y: 40, width: 60, height: 80 })
    expect(c.rectToImage({ x: 1940, y: 40, width: 60, height: 80 })).toEqual({ x: 10, y: 20, width: 30, height: 40 })
  })

  test('pointer jitter allows another click, but a takeover blocks it', async () => {
    const f = fakePlatform()
    const c = makeControl(f.p)
    await Effect.runPromise(c.click(100, 100, 'left', 1))
    f.moveMouse(104, 103)
    await Effect.runPromise(c.click(120, 120, 'left', 1))
    f.moveMouse(400, 380)
    const result = await Effect.runPromise(Effect.result(c.click(140, 140, 'left', 1)))
    expect(result._tag === 'Failure' && result.failure._tag).toBe('UserTookOver')
    expect(f.calls).toEqual(['click 100,100', 'click 120,120'])
  })

  test('refuses to type into an elevated window it can\'t control', async () => {
    const f = fakePlatform({ restoreFocus: async () => ({ title: 'Admin PowerShell', process: 'powershell', blocked: true }) })
    const r = await run(f.p, (c) => Effect.result(c.type('hello')))
    expect(r._tag).toBe('Failure')
    expect(r._tag === 'Failure' && (r.failure as { message?: string }).message).toContain('running as administrator')
    expect(f.calls).toEqual([])
  })

  test('Stop lands between typed chunks, and input works again after resume', async () => {
    let cancels = 0
    const f = fakePlatform({ cancel: async () => void cancels++ })
    const r = await run(f.p, (c) =>
      Effect.gen(function* () {
        setTimeout(() => c.cancel(), 100)
        const first = yield* Effect.result(c.type('a'.repeat(400)))
        const blocked = yield* Effect.result(c.click(5, 5, 'left', 1))
        c.resume()
        yield* c.type('ok')
        return { first, blocked }
      })
    )
    expect(cancels).toBe(1)
    expect(r.first._tag).toBe('Failure')
    expect(r.blocked._tag).toBe('Failure')
    const typed = f.calls.filter((x) => x.startsWith('type a')).join('').replaceAll('type ', '')
    expect(typed.length).toBeLessThanOrEqual(2 * TYPE_CHUNK)
    expect(f.calls.at(-1)).toBe('type ok')
    expect(f.calls.some((x) => x.startsWith('click'))).toBe(false)
  })

  test('typing chunks never split an emoji', () => {
    expect(typeChunks('ab😀cd', 3)).toEqual(['ab😀', 'cd'])
    expect(typeChunks('')).toEqual([])
  })

  test('a click by UI Automation pattern does not arm the takeover check; a fallback click does', async () => {
    const f = fakePlatform()
    const c = makeControl(f.p)
    await Effect.runPromise(c.invoke(3))
    f.moveMouse(200, 200)
    await Effect.runPromise(c.keys('enter'))
    f.p.invoke = async () => 'clicked'
    await Effect.runPromise(c.invoke(3))
    f.moveMouse(500, 500)
    const r = await Effect.runPromise(Effect.result(c.keys('enter')))
    expect(r._tag === 'Failure' && r.failure._tag).toBe('UserTookOver')
  })

  test('macOS: putting text in a control clicks it, and that is not taken for the user grabbing the mouse', async () => {
    const f = fakePlatform({
      name: 'macos',
      setValue: async () => {
        f.moveMouse(120, 110)
        return 'replaced'
      }
    })
    const c = makeControl(f.p)
    await Effect.runPromise(c.click(10, 10, 'left', 1))
    expect(await Effect.runPromise(c.setValue(3, 'hello'))).toBe('replaced')
    // It used to fail here with UserTookOver: the pointer was no longer where the click left it.
    await Effect.runPromise(c.keys('enter'))
    expect(f.calls.at(-1)).toBe('keys enter')
    f.moveMouse(500, 500)
    const r = await Effect.runPromise(Effect.result(c.keys('enter')))
    expect(r._tag === 'Failure' && r.failure._tag).toBe('UserTookOver')
  })

  test('Windows: putting text in a control by UI Automation leaves the takeover check as it was', async () => {
    const rects: number[] = []
    const f = fakePlatform({
      elementRect: async (id) => {
        rects.push(id)
        return { x: 100, y: 100, width: 40, height: 20 }
      }
    })
    const c = makeControl(f.p)
    await Effect.runPromise(c.click(10, 10, 'left', 1))
    expect(await Effect.runPromise(c.setValue(3, 'hello'))).toBe('set')
    expect(rects).toEqual([])
    await Effect.runPromise(c.keys('enter'))
    expect(f.calls.at(-1)).toBe('keys enter')
  })
})
