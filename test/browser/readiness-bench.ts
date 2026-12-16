// Bundled into a temporary directory by scripts/bench-readiness.ts.
import { app, BrowserWindow, type WebContents } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Effect, ManagedRuntime } from 'effect'
import { Browser, type BrowserApi } from '../../src/main/services/Browser'

const runs = Number(process.argv.at(-1))
const fixtures = {
  'Fast input': '<input id=target>',
  'Delayed menu': `<button id=target aria-controls=menu aria-expanded=false onclick="
    this.ariaExpanded='true'
    setTimeout(() => menu.innerHTML='<button disabled role=menuitem>Loading</button>', 80)
    setTimeout(() => menu.innerHTML='<button role=menuitem>Ready</button>', 260)">Open</button><div id=menu role=menu></div>`,
  'Redirect': `<button id=target onclick="location.href='via.html'">Go</button>`,
  'Unchanged': '<button id=target>Idle</button>',
  'Animation': `<button id=target>Idle</button><div id=spinner>Working</div>
    <script>spinner.animate([{transform:'translateX(0)'},{transform:'translateX(200px)'}], {duration:300,iterations:Infinity})</script>`
}

const measure = async (name: keyof typeof fixtures, wc: WebContents, browser: BrowserApi) => {
  const path = join(app.getPath('userData'), name + '.html')
  writeFileSync(path, `<!doctype html>${fixtures[name]}<button>Decoy</button>
    <script>document.addEventListener('click', e => window.name = e.target.id || 'wrong', true)</script>`)
  let stale = 0, wrong = 0
  const times: number[] = []
  for (let i = 0; i < runs; i++) {
    await wc.loadFile(path)
    wc.focus()
    // The hidden guest may still be receiving a resize after loadFile. Let
    // Chromium lay out the fixture before taking the observation for this run.
    await wc.mainFrame.executeJavaScript(`window.name = ''
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`)
    const snapBefore = await Effect.runPromise(browser.snapshot)
    const ref = /^\[([^\]]+)\]/m.exec(snapBefore.elements)?.[1]
    if (!ref) throw new Error("Expected the first fixture control")
    const start = performance.now()
    const snap = await Effect.runPromise(name === 'Fast input' ? browser.type(ref, 'sample', false) : browser.click({ ref }))
      .catch(cause => { throw new Error(`${name} trial ${i + 1} failed`, { cause }) })
    times.push(performance.now() - start)
    if (await wc.mainFrame.executeJavaScript('window.name') !== 'target') wrong++
    if (name === 'Fast input' ? !snap.elements.includes('value="sample"') :
        name === 'Delayed menu' ? !snap.elements.includes('menuitem "Ready"') :
        name === 'Redirect' ? !snap.text.includes('Arrived') : !snap.text.includes('Idle')) stale++
  }
  times.sort((a, b) => a - b)
  const percentile = (p: number) => Math.round(times[Math.ceil(runs * p) - 1]!)
  return { name, runs, medianMs: percentile(0.5), p95Ms: percentile(0.95), stale, wrong }
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  writeFileSync(join(app.getPath('userData'), 'host.html'), '<webview style="width:640px;height:480px" src="about:blank" webpreferences="backgroundThrottling=no"></webview>')
  writeFileSync(join(app.getPath('userData'), 'via.html'), '<p>Waiting</p><script>setTimeout(() => location.replace("final.html"), 150)</script>')
  writeFileSync(join(app.getPath('userData'), 'final.html'), '<p>Arrived</p>')
  const host = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, backgroundThrottling: false } })
  const attached = new Promise<WebContents>(resolve => host.webContents.once('did-attach-webview', (_, guest) => guest.once('did-finish-load', () => resolve(guest))))
  await host.loadFile(join(app.getPath('userData'), 'host.html'))
  const wc = await attached
  wc.setBackgroundThrottling(false)
  const rt = ManagedRuntime.make(Browser.layer(() => {}, () => wc))
  const browser = await rt.runPromise(Effect.gen(function* () { return yield* Browser }))
  await rt.runPromise(browser.attach(wc.id))
  const rows = []
  try {
    for (const name of Object.keys(fixtures) as (keyof typeof fixtures)[]) rows.push(await measure(name, wc, browser))
  } finally {
    await rt.dispose()
    host.destroy()
  }
  console.table(rows)
  app.exit(rows.some(row => row.stale || row.wrong) ? 1 : 0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
