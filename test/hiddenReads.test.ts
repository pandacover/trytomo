import { describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { Effect, ManagedRuntime } from 'effect'
import type { WebContents, WebContentsView } from 'electron'
import type { BrowserEvent } from '../src/shared/types'
import { Browser, READ_JS, RESULTS_JS, SNAPSHOT_JS } from '../src/main/services/Browser'
import { OBSERVE_SHOT_JS, TARGET_WORLD } from '../src/main/services/browserTargets'
import { PRIVATE_CONTENT_JS } from '../src/main/services/browserPrivacy'
import { browserModule } from '../src/main/agent/browser'
import { connectTools } from './toolKit'

const fixture = async () => {
  const events: BrowserEvent[] = []
  const loads: string[] = []
  const closed: string[] = []
  const panelCalls: string[] = []
  const reading = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  let revision = 0
  const panel = {
    getType: () => 'webview', isDestroyed: () => false, on: () => {}, once: () => {},
    debugger: { on: () => {}, isAttached: () => true, sendCommand: async (_: string, p: { type: string }) => panelCalls.push(p.type) },
    isLoading: () => false, isWaitingForResponse: () => false,
    capturePage: async () => ({ getSize: () => ({ width: 800, height: 800 }) }),
    executeJavaScriptInIsolatedWorld: async (id: number, [{ code }]: [{ code: string }]) => {
      if (code === PRIVATE_CONTENT_JS) return false
      expect(id).toBe(TARGET_WORLD)
      if (code === SNAPSHOT_JS) {
        panelCalls.push('snapshot')
        const observation = 'draft' + ++revision
        return {
          observation, url: 'https://draft.test/', title: 'Draft', text: '',
          elements: `[e${observation}-1] button "Save"`, scroll: { y: 0, height: 800, viewport: 800 }
        }
      }
      if (code === OBSERVE_SHOT_JS) {
        panelCalls.push('screenshot')
        return { observation: 'shot' + ++revision, width: 800 }
      }
      return { x: 10, y: 20, url: 'https://draft.test/', label: 'Save', role: 'button', context: 'Draft' }
    },
    mainFrame: {
      get framesInSubtree(): unknown[] { return [this] },
      executeJavaScript: async (js: string) => {
        if (js === READ_JS) {
          panelCalls.push('read')
          reading.resolve()
          await unblock.promise
          return { url: 'https://draft.test/', title: 'Draft', text: 'still here' }
        }
        throw new Error('Unexpected panel script')
      }
    }
  } as unknown as WebContents
  const started = Promise.withResolvers<void>()
  const rt = ManagedRuntime.make(Browser.layer((e) => events.push(e), () => panel, {
    createReadView: ({ webPreferences }) => {
      expect(webPreferences).toMatchObject({ partition: 'persist:browser', sandbox: true, nodeIntegration: false, contextIsolation: true, disableDialogs: true })
      let url = ''
      const wc = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: () => {}, setAudioMuted: () => {}, isDestroyed: () => false, isLoading: () => false, isWaitingForResponse: () => false,
        loadURL: async (to: string) => {
          url = to
          loads.push(url)
          if (loads.length === 2) started.resolve()
          if (url.includes('stalled')) await new Promise(() => {})
          if (url.includes('failed')) throw new Error('fixture failed')
        },
        stop: () => {},
        close: () => closed.push(url),
        mainFrame: {
          executeJavaScript: async (js: string, userGesture: boolean) => {
            if (js.includes('document.readyState')) return { key: url, size: 300 }
            expect(userGesture).toBe(false)
            if (js === READ_JS) return { url, title: url, text: 'body of ' + url }
            if (js === RESULTS_JS) return [{ title: 'Result', url, snippet: 'fixture' }]
            throw new Error('Unexpected background script')
          }
        }
      })
      return { webContents: wc, setBounds: () => {} } as unknown as WebContentsView
    }
  }))
  const browser = await rt.runPromise(Browser.use(Effect.succeed))
  return { browser, events, panelCalls, loads, closed, started: started.promise, reading: reading.promise, unblock: unblock.resolve, [Symbol.asyncDispose]: () => rt.dispose() }
}

describe('isolated browser reads', () => {
  test('two slots across jobs, per-call and queued cancellation, navigation failure and reuse without a panel', async () => {
    await using f = await fixture()
    await using a = await connectTools(browserModule(f.browser), 'a')
    await using b = await connectTools(browserModule(f.browser), 'b')
    const stop = new AbortController()
    const queued = new AbortController()
    const cancelled = a.call('read', { url: 'https://stalled.test/' }, stop.signal).catch(() => 'cancelled')
    const survivor = a.call('read', { url: 'https://other.test/' })
    await f.started
    const skipped = b.call('read', { url: 'https://queued.test/' }, queued.signal).catch(() => 'cancelled')
    const search = b.call('search', { query: 'first result' })
    await Bun.sleep(10)
    expect(f.loads).toEqual(['https://stalled.test/', 'https://other.test/'])
    queued.abort()
    expect(await skipped).toBe('cancelled')
    stop.abort()
    expect(await cancelled).toBe('cancelled')
    expect((await survivor).text).toContain('body of https://other.test/')
    expect((await search).text).toContain('first%20result')
    expect(a.steps.map((s) => s.tool)).toEqual(['browser_read'])
    expect(b.steps.map((s) => s.tool)).toEqual(['browser_search'])
    expect((await b.call('read', { url: 'https://failed.test/' })).text).toContain('fixture failed')
    await a.module.end!()
    await b.module.end!()
    expect(f.loads).toHaveLength(4)
    expect(f.closed.sort()).toEqual(f.loads.sort())
    expect(f.events).toEqual([])
  })

  test('ending a background job closes only its own view and preserves the panel owner and ref labels', async () => {
    await using f = await fixture()
    await Effect.runPromise(f.browser.attach(1))
    await Effect.runPromise(f.browser.shown(false))
    await using owner = await connectTools(browserModule(f.browser), 'one')
    await using other = await connectTools(browserModule(f.browser), 'two')
    expect((await owner.call('snapshot', {})).text).toContain('[edraft1-1] button "Save"')
    expect((await other.call('snapshot', {})).isError).toBe(true)
    const stopped = other.call('read', { url: 'https://stalled.test/' }).catch(() => null)
    const successful = owner.call('read', { url: 'https://other.test/' })
    await f.started
    await other.module.end!()
    await stopped
    expect(f.closed).toEqual(['https://stalled.test/'])
    expect((await successful).text).toContain('body of https://other.test/')
    expect(f.events).toHaveLength(1)
    const clicked = await owner.call('click', { ref: 'edraft1-1' })
    expect(clicked.isError).toBe(false)
    expect(clicked.step?.label).toContain('Save')
    expect(f.panelCalls).toEqual(['snapshot', 'mouseMoved', 'mousePressed', 'mouseReleased', 'snapshot'])
    await owner.module.end!()
    expect(f.events.at(-1)).toMatchObject({ type: 'control', active: false })
  })

  test('a new reply cannot use the old refs, points or release handle, even when resuming the same message', async () => {
    await using f = await fixture()
    const run = Effect.runPromise
    const first = { sessionId: 's1', messageId: 'm1' }
    const next = { ...first }
    await run(f.browser.attach(1))
    await run(f.browser.status('Observing', first))
    const snap = await run(f.browser.snapshot)
    const ref = `e${snap.observation}-1`
    await run(f.browser.release(first))
    await run(f.browser.status('Resuming', next))
    await run(f.browser.release(first))
    expect(f.events.at(-1)).toMatchObject({ type: 'control', active: true, label: 'Resuming' })
    expect((await run(Effect.flip(f.browser.click({ ref })))).stale).toBe(true)
    expect((await run(Effect.flip(f.browser.type(ref, 'new', false)))).stale).toBe(true)
    expect((await run(Effect.flip(f.browser.press('Enter', snap.observation)))).stale).toBe(true)
    const shot = await run(f.browser.screenshot())
    await run(f.browser.release(next))
    await run(f.browser.status('Back to first', first))
    expect((await run(Effect.flip(f.browser.click({ x: 1, y: 2, observation: shot.observation })))).stale).toBe(true)
    expect(f.panelCalls).toEqual(['snapshot', 'screenshot'])
    await run(f.browser.release(first))
  })

  test('a panel read, physical input and its snapshot cannot interleave', async () => {
    await using f = await fixture()
    const run = Effect.runPromise
    await run(f.browser.attach(1))
    const { observation } = await run(f.browser.snapshot)
    const read = run(f.browser.read(null))
    await f.reading
    const press = run(f.browser.press('Tab', observation))
    const snapshot = run(f.browser.snapshot)
    await Bun.sleep(10)
    expect(f.panelCalls).toEqual(['snapshot', 'read'])
    f.unblock()
    expect((await read).text).toBe('still here')
    await Promise.all([press, snapshot])
    expect(f.panelCalls).toEqual(['snapshot', 'read', 'rawKeyDown', 'keyUp', 'snapshot', 'snapshot'])
    expect(f.loads).toEqual([])
  })
})
