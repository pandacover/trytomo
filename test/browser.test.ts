// The built-in browser's service (src/main/services/Browser.ts) against a stand-in for the panel's
// <webview>: key names, where a click by x and y lands on a scaled display, and screencast frames.
import { afterAll, describe, expect, test } from 'bun:test'
import { Effect, ManagedRuntime } from 'effect'
import type { BrowserEvent } from '../src/shared/types'
import { Browser, CURSOR_GLIDE_MS, FRAME_MS, parseKeys } from '../src/main/services/Browser'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('browser key names', () => {
  test('names match whatever their case, with the aliases the computer tools use', () => {
    for (const name of ['Enter', 'enter', 'ENTER', 'return']) expect(parseKeys(name)).toEqual({ key: 'Enter', code: 'Enter', vk: 13, modifiers: 0, text: '\r' })
    for (const name of ['Escape', 'escape', 'Esc', 'esc']) expect(parseKeys(name)).toMatchObject({ key: 'Escape', vk: 27 })
    expect(parseKeys('del')).toMatchObject({ key: 'Delete', vk: 46 })
    expect(parseKeys('down')).toMatchObject({ key: 'ArrowDown', code: 'ArrowDown', vk: 40 })
    expect(parseKeys('space')).toEqual({ key: ' ', code: 'Space', vk: 32, modifiers: 0, text: ' ' })
    expect(parseKeys('F5')).toEqual({ key: 'F5', code: 'F5', vk: 116, modifiers: 0 })
    expect(parseKeys('f12')).toMatchObject({ key: 'F12', vk: 123 })
  })

  test('modifiers in any case; a chord types no text', () => {
    for (const combo of ['Control+A', 'ctrl+a', 'CTRL+A', 'control + a']) expect(parseKeys(combo)).toEqual({ key: 'a', code: 'KeyA', vk: 65, modifiers: 2 })
    expect(parseKeys('cmd+a')).toMatchObject({ key: 'a', modifiers: 4 })
    expect(parseKeys('shift+Tab')).toEqual({ key: 'Tab', code: 'Tab', vk: 9, modifiers: 8 })
    expect(parseKeys('Control+Shift+t')).toEqual({ key: 'T', code: 'KeyT', vk: 84, modifiers: 10 })
    expect(parseKeys('ctrl+/')).toEqual({ key: '/', code: 'Slash', vk: 191, modifiers: 2 })
    expect(parseKeys('Control++')).toMatchObject({ key: '+', modifiers: 2 })
    expect(parseKeys('alt+enter')).toEqual({ key: 'Enter', code: 'Enter', vk: 13, modifiers: 1 })
  })

  test('one character keeps its case and types itself', () => {
    expect(parseKeys('a')).toEqual({ key: 'a', code: 'KeyA', vk: 65, modifiers: 0, text: 'a' })
    expect(parseKeys('A')).toEqual({ key: 'A', code: 'KeyA', vk: 65, modifiers: 0, text: 'A' })
    expect(parseKeys('shift+a')).toMatchObject({ key: 'A', text: 'A', modifiers: 8 })
    expect(parseKeys('7')).toEqual({ key: '7', code: 'Digit7', vk: 55, modifiers: 0, text: '7' })
    expect(parseKeys('+')).toMatchObject({ key: '+', text: '+' })
    expect(parseKeys('?')).toEqual({ key: '?', code: '', vk: 0, modifiers: 0, text: '?' })
  })

  test('a name that is no key or modifier is an error, not a key event for nothing', () => {
    expect(() => parseKeys('banana')).toThrow('Unknown key "banana"')
    expect(() => parseKeys('ctrl+banana')).toThrow('Unknown key "banana"')
    expect(() => parseKeys('hyper+a')).toThrow('Unknown modifier "hyper"')
    expect(() => parseKeys('Control')).toThrow('Unknown key "Control"')
    expect(() => parseKeys('  ')).toThrow('No key')
  })
})

describe('the browser service', () => {
  const runtimes: Array<{ dispose: () => Promise<void> }> = []
  afterAll(async () => {
    for (const rt of runtimes) await rt.dispose()
  })

  /** A webview whose viewport is `css` page pixels wide, captured at `scale` device pixels to one. */
  const page = (css: { width: number; height: number }, scale: number) => {
    const commands: Array<{ method: string; params: Record<string, unknown> }> = []
    const resized: number[] = []
    let onMessage: (e: unknown, method: string, params: Record<string, unknown>) => void = () => {}
    const image = (width: number, height: number) => ({
      getSize: () => ({ width, height }),
      resize: (o: { width: number }) => {
        resized.push(o.width)
        return image(o.width, Math.round((height * o.width) / width))
      },
      toJPEG: () => Buffer.from(`jpeg ${width}`),
      toPNG: () => Buffer.from(`png ${width}`)
    })
    const wc = {
      getType: () => 'webview',
      isDestroyed: () => false,
      isLoading: () => false,
      isWaitingForResponse: () => false,
      once: () => {},
      mainFrame: {
        executeJavaScript: async (js: string) => (js === 'innerWidth' ? css.width : js.startsWith('[innerWidth') ? [css.width, css.height] : { url: 'https://example.com/', title: 'Example', elements: '', text: '', scroll: { y: 0, height: css.height, viewport: css.height } })
      },
      capturePage: async (r?: { width: number; height: number }) => (r ? image(Math.round(r.width * scale), Math.round(r.height * scale)) : image(Math.round(css.width * scale), Math.round(css.height * scale))),
      debugger: {
        on: (_: string, f: typeof onMessage) => void (onMessage = f),
        isAttached: () => true,
        attach: () => {},
        sendCommand: async (method: string, params: Record<string, unknown> = {}) => void commands.push({ method, params })
      }
    } as unknown as import('electron').WebContents
    return { wc, commands, resized, frame: (data: string) => onMessage(null, 'Page.screencastFrame', { data, sessionId: 1 }) }
  }

  const browserOn = async (wc: import('electron').WebContents) => {
    const events: BrowserEvent[] = []
    const rt = ManagedRuntime.make(Browser.layer((e) => void events.push(e), () => wc))
    runtimes.push(rt)
    const b = await rt.runPromise(Effect.gen(function* () { return yield* Browser }))
    await rt.runPromise(b.attach(1))
    return { rt, b, events }
  }
  const pressedAt = (commands: Array<{ method: string; params: Record<string, unknown> }>) => {
    const p = commands.find((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed')!.params
    return { x: p.x, y: p.y }
  }
  const widthOf = (dataUrl: string) => Number(Buffer.from(dataUrl.replace(/^data:[^,]*,/, ''), 'base64').toString().replace('jpeg ', ''))

  test('at 150% the screenshot is in page pixels, so a point read off it is where the click goes', async () => {
    const p = page({ width: 890, height: 548 }, 1.5)
    const { rt, b } = await browserOn(p.wc)
    const shot = await rt.runPromise(b.screenshot())
    // 1335 device pixels wide, given to the model 890 wide (it used to be 1335: every click 1.5x off).
    expect(widthOf(shot.dataUrl)).toBe(890)
    expect(Buffer.from(shot.png).toString()).toBe('png 1335')
    await rt.runPromise(b.click({ x: 410, y: 210 }))
    expect(pressedAt(p.commands)).toEqual({ x: 410, y: 210 })
  })

  test('a panel wider than the image: the click is scaled back up to page pixels', async () => {
    const p = page({ width: 1600, height: 900 }, 1)
    const { rt, b } = await browserOn(p.wc)
    // Before any screenshot, x and y are page pixels.
    await rt.runPromise(b.click({ x: 100, y: 50 }))
    expect(pressedAt(p.commands)).toEqual({ x: 100, y: 50 })
    p.commands.length = 0
    expect(widthOf((await rt.runPromise(b.screenshot())).dataUrl)).toBe(1280)
    await rt.runPromise(b.click({ x: 640, y: 360 }))
    expect(pressedAt(p.commands)).toEqual({ x: 800, y: 450 })
  })

  test("a region shot and the user's PNG change nothing: at 100% nothing is resized or scaled", async () => {
    const p = page({ width: 884, height: 535 }, 1)
    const { rt, b } = await browserOn(p.wc)
    expect(widthOf((await rt.runPromise(b.screenshot())).dataUrl)).toBe(884)
    expect(widthOf((await rt.runPromise(b.screenshot({ x: 0, y: 0, width: 300, height: 200 }))).dataUrl)).toBe(300)
    expect(p.resized).toEqual([])
    await rt.runPromise(b.click({ x: 300, y: 200 }))
    expect(pressedAt(p.commands)).toEqual({ x: 300, y: 200 })
  })

  test('an unknown key fails and sends nothing; a known one is pressed', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const e = await rt.runPromise(Effect.flip(b.press('banana')))
    expect(e.message).toContain('Unknown key "banana"')
    expect(p.commands).toEqual([])
    await rt.runPromise(b.press('enter'))
    expect(p.commands.map((c) => [c.method, c.params.type, c.params.key, c.params.windowsVirtualKeyCode])).toEqual([
      ['Input.dispatchKeyEvent', 'keyDown', 'Enter', 13],
      ['Input.dispatchKeyEvent', 'keyUp', 'Enter', 13]
    ])
  })

  test('a click waits for the cursor to glide only when someone can see it', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const click = async () => {
      const t0 = performance.now()
      await rt.runPromise(b.click({ x: 10, y: 10 }))
      return performance.now() - t0
    }
    // Until the panel says otherwise it is on show. (A click also waits for the page to settle,
    // seen or not, so the glide is the difference between the two.)
    const seen = await click()
    await rt.runPromise(b.shown(false))
    const unseen = await click()
    expect(seen - unseen).toBeGreaterThan(CURSOR_GLIDE_MS / 2)
    // Off show but recorded: the video shows the glide.
    await rt.runPromise(b.screencast(true))
    expect((await click()) - unseen).toBeGreaterThan(CURSOR_GLIDE_MS / 2)
    await rt.runPromise(b.screencast(false))
    expect((await click()) - unseen).toBeLessThan(CURSOR_GLIDE_MS / 2)
    await rt.runPromise(b.shown(true))
    expect((await click()) - unseen).toBeGreaterThan(CURSOR_GLIDE_MS / 2)
  })

  test('screencast frames are thinned by time, every one is acknowledged, and the last one always arrives', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { events } = await browserOn(p.wc)
    const frames = () => events.filter((e) => e.type === 'frame').map((e) => (e as { data: string }).data)
    for (const f of ['1', '2', '3', '4', '5']) p.frame(f)
    expect(frames()).toEqual(['1'])
    expect(p.commands.filter((c) => c.method === 'Page.screencastFrameAck')).toHaveLength(5)
    await sleep(FRAME_MS + 40)
    expect(frames()).toEqual(['1', '5'])
    // A frame on its own, after a pause, goes straight through.
    p.frame('6')
    expect(frames()).toEqual(['1', '5', '6'])
  })
})
