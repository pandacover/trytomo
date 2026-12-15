// Synthetic Electron measurement. Run on a test display with a fresh profile:
// bun build test/browser/hidden-reads.ts --target=node --format=cjs --external=electron --outfile=out-test/hidden-reads.cjs
// node_modules/.bin/electron out-test/hidden-reads.cjs --user-data-dir="$(mktemp -d)"
import assert from 'node:assert/strict'
import { app, BrowserWindow, session, WebContentsView, webContents } from 'electron'
import { Effect, ManagedRuntime } from 'effect'
import { Browser } from '../../src/main/services/Browser'
import { BROWSER_PARTITION } from '../../src/main/services/HiddenReads'
import { sleep, within } from '../../src/main/bounded'
import type { BrowserEvent } from '../../src/shared/types'

if (!app.commandLine.hasSwitch('user-data-dir')) throw new Error('Use a temporary --user-data-dir')
const fixture = 'https://fixture.test/'
const run = async () => {
  const profile = session.fromPartition(BROWSER_PARTITION)
  const started = Promise.withResolvers<void>()
  profile.protocol.handle('https', async (request) => {
    const page = new URL(request.url).pathname.slice(1)
    if (page === 'cancel') started.resolve()
    await sleep(page === 'fast' ? 80 : page === 'slow' ? 400 : page === 'cancel' ? 1500 : 0)
    const body = page === 'draft' ? '<textarea autofocus>unsent draft</textarea>' :
      `<p>Content of ${page}</p><script>window.focus(); window.open('/popup')</script>`
    return new Response(`<!doctype html><title>${page}</title>${body}`, { headers: { 'content-type': 'text/html' } })
  })
  const window = new BrowserWindow({ webPreferences: { webviewTag: true } })
  const attached = new Promise<Electron.WebContents>((resolve) => window.webContents.once('did-attach-webview', (_, wc) => resolve(wc)))
  await window.loadURL('data:text/html,' + encodeURIComponent(`<webview style="height:300px" src="${fixture}draft" partition="${BROWSER_PARTITION}"></webview>`))
  const panel = await attached
  if (panel.isLoading() || !panel.getURL()) await new Promise<void>((resolve) => panel.once('did-finish-load', () => resolve()))
  window.focus()
  await window.webContents.executeJavaScript('document.querySelector("webview").focus()')
  panel.focus()
  await sleep(100)
  await panel.executeJavaScript('document.querySelector("textarea").focus()')
  const draft = () => panel.executeJavaScript('[document.hasFocus(), document.activeElement.value, location.href]')
  assert.deepEqual(await draft(), [true, 'unsent draft', fixture + 'draft'])
  let blurs = 0
  panel.on('blur', () => blurs++)
  await panel.executeJavaScript('window.blurs = 0; window.addEventListener("blur", () => window.blurs++)')
  const events: BrowserEvent[] = []
  const views = new Set<number>()
  const rt = ManagedRuntime.make(Browser.layer((e) => events.push(e), (id) => webContents.fromId(id), {
    createReadView: (options) => {
      const view = new WebContentsView(options)
      const id = view.webContents.id
      assert.equal(view.webContents.session, profile)
      views.add(id)
      view.webContents.once('destroyed', () => views.delete(id))
      return view
    }
  }))
  const browser = await rt.runPromise(Browser.use(Effect.succeed))
  await rt.runPromise(browser.attach(panel.id))
  const order: string[] = []
  const read = async (name: string, signal?: AbortSignal) => {
    const url = fixture + name
    const page = await rt.runPromise(browser.read(url), { signal })
    assert.deepEqual(page, { url, title: name, text: 'Content of ' + name })
    order.push(name)
  }
  const serialStart = performance.now()
  await read('slow')
  await read('fast')
  const serial = performance.now() - serialStart
  order.length = 0
  const parallelStart = performance.now()
  await Promise.all([read('slow'), read('fast')])
  const parallel = performance.now() - parallelStart
  assert.deepEqual(order, ['fast', 'slow'])
  const stop = new AbortController()
  const cancelled = assert.rejects(read('cancel', stop.signal))
  const survivor = read('slow')
  await started.promise
  stop.abort()
  await Promise.all([cancelled, survivor])
  assert.deepEqual(order, ['fast', 'slow', 'slow'])
  assert.deepEqual(events, [])
  assert.deepEqual(await draft(), [true, 'unsent draft', fixture + 'draft'])
  assert.equal(blurs, 0)
  assert.equal(await panel.executeJavaScript('window.blurs'), 0)
  assert.equal(BrowserWindow.getAllWindows().length, 1)
  // Electron posts the destroyed event after close.
  await within((async () => { while (views.size) await sleep(10) })(), 2000, 'Closing views')
  await rt.dispose()
  console.log(`Synthetic reads (400 ms + 80 ms): serial ${Math.round(serial)} ms, parallel ${Math.round(parallel)} ms. Cancellation, focus, draft and cleanup passed.`)
}

app.whenReady().then(() => within(run(), 20000, 'Fixture')).then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
})
