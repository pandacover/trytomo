import { afterAll, describe, expect, test } from 'bun:test'
import { createContext, runInContext } from 'node:vm'
import { Effect, ManagedRuntime } from 'effect'
import type { BrowserEvent } from '../src/shared/types'
import { pageChanges } from '../src/main/services/pageSignals'
import { Browser, FRAME_MS, parseKeys } from '../src/main/services/Browser'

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
    const privacy = { main: () => false, children: [] as Array<{ executeJavaScript: () => Promise<boolean> }>, captures: 0 }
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
    // Run the actual injected scripts in an isolated context. The stub is one
    // editable control, with independent hit testing and focus.
    const field = {
      tagName: 'INPUT', type: 'text', value: '', isConnected: true, ownerDocument: {},
      formAction: '', getAttribute: () => null, hasAttribute: () => false, closest: () => null, matches: () => true,
      getBoundingClientRect: () => ({ left: 0, top: 0, bottom: css.height, right: css.width, ...css }),
      contains: (el: unknown) => el === field, checkVisibility: () => true,
      select: () => {}, scrollIntoView: () => {}
    }
    const document = {
      activeElement: field as object, hit: field as object,
      body: { querySelectorAll: () => [field], innerText: '' },
      documentElement: { scrollHeight: css.height },
      querySelector: (_selector: string): object | null => null,
      querySelectorAll: (selector: string): object[] => selector.startsWith('[')
        ? [document.querySelector(selector)].filter((el): el is object => !!el) : [field],
      getElementsByTagName: () => [field], elementFromPoint: () => document.hit
    }
    field.ownerDocument = document
    const observers = new Set<{ notify: (records: object[]) => void; pending: object[] }>()
    const mutate = (target: object, immediate = true, removedNodes: object[] = []) => {
      for (const { notify, pending } of observers) {
        pending.push({ target, removedNodes })
        if (immediate) notify(pending.splice(0))
      }
    }
    const world = createContext({
      crypto, URLSearchParams, document, location: { href: 'https://example.com/' },
      innerWidth: css.width, innerHeight: css.height, scrollX: 0, scrollY: 0, devicePixelRatio: scale, visualViewport: null,
      getComputedStyle: () => ({ opacity: '1' }),
      addEventListener() {}, removeEventListener() {},
      MutationObserver: class {
        readonly pending: object[] = []
        constructor(readonly notify: (records: object[]) => void) {}
        observe() { observers.add(this) }
        disconnect() { observers.delete(this); this.pending.length = 0 }
        takeRecords() { return this.pending.splice(0) }
      }
    })
    let navigate = () => {}
    const wc = {
      getType: () => 'webview',
      isDestroyed: () => false,
      isLoading: () => false,
      isWaitingForResponse: () => false,
      once: () => {},
      on: (_: string, callback: (event: { isMainFrame: boolean }) => void) => { navigate = () => callback({ isMainFrame: true }) },
      executeJavaScriptInIsolatedWorld: async (id: number, [{ code }]: [{ code: string }]) => id === 1002 ? privacy.main() : runInContext(code, world),
      mainFrame: {
        get framesInSubtree(): unknown[] { return [this, ...privacy.children] },
        executeJavaScript: async (js: string) => (js === 'innerWidth' ? css.width : js.startsWith('[innerWidth') ? [css.width, css.height] : { url: 'https://example.com/', title: 'Example', elements: '', text: '', scroll: { y: 0, height: css.height, viewport: css.height } })
      },
      capturePage: async (r?: { width: number; height: number }) => {
        privacy.captures++
        return r ? image(Math.round(r.width * scale), Math.round(r.height * scale)) : image(Math.round(css.width * scale), Math.round(css.height * scale))
      },
      debugger: {
        on: (_: string, f: typeof onMessage) => void (onMessage = f),
        isAttached: () => true,
        attach: () => {},
        sendCommand: async (method: string, params: Record<string, unknown> = {}) => void commands.push({ method, params })
      }
    } as unknown as import('electron').WebContents
    return { wc, commands, resized, privacy, document, world, field, mutate, navigate: () => navigate(), frame: (data: string) => onMessage(null, 'Page.screencastFrame', { data, sessionId: 1 }) }
  }

  const browserOn = async (wc: import('electron').WebContents) => {
    const events: BrowserEvent[] = []
    const rt = ManagedRuntime.make(Browser.layer((e) => void events.push(e), () => wc))
    runtimes.push(rt)
    const b = await rt.runPromise(Effect.gen(function* () { return yield* Browser }))
    await rt.runPromise(b.attach(1))
    return { rt, b, events }
  }
  const monitored = async (wc: import('electron').WebContents) => {
    const old = process.env.TOMO_CONTINUOUS_OBSERVATION
    process.env.TOMO_CONTINUOUS_OBSERVATION = '1'
    try { return await browserOn(wc) }
    finally {
      if (old === undefined) delete process.env.TOMO_CONTINUOUS_OBSERVATION
      else process.env.TOMO_CONTINUOUS_OBSERVATION = old
    }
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
    await rt.runPromise(b.click({ observation: shot.observation, x: 410, y: 210 }))
    expect(pressedAt(p.commands)).toEqual({ x: 410, y: 210 })
  })

  test('a panel wider than the image: the click is scaled back up to page pixels', async () => {
    const p = page({ width: 1600, height: 900 }, 1)
    const { rt, b } = await browserOn(p.wc)
    // Naked coordinates have no verified page or viewport.
    expect((await rt.runPromise(Effect.flip(b.click({ x: 100, y: 50 })))).stale).toBe(true)
    expect(p.commands).toEqual([])
    const shot = await rt.runPromise(b.screenshot())
    expect(widthOf(shot.dataUrl)).toBe(1280)
    await rt.runPromise(b.click({ observation: shot.observation, x: 640, y: 360 }))
    expect(pressedAt(p.commands)).toEqual({ x: 800, y: 450 })
  })

  test("a region shot and the user's PNG change nothing: at 100% nothing is resized or scaled", async () => {
    const p = page({ width: 884, height: 535 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const shot = await rt.runPromise(b.screenshot())
    expect(widthOf(shot.dataUrl)).toBe(884)
    expect(widthOf((await rt.runPromise(b.screenshot({ x: 0, y: 0, width: 300, height: 200 }))).dataUrl)).toBe(300)
    expect(p.resized).toEqual([])
    await rt.runPromise(b.click({ observation: shot.observation, x: 300, y: 200 }))
    expect(pressedAt(p.commands)).toEqual({ x: 300, y: 200 })
  })

  test('protected fields block screenshots, region captures and script extraction, including in child frames', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    p.privacy.main = () => true
    expect((await rt.runPromise(Effect.flip(b.screenshot()))).message).toContain('protected field')
    expect((await rt.runPromise(Effect.flip(b.evaluate('return document.activeElement.value')))).message).toContain('protected field')
    p.privacy.main = () => false
    p.privacy.children.push({ executeJavaScript: async () => true })
    expect((await rt.runPromise(Effect.flip(b.screenshot({ x: 0, y: 0, width: 30, height: 10 })))).message).toContain('protected field')
    expect(p.privacy.captures).toBe(0)
    p.privacy.children.length = 0
    p.privacy.main = () => p.privacy.captures > 0
    expect((await rt.runPromise(Effect.flip(b.screenshot()))).message).toContain('protected field')
    expect(p.privacy.captures).toBe(1)
    p.privacy.main = () => { throw new Error('private page error') }
    expect((await rt.runPromise(Effect.flip(b.screenshot()))).message).toContain('Could not check')
    expect(p.privacy.captures).toBe(1)
  })

  test('an unknown key fails and sends nothing; a known one is pressed', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const e = await rt.runPromise(Effect.flip(b.press('banana')))
    expect(e.message).toContain('Unknown key "banana"')
    expect(p.commands).toEqual([])
    const snap = await rt.runPromise(b.snapshot)
    await rt.runPromise(b.press('enter', snap.observation))
    expect(p.commands.map((c) => [c.method, c.params.type, c.params.key, c.params.windowsVirtualKeyCode])).toEqual([
      ['Input.dispatchKeyEvent', 'keyDown', 'Enter', 13],
      ['Input.dispatchKeyEvent', 'keyUp', 'Enter', 13]
    ])
  })

  test('a quiet startup read needs the current guest and session, then provides a usable first action ref', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b, events } = await browserOn(p.wc)
    const by = { sessionId: 'job', messageId: 'reply' }
    const read = () => b.initialSnapshot!(by, new AbortController().signal)
    let focused = false
    p.wc.focus = () => { focused = true }
    expect(await read()).toBeNull()
    await rt.runPromise(b.setPanelSession!(2, by.sessionId))
    expect(await read()).toBeNull()
    await rt.runPromise(b.setPanelSession!(1, 'another'))
    expect(await read()).toBeNull()
    await rt.runPromise(b.setPanelSession!(1, by.sessionId))
    const initial = (await read())!
    expect(await b.initialSnapshot!({ ...by, messageId: 'other' }, new AbortController().signal)).toBeNull()
    expect(await initial.valid()).toBe(true)
    expect(focused).toBe(false)
    expect(events).toEqual([])
    expect(p.commands).toEqual([])
    const ref = initial.snapshot.elements.match(/^\[(.*?)\]/)![1]!
    await rt.runPromise(b.status('Clicking', by))
    await rt.runPromise(b.click({ ref }))
    expect(pressedAt(p.commands)).toEqual({ x: 400, y: 300 })
    await rt.runPromise(b.release(by))
  })

  for (const stage of ['before input', 'target resolution', 'hover'])
    test('promoted startup references expire when the panel changes sessions during ' + stage, async () => {
      const p = page({ width: 800, height: 600 }, 1)
      const { rt, b } = await browserOn(p.wc)
      const by = { sessionId: 'job', messageId: 'reply' }
      await rt.runPromise(b.setPanelSession!(1, by.sessionId))
      const initial = (await b.initialSnapshot!(by, new AbortController().signal))!
      expect(await initial.valid()).toBe(true)
      const ref = initial.snapshot.elements.match(/^\[(.*?)\]/)![1]!
      await rt.runPromise(b.status('Clicking', by))
      const switchPanel = async () => {
        await rt.runPromise(b.setPanelSession!(1, 'another'))
        // Switching back must not revive old references.
        await rt.runPromise(b.setPanelSession!(1, by.sessionId))
      }
      if (stage === 'before input') await switchPanel()
      const send = p.wc.debugger.sendCommand.bind(p.wc.debugger)
      p.wc.debugger.sendCommand = async (method, params) => {
        const result = await send(method, params)
        if (stage === 'hover' && p.commands.at(-1)?.params.type === 'mouseMoved') await switchPanel()
        return result
      }
      if (stage === 'target resolution') {
        const execute = p.wc.executeJavaScriptInIsolatedWorld.bind(p.wc)
        p.wc.executeJavaScriptInIsolatedWorld = async (id, scripts) => {
          const result = await execute(id, scripts)
          if (scripts[0]?.code.includes('const check = "click"')) {
            p.wc.executeJavaScriptInIsolatedWorld = execute
            await switchPanel()
          }
          return result
        }
      }
      const error = await rt.runPromise(Effect.flip(b.click({ ref })))
      expect(error.stale).toBe(true)
      expect(p.commands.map(c => c.params.type)).toEqual(stage === 'hover' ? ['mouseMoved'] : [])
      const fresh = await rt.runPromise(b.snapshot)
      await rt.runPromise(b.click({ ref: fresh.elements.match(/^\[(.*?)\]/)![1]! }))
      expect(pressedAt(p.commands)).toEqual({ x: 400, y: 300 })
      await rt.runPromise(b.release(by))
    })

  test('a delegated view is bound to one reply, guest and assignment without taking focus', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { b, rt, events } = await browserOn(p.wc)
    const by = { sessionId: 'worker', messageId: 'first' }
    const read = (generation: symbol, who = by) => b.initialSnapshot!(who, new AbortController().signal, { generation, recipient: by })
    await rt.runPromise(b.setPanelSession!(1, 'primary'))
    expect(b.panelGeneration!('other')).toBeUndefined()
    const first = b.panelGeneration!('primary')!
    p.navigate()
    expect(await read(first)).toBeNull()
    const current = b.panelGeneration!('primary')!
    expect(await read(current, { ...by, messageId: 'different' })).toBeNull()
    expect(await read(current, { ...by, sessionId: 'other' })).toBeNull()
    const initial = (await read(current))!
    expect(await initial.valid()).toBe(true)
    expect(events).toEqual([])
    expect(p.commands).toEqual([])
    await rt.runPromise(b.status('Clicking', by))
    await rt.runPromise(b.setPanelSession!(1, by.sessionId))
    const ref = initial.snapshot.elements.match(/^\[(.*?)\]/)![1]!
    const error = await rt.runPromise(Effect.flip(b.click({ ref }, { canObserve: () => false })))
    expect(error.message).toContain('Read access')
    expect(p.commands).toEqual([])
    await rt.runPromise(b.click({ ref }, { canObserve: () => true }))
    expect(pressedAt(p.commands)).toEqual({ x: 400, y: 300 })
    await rt.runPromise(b.release(by))
    expect(await read(current)).toBeNull()
  })

  test('isolated browser signals detect load, dialog, focus and target transitions without mutating refs or exposing values', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { b, rt } = await monitored(p.wc)
    let busy = true
    let dialog = false
    p.document.querySelector = selector => {
      if (selector.startsWith('[aria-busy') && busy || selector.startsWith('[role=alertdialog') && dialog) return p.field
      return null
    }
    p.field.type = 'password'
    p.field.value = 'private-canary'
    const by = { sessionId: 'worker', messageId: 'first' }
    await rt.runPromise(b.status('Reading', by))
    const snap = await rt.runPromise(b.snapshot)
    const ref = snap.elements.match(/^\[(.*?)\]/)![1]!
    const poll = async () => (await b.pageSignals!(by, snap.observation!))!
    expect(await b.pageSignals!({ ...by }, snap.observation!)).toBeNull()
    expect(await b.pageSignals!(by, 'other')).toBeNull()
    const first = await poll()
    expect(first.busy).toBe(true)
    expect(JSON.stringify(first)).not.toContain(p.field.value)
    for (const noise of ['clock', 'caret', 'mouse']) {
      p.mutate({ parentNode: p.document.body, textContent: noise })
      expect(pageChanges(first, await poll())).toEqual([])
    }
    busy = false
    const done = await poll()
    expect(pageChanges(first, done)).toEqual(['loaded'])
    dialog = true
    p.document.activeElement = {}
    const opened = await poll()
    expect(pageChanges(done, opened)).toEqual(['dialog', 'focus'])
    expect(pageChanges(opened, await poll())).toEqual([])
    dialog = false
    p.document.activeElement = p.field
    const rect = p.field.getBoundingClientRect
    p.field.getBoundingClientRect = () => ({ ...rect(), top: 25 })
    const changed = await poll()
    expect(pageChanges(opened, changed)).toEqual(['target'])
    expect(changed.targets).toEqual([ref])
    p.field.getBoundingClientRect = rect
    expect(p.commands).toEqual([])
    await rt.runPromise(b.click({ ref }))
    expect(pressedAt(p.commands)).toEqual({ x: 400, y: 300 })
    expect(await poll()).toBeNull()
    await rt.runPromise(b.release(by))
  })

  test('a clock update during startup supplies fresh text and the same usable refs', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { b, rt } = await monitored(p.wc)
    const by = { sessionId: 'worker', messageId: 'reply' }
    await rt.runPromise(b.setPanelSession!(1, by.sessionId))
    p.document.body.innerText = '12:00'
    const first = (await b.initialSnapshot!(by, new AbortController().signal))!
    p.document.body.innerText = '12:01'
    p.mutate({ parentNode: p.document.body })
    expect(await first.valid()).toBe(true)
    expect(first.snapshot.text).toBe('12:01')
    await rt.runPromise(b.release(by))
    expect(runInContext("globalThis[Symbol.for('tomo.observation')]", p.world)).toBeUndefined()
  })

  for (const change of ['import', 'modal', 'move', 'background load']) test('recheck the specific field after ' + change, async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { b, rt } = await monitored(p.wc)
    let busy = true
    let modal = false
    const notice = { matches: () => true, closest: () => null, checkVisibility: () => true, contains: () => false }
    p.document.querySelector = selector => {
      if (selector.startsWith('[role=alertdialog') && modal) return notice
      if (selector.startsWith('[aria-busy') && busy) return p.field
      return null
    }
    const snap = await rt.runPromise(b.snapshot)
    const ref = snap.elements.match(/^\[(.*?)\]/)![1]!
    if (change === 'modal') modal = true
    if (change === 'import') p.field.value = 'Spring'
    if (change === 'move') {
      const old = p.field.getBoundingClientRect
      p.field.getBoundingClientRect = () => ({ ...old(), top: 15 })
    }
    busy = false
    const input = b.type(ref, 'Spring', false)
    if (change === 'background load') {
      await rt.runPromise(input)
      expect(p.commands.filter(c => c.method === 'Input.insertText')).toHaveLength(1)
    } else {
      expect(await rt.runPromise(Effect.flip(input))).toMatchObject({ stale: true, refresh: true })
      expect(p.commands).toEqual([])
    }
  })

  test('a known screenshot control survives unrelated movement, never an overlay moving off the point', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { b, rt } = await monitored(p.wc)
    let left = 10
    const clock = { ...p.field, matches: () => false, getBoundingClientRect: () => ({
      left, top: 0, width: 40, height: 20, right: left + 40, bottom: 20
    }) }
    p.document.getElementsByTagName = () => [p.field, clock]
    for (const x of [20, 300]) {
      left = 10
      const shot = await rt.runPromise(b.screenshot())
      left = 100
      p.mutate(clock)
      const click = b.click({ x, y: 10, observation: shot.observation })
      if (x === 20) {
        expect((await rt.runPromise(Effect.flip(click))).stale).toBe(true)
        expect(p.commands).toEqual([])
      } else {
        await rt.runPromise(click)
        expect(pressedAt(p.commands)).toEqual({ x: 300, y: 10 })
      }
    }
  })

  test('startup observation redacts sensitive values and their echoes without capturing pixels', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const by = { sessionId: 'job', messageId: 'reply' }
    p.field.type = 'password'
    p.field.value = 'private-canary'
    p.document.body.innerText = 'Echo ' + p.field.value
    await rt.runPromise(b.setPanelSession!(1, by.sessionId))
    const initial = (await b.initialSnapshot!(by, new AbortController().signal))!
    expect(await initial.valid()).toBe(true)
    expect(initial.snapshot.elements).toContain('protected filled')
    expect(JSON.stringify(initial.snapshot)).not.toContain(p.field.value)
    expect(p.privacy.captures).toBe(0)
    await rt.runPromise(b.release(by))
  })

  for (const change of ['abort', 'session', 'tab', 'navigation', 'dialog', 'focus', 'field', 'discard', 'release'])
    test('startup reads fail silently and release ownership on ' + change, async () => {
      const p = page({ width: 800, height: 600 }, 1)
      const { rt, b, events } = await browserOn(p.wc)
      const by = { sessionId: 'job', messageId: 'reply' }
      const stop = new AbortController()
      await rt.runPromise(b.setPanelSession!(1, by.sessionId))
      const initial = (await b.initialSnapshot!(by, stop.signal))!
      if (change === 'abort') stop.abort()
      if (change === 'session') await rt.runPromise(b.setPanelSession!(1, 'other'))
      if (change === 'tab') await rt.runPromise(b.attach(2))
      if (change === 'navigation') p.navigate()
      if (change === 'dialog') p.mutate({ tagName: 'DIALOG', open: true, parentNode: p.document.body }, false)
      if (change === 'focus') p.document.activeElement = {}
      if (change === 'field') p.field.value = 'edited'
      if (change === 'discard') initial.discard()
      if (change === 'release') await rt.runPromise(b.release(by))
      expect(await initial.valid()).toBe(false)
      expect(events).toEqual([])
      expect(p.commands).toEqual([])
      const next = { ...by, messageId: 'next' }
      await rt.runPromise(b.status('Reading', next))
      await rt.runPromise(b.release(next))
    })

  test('refs cannot migrate across revisions, tab changes, navigation or replies', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    for (const change of [
      () => rt.runPromise(b.snapshot),
      () => rt.runPromise(b.attach(2)),
      () => p.navigate(),
      () => rt.runPromise(b.status('Another job', { sessionId: 'other', messageId: 'm2' }))
    ]) {
      const snap = await rt.runPromise(b.snapshot)
      const ref = snap.elements.match(/^\[(.*?)\]/)![1]!
      await change()
      expect((await rt.runPromise(Effect.flip(b.click({ ref })))).stale).toBe(true)
      expect((await rt.runPromise(Effect.flip(b.type(ref, 'value', false)))).stale).toBe(true)
      expect(p.commands).toEqual([])
    }
  })

  test('coordinates become invalid on viewport change or after a fresh screenshot', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const first = await rt.runPromise(b.screenshot())
    const second = await rt.runPromise(b.screenshot())
    const click = (observation?: string) => rt.runPromise(Effect.flip(b.click({ x: 100, y: 50, observation })))
    expect((await click(first.observation)).stale).toBe(true)
    p.world.innerWidth = 900
    expect((await click(second.observation)).stale).toBe(true)
    expect(p.commands).toEqual([])
  })

  test('a verified screenshot can supply several coordinate clicks across DOM snapshots', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const shot = await rt.runPromise(b.screenshot())
    const first = await rt.runPromise(b.click({ x: 100, y: 50 }))
    expect(first.observation).not.toBe(shot.observation)
    await rt.runPromise(b.click({ x: 120, y: 70 }, { observation: first.observation }))
    const points = p.commands.filter(c => c.params.type === 'mousePressed').map(({ params: { x, y } }) => ({ x, y }))
    expect(points).toEqual([{ x: 100, y: 50 }, { x: 120, y: 70 }])
    expect(p.privacy.captures).toBe(1)
  })

  for (const change of ['layout', 'viewport', 'navigation', 'panel session', 'guest', 'reply', 'privacy'] as const)
    test('retained screenshot coordinates expire after ' + change, async () => {
      const p = page({ width: 800, height: 600 }, 1)
      const { rt, b } = await browserOn(p.wc)
      const by = { sessionId: 'job', messageId: 'reply' }
      await rt.runPromise(b.status('Screenshot', by))
      const shot = await rt.runPromise(b.screenshot())
      await rt.runPromise(b.snapshot)
      if (change === 'layout') {
        const bounds = p.field.getBoundingClientRect()
        p.field.getBoundingClientRect = () => ({ ...bounds, left: 25, right: bounds.right + 25 })
      }
      if (change === 'viewport') p.world.innerWidth = 900
      if (change === 'navigation') p.navigate()
      if (change === 'panel session') await rt.runPromise(b.setPanelSession!(1, 'other'))
      if (change === 'guest') await rt.runPromise(b.attach(2))
      if (change === 'reply') {
        await rt.runPromise(b.release(by))
        await rt.runPromise(b.status('Screenshot', { sessionId: 'other', messageId: 'new reply' }))
      }
      if (change === 'privacy') p.privacy.main = () => true
      const click = b.click({ x: 100, y: 50, observation: shot.observation })
      const error = await rt.runPromise(Effect.flip(click))
      if (change === 'privacy') {
        expect(error.message).toContain('protected field')
        p.privacy.main = () => false
        expect((await rt.runPromise(Effect.flip(click))).stale).toBe(true)
      } else {
        expect(error.stale).toBe(true)
      }
      expect(p.commands).toEqual([])
    })

  test('sibling clock updates allow a live ref but invalidate screenshot coordinates', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const clock = { parentNode: p.document.body, textContent: '12:00' }
    const shot = await rt.runPromise(b.screenshot())
    clock.textContent = '12:01'
    p.mutate(clock, false)
    expect((await rt.runPromise(Effect.flip(b.click({ x: 20, y: 30, observation: shot.observation })))).stale).toBe(true)
    expect(p.commands).toEqual([])

    const snap = await rt.runPromise(b.snapshot)
    const ref = snap.elements.match(/^\[(.*?)\]/)![1]!
    clock.textContent = '12:02'
    p.mutate(clock)
    const send = p.wc.debugger.sendCommand.bind(p.wc.debugger)
    p.wc.debugger.sendCommand = async (method, params) => {
      if (params?.type === 'mouseMoved') {
        clock.textContent = '12:03'
        p.mutate(clock, false)
      }
      return send(method, params)
    }
    await rt.runPromise(b.click({ ref }))
    expect(pressedAt(p.commands)).toEqual({ x: 400, y: 300 })
  })

  for (const change of ['covered', 'replaced', 'reinserted', 'destination', 'label']) test('a clock tick cannot hide a target changed by hover: ' + change, async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const form = { action: 'https://example.com/save' }
    const label = { innerText: 'Recipient' }
    Object.assign(p.field, { form, parentNode: form, labels: [label] })
    const snap = await rt.runPromise(b.snapshot)
    const ref = snap.elements.match(/^\[(.*?)\]/)![1]!
    p.mutate({ parentNode: p.document.body })
    const send = p.wc.debugger.sendCommand.bind(p.wc.debugger)
    p.wc.debugger.sendCommand = async (method, params) => {
      if (params?.type === 'mouseMoved') {
        if (change === 'covered') p.document.hit = { tagName: 'DIALOG' }
        if (change === 'replaced') {
          p.document.hit = { ...p.field }
          p.field.isConnected = false
        }
        if (change === 'reinserted') p.mutate(p.document.body, false, [form])
        if (change === 'destination') form.action = 'https://example.com/publish'
        if (change === 'label') label.innerText = 'Subject'
      }
      return send(method, params)
    }
    expect((await rt.runPromise(Effect.flip(b.click({ ref })))).stale).toBe(true)
    expect(p.commands.map(c => c.params.type)).toEqual(['mouseMoved'])
  })

  test('changes to other fields or account labels leave an unchanged target operable', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const form = { action: 'https://example.com/save' }
    Object.assign(p.field, { form, parentNode: form })
    const snap = await rt.runPromise(b.snapshot)
    const ref = snap.elements.match(/^\[(.*?)\]/)![1]!
    p.mutate({ parentNode: form })
    p.mutate({ parentNode: p.document.body })
    await rt.runPromise(b.click({ ref }))
    expect(pressedAt(p.commands)).toEqual({ x: 400, y: 300 })
  })

  test('keyboard input without an observation ID follows the observed focus', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    // A keyboard target can receive Enter while covered by another element.
    p.document.hit = {}
    await rt.runPromise(b.snapshot)
    await rt.runPromise(b.press('Enter'))
    expect(p.commands.map(c => c.params.type)).toEqual(['keyDown', 'keyUp'])
    p.document.activeElement = {}
    expect((await rt.runPromise(Effect.flip(b.press('Ctrl+Enter')))).stale).toBe(true)
    expect(p.commands.map(c => c.params.type)).toEqual(['keyDown', 'keyUp'])
  })

  test('a first keyboard action can observe focus internally, while navigation invalidates already observed focus', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    await rt.runPromise(b.press('Tab', undefined, { canObserve: () => false }))
    expect(p.commands.map(c => c.params.type)).toEqual(['rawKeyDown', 'keyUp'])
    await rt.runPromise(b.snapshot)
    p.navigate()
    expect((await rt.runPromise(Effect.flip(b.press('Enter')))).stale).toBe(true)
    expect(p.commands.map(c => c.params.type)).toEqual(['rawKeyDown', 'keyUp'])
  })

  test('a correction during hover stops input before the mouse press', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const snap = await rt.runPromise(b.snapshot)
    const ref = snap.elements.match(/^\[(.*?)\]/)![1]!
    let blocked = false
    const send = p.wc.debugger.sendCommand.bind(p.wc.debugger)
    p.wc.debugger.sendCommand = async (method, params) => {
      if (params?.type === 'mouseMoved') blocked = true
      return send(method, params)
    }
    const error = await rt.runPromise(Effect.flip(b.click({ ref }, { beforeInput: () => blocked ? 'New instruction' : null })))
    expect(error.message).toContain('New instruction')
    expect(p.commands.map(c => c.params.type)).toEqual(['mouseMoved'])
  })

  for (const down of ['mousePressed', 'keyDown'])
    test('Stop releases browser input after ' + down, async () => {
      const p = page({ width: 800, height: 600 }, 1)
      const { rt, b } = await browserOn(p.wc)
      const snap = await rt.runPromise(b.snapshot)
      const ref = snap.elements.match(/^\[(.*?)\]/)![1]!
      const controller = new AbortController()
      const send = p.wc.debugger.sendCommand.bind(p.wc.debugger)
      p.wc.debugger.sendCommand = async (method, params) => {
        const result = await send(method, params)
        if (params?.type === down) controller.abort()
        return result
      }
      const guards = { beforeInput: () => controller.signal.aborted ? 'Stopped' : null }
      const input = down === 'mousePressed' ? b.click({ ref }, guards) : b.press('Enter', undefined, guards)
      await expect(rt.runPromise(input, { signal: controller.signal })).rejects.toThrow()
      if (down === 'mousePressed') {
        expect(p.commands.map(c => c.params.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased'])
        expect(p.commands.at(-1)?.params).toMatchObject({ x: -1, y: -1 })
      } else {
        expect(p.commands.map(c => c.params.type)).toEqual(['keyDown', 'keyUp'])
      }
    })

  test('visible and recorded clicks give cursor feedback without holding input for a glide', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b, events } = await browserOn(p.wc)
    for (const mode of ['visible', 'hidden', 'recorded']) {
      if (mode === 'hidden') await rt.runPromise(b.shown(false))
      if (mode === 'recorded') await rt.runPromise(b.screencast(true))
      const signal = new AbortController()
      events.length = p.commands.length = 0
      const { observation } = await rt.runPromise(b.screenshot())
      const click = rt.runPromiseExit(b.click({ x: 10, y: 12, observation }), { signal: signal.signal })
      await sleep(100)
      signal.abort()
      expect((await click)._tag).toBe('Failure')
      expect(pressedAt(p.commands)).toEqual({ x: 10, y: 12 })
      expect(events).toEqual(mode === 'hidden' ? [] : [
        { type: 'cursor', x: 10, y: 12, click: false },
        { type: 'cursor', x: 10, y: 12, click: true }
      ])
    }
  })

  test('Stop during navigation detaches the DOM listener before a slow load answers', async () => {
    const p = page({ width: 800, height: 600 }, 1)
    const { rt, b } = await browserOn(p.wc)
    const abort = new AbortController()
    const listeners = new Set<() => void>()
    const listenersAtStop: number[] = []
    Object.assign(p.wc, {
      once: (_: string, f: () => void) => listeners.add(f),
      stop: () => listenersAtStop.push(listeners.size),
      off: (_: string, f: () => void) => listeners.delete(f),
      loadURL: () => {
        setTimeout(() => abort.abort(), 1)
        return new Promise(() => {})
      }
    })
    const result = await rt.runPromiseExit(b.navigate('https://example.com/'), { signal: abort.signal })
    expect(result._tag).toBe('Failure')
    expect(listenersAtStop).toEqual([0])
    expect(listeners.size).toBe(0)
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
