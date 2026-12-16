// Launch with scripts/bench-visibility.ts. Time the production service through a
// WebContents adapter. Keep event data and scripts inside this disposable fixture.
import { app, BrowserWindow, session, type WebContents } from 'electron'
import { ManagedRuntime } from 'effect'
import { mkdtempSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Browser } from '../../src/main/services/Browser'
import { summary } from '../../scripts/computer-report'

const runs = Number(process.argv.at(-1))
const inactive = process.argv.includes('--inactive')
const profile = mkdtempSync(join(dirname(process.argv[1]!), 'tomo-panel-'))
app.setPath('userData', profile)
app.disableHardwareAcceleration()
const page = `<!doctype html><title>Event draft</title><h1>New event</h1>
<form><label>Subject <input id="subject"></label><label>Notes <input id="notes"></label>
<label>City <input id="city"></label><button>Submit</button></form>
<script>
let first, frame, timer, move, down, wrong = 0, count = 0
document.addEventListener('input', e => {
  if (count === 0) {
    first = performance.now()
    requestAnimationFrame(() => frame = performance.now() - first)
    setTimeout(() => timer = performance.now() - first, 0)
  }
  const [id, value] = [['subject', 'Spring'], ['city', 'Paris']][count++] ?? []
  if (e.target.id !== id || e.target.value !== value) wrong++
})
document.addEventListener('mousemove', e => {
  if (count === 1 && e.target.id === 'city') move = performance.now() - first
})
document.addEventListener('mousedown', e => {
  if (count === 1) down = performance.now() - first
  if (e.target.id !== ['subject', 'city'][count]) wrong++
})
document.addEventListener('submit', e => { e.preventDefault(); wrong++ })
function score() {
  return { wrong, success: !wrong && count === 2 && subject.value === 'Spring' &&
    city.value === 'Paris' && !notes.value, frame, timer, move, down }
}
</script>`

type Span = { begin: number; end: number }
// Resolve and verify both use the isolated world. Match the verification
// script's literal check name and fail if the production script changes.
const instrument = (wc: WebContents, times: Record<string, Span[]>) => {
  const timed = async (key: string, op: () => Promise<unknown>) => {
    const begin = performance.now()
    try { return await op() }
    finally { (times[key] ??= []).push({ begin, end: performance.now() }) }
  }
  const inspector = new Proxy(wc.debugger, {
    get(obj, key) {
      if (key === 'sendCommand') return (method: string, params: { type?: string }) =>
        timed(params.type ?? method, () => obj.sendCommand(method, params))
      const value = Reflect.get(obj, key)
      return typeof value === 'function' ? value.bind(obj) : value
    }
  })
  return new Proxy(wc, {
    get(obj, key) {
      if (key === 'debugger') return inspector
      if (key === 'executeJavaScriptInIsolatedWorld') return (world: number, src: Electron.WebSource[]) =>
        timed(src[0]?.code.includes('const check = "verify"') ? 'verify' : 'other', () => obj.executeJavaScriptInIsolatedWorld(world, src))
      const value = Reflect.get(obj, key)
      return typeof value === 'function' ? value.bind(obj) : value
    }
  })
}

async function trial(visible: boolean) {
  const host = new BrowserWindow({ show: visible && !inactive, webPreferences: { webviewTag: true, backgroundThrottling: false } })
  if (visible && inactive) host.showInactive()
  const attached = new Promise<WebContents>(resolve => host.webContents.once('did-attach-webview', (_, guest) =>
    guest.once('did-finish-load', () => resolve(guest))))
  await host.loadURL('data:text/html,' + encodeURIComponent('<webview partition="visibility" style="width:640px;height:480px" src="about:blank"></webview>'))
  const wc = await attached
  wc.setBackgroundThrottling(false)
  const times: Record<string, Span[]> = {}
  const measured = instrument(wc, times)
  const rt = ManagedRuntime.make(Browser.layer(() => {}, () => measured))
  try {
    const b = await rt.runPromise(Browser)
    await rt.runPromise(b.attach(wc.id))
    await wc.loadURL('https://event.test/draft')
    wc.focus()
    await wc.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const snapshot = await rt.runPromise(b.snapshot)
    const refs = ['Subject', 'City'].map(label => {
      const line = snapshot.elements.split('\n').find(s => s.includes('"' + label + '"'))
      const ref = line && /^\[([^\]]+)\]/.exec(line)?.[1]
      if (!ref) throw Error('Missing control')
      return ref
    })
    // Give the compositor time to become idle before the first edit.
    await new Promise(resolve => setTimeout(resolve, 1200))
    const state: { visibility: string; documentFocus: boolean } =
      await wc.executeJavaScript('({ visibility:document.visibilityState, documentFocus:document.hasFocus() })')
    const focus = { hostFocus: host.isFocused(), webviewFocus: wc.isFocused(), ...state }
    const deadline = performance.now() + 12_000
    const dispatch: number[] = []
    let verified = true
    try {
      for (const [index, value] of ['Spring', 'Paris'].entries()) {
        const result = await rt.runPromise(b.type(refs[index]!, value, false, {
          onDispatch: () => { dispatch[index] ??= performance.now() }
        }, { refs, index, deadline }))
        verified &&= !!result.verified
      }
    } catch {
      const { wrong } = await wc.executeJavaScript('score()')
      return { visible, ...focus, success: false, wrong }
    }
    const { wrong, success, frame, timer, move, down } = await wc.executeJavaScript('score()')
    const insert = times['Input.insertText']![0]!, verify = times.verify![0]!, hover = times.mouseMoved![1]!
    const matched = state.visibility === (visible ? 'visible' : 'hidden')
    return { visible, ...focus, success: !!(matched && verified && success), wrong,
      gap: dispatch[1]! - dispatch[0]!, dispatch: insert.end - dispatch[0]!,
      readiness: verify.begin - insert.end, verification: verify.end - verify.begin,
      nextTarget: hover.begin - verify.end, hover: hover.end - hover.begin,
      recheck: dispatch[1]! - hover.end, frame, timer, move, down }
  } finally {
    await rt.dispose()
    host.destroy()
  }
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  session.fromPartition('visibility').protocol.handle('https', () => new Response(page, { headers: { 'content-type': 'text/html' } }))
  const rows = []
  for (let i = 0; i < runs; i++) {
    for (const visible of [i % 2 !== 0, i % 2 === 0]) {
      const outcome = await trial(visible).catch(() => ({ visible, success: false, wrong: null }))
      rows.push(outcome)
      console.log(JSON.stringify(outcome))
    }
  }
  for (const visible of [false, true]) {
    const group = rows.filter(x => x.visible === visible)
    const complete = group.filter(x => x.success)
    const timings = Object.fromEntries(['gap', 'dispatch', 'readiness', 'verification', 'nextTarget', 'hover', 'recheck', 'frame', 'timer', 'move', 'down']
      .map(key => [key, summary(complete.map(row => Reflect.get(row, key) ?? null))]))
    const wrong = group.some(x => x.wrong == null) ? 'unknown' : group.reduce((n, x) => n + x.wrong, 0)
    console.log(visible ? 'Visible' : 'Hidden', complete.length + '/' + group.length, { wrong }, 'median / p95 ms', timings)
  }
  app.exit(rows.every(r => r.success) ? 0 : 1)
}).catch(error => { console.error(error); app.exit(1) })
