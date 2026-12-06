// Remote access end to end: the built app (hidden, a temp data folder, a scripted model) with
// remote access on, and two browser pages paired with it, a phone and a laptop, beside the
// computer's own window. A message from any of them shows live on all three; a phone that goes
// offline catches up on what it missed when it's back, without reloading what it shows; Settings ›
// Devices on the computer lists who is connected. Captures go to <outDir>.
//
//   bun run build
//   node test/remote/smoke.mjs <playwright-core dir> [outDir]
//
// Drives Edge (Windows) or Chrome; set TOMO_BROWSER to another Chromium's path.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [pwDir, outDir = join(tmpdir(), 'tomo-remote-smoke')] = process.argv.slice(2)
if (!pwDir) throw new Error('usage: node test/remote/smoke.mjs <playwright-core dir> [outDir]')
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(import.meta.url)
const { _electron, chromium } = require(resolve(pwDir))
mkdirSync(outDir, { recursive: true })

const work = mkdtempSync(join(tmpdir(), 'tomo-remote-smoke-'))
const bundle = spawnSync('bun', ['build', join(repo, 'test/remote/smoke-query.ts'), '--target=node', '--format=cjs', '--external=electron', `--outfile=${join(work, 'q.cjs')}`], { stdio: 'inherit', shell: true })
if (bundle.status !== 0) throw new Error('bundling smoke-query failed')
const data = join(work, 'data')
mkdirSync(data)
const port = 18000 + Math.floor(Math.random() * 1000)
writeFileSync(join(data, 'config.json'), JSON.stringify({ titleModel: '', memoryModel: '', remotePort: port, remoteUrls: [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`] }))

const env = { ...process.env, CHAT_V2_HEADLESS: '1', TOMO_HEADLESS: '1', CHAT_V2_FAKE_QUERY: join(work, 'q.cjs'), OPENAI_API_KEY: 'sk-test' }
delete env.ELECTRON_RUN_AS_NODE
const app = await _electron.launch({ executablePath: require(join(repo, 'node_modules/electron')), args: [repo, `--user-data-dir=${data}`], env })
const log = []
app.process().stdout.on('data', (d) => log.push(...d.toString().split('\n').filter(Boolean)))
app.process().stderr.on('data', (d) => log.push(...d.toString().split('\n').filter(Boolean)))

let failed = false
const ok = (cond, what) => {
  if (!cond) failed = true
  console.log(`${cond ? 'ok' : 'FAILED'}: ${what}`)
  return cond
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, what, ms = 15_000) => {
  const t0 = Date.now()
  while (!(await f().catch(() => false))) {
    if (Date.now() - t0 > ms) return ok(false, what)
    await sleep(100)
  }
  return ok(true, what)
}
const text = (p) => p.evaluate(() => document.body.innerText)
/** The computer's window, painted (a hidden window paints when captured), saved as a PNG. */
const capture = async (name) => {
  let png = ''
  for (let i = 0; i < 4; i++) {
    png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html')).webContents.capturePage()).toPNG().toString('base64'))
    await sleep(200)
  }
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(png, 'base64'))
}

const browserPath =
  process.env.TOMO_BROWSER ??
  ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync)
// tomo.test stands for the Wi-Fi's address: plain HTTP on a name that isn't this computer's, so the page has no secure context.
const browser = await chromium.launch({ executablePath: browserPath, headless: true, args: ['--host-resolver-rules=MAP tomo.test 127.0.0.1'] })

/** Every call a page makes over the sync socket, by channel, in order. */
const callsOf = (page) => {
  const calls = []
  page.on('websocket', (ws) => {
    if (!ws.url().endsWith('/api/sync')) return
    ws.on('framesent', (f) => {
      try {
        const m = JSON.parse(String(f.payload))
        if (m.t === 'call') calls.push(m.channel)
      } catch {}
    })
  })
  return calls
}

try {
  const win = await app.firstWindow()
  await win.waitForSelector('textarea', { timeout: 20_000 })
  const base = `http://127.0.0.1:${port}`
  await until(async () => (await fetch(`${base}/api/ping`)).status === 401, 'the app listens on the remote port, and refuses an unpaired caller')
  const code = JSON.parse(readFileSync(join(data, 'remote.json'), 'utf8')).code

  // The laptop pairs by typing the code; the phone by the link the QR code holds.
  const laptopCtx = await browser.newContext({ viewport: { width: 1280, height: 820 } })
  const laptop = await laptopCtx.newPage()
  const errors = []
  const watch = (p, who) => {
    p.on('pageerror', (e) => errors.push(`${who}: ${e}`))
    p.on('console', (m) => m.type() === 'error' && !/401|ERR_INTERNET_DISCONNECTED|WebSocket/.test(m.text()) && errors.push(`${who}: ${m.text()}`))
  }
  watch(laptop, 'laptop')
  await laptop.goto(base)
  ok((await laptop.title()) === 'Pair with Tomo', 'an unpaired browser gets the pairing page')
  await laptop.fill('input[name=code]', code.match(/.{4}/g).join('-').toUpperCase())
  await laptop.click('button[type=submit]')
  await laptop.waitForSelector('textarea', { timeout: 20_000 })
  ok(await laptop.evaluate(() => window.api.remote.here === true), 'the laptop pairs with the typed code and runs Tomo over the network')

  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  const phone = await phoneCtx.newPage()
  watch(phone, 'phone')
  const phoneCalls = callsOf(phone)
  await phone.goto(`${base}/pair?code=${code}`)
  await phone.waitForSelector('textarea', { timeout: 20_000 })
  ok(true, 'the phone pairs by opening the QR code’s link')
  ok(await phone.evaluate(() => { const b = document.querySelector('textarea').getBoundingClientRect(); return b.right <= innerWidth && b.left >= 0 }), 'on a phone the composer fits the screen')

  await until(async () => (await win.evaluate(() => window.api.remote.status())).devices.length === 2, 'the computer lists both devices as connected')

  // A message from the phone: its reply streams on the phone, the laptop and the computer.
  await phone.fill('textarea', 'hello from the phone')
  await phone.keyboard.press('Enter')
  await until(async () => (await text(phone)).includes('Echo: hello from the phone'), 'a message from the phone gets its reply there')
  await until(async () => (await text(laptop)).includes('Echo: hello from the phone'), 'the laptop shows the same reply, live')
  await until(async () => (await text(win)).includes('Echo: hello from the phone'), "the computer's window shows it too")
  await until(async () => (await text(laptop)).includes('Second line.'), 'the reply streams to its end on the other device')

  // From the computer: heard live on both devices.
  await win.fill('textarea', 'hello from the desk')
  await win.keyboard.press('Enter')
  await until(async () => (await text(phone)).includes('Echo: hello from the desk'), "the computer's message and reply show live on the phone")
  await until(async () => (await text(laptop)).includes('Echo: hello from the desk'), 'and on the laptop')

  // The order: every place shows the conversation in the same order.
  const order = async (p) => {
    const t = await text(p)
    return ['hello from the phone', 'Echo: hello from the phone', 'hello from the desk', 'Echo: hello from the desk'].map((s) => t.indexOf(s))
  }
  const [o1, o2, o3] = [await order(phone), await order(laptop), await order(win)]
  ok([o1, o2, o3].every((o) => o.every((i, n) => i >= 0 && (n === 0 || i > o[n - 1]))), 'the phone, the laptop and the computer show the same order')

  // The phone drops off. Meanwhile the computer and the laptop carry on.
  await phoneCtx.setOffline(true)
  // A page that went to the background and back checks its connection at once (lib/web.ts).
  await phone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await until(async () => (await phone.locator('[data-connection=offline]').count()) > 0, 'the phone says it is reconnecting', 20_000)
  await phone.screenshot({ path: join(outDir, 'phone-offline.png') })
  const before = phoneCalls.length
  await win.fill('textarea', 'said while the phone was away')
  await win.keyboard.press('Enter')
  await until(async () => (await text(laptop)).includes('Echo: said while the phone was away'), 'the laptop hears it while the phone is away')
  ok(!(await text(phone)).includes('said while the phone was away'), 'the phone missed it (offline)')

  await phoneCtx.setOffline(false)
  await phone.evaluate(() => window.dispatchEvent(new Event('online')))
  await until(async () => (await phone.locator('[data-connection=offline]').count()) === 0, 'the phone reconnects by itself', 20_000)
  await until(async () => (await text(phone)).includes('Echo: said while the phone was away'), 'the phone catches up on what it missed')
  const after = phoneCalls.slice(before)
  // A full reload reads everything (lists, bots, settings, skills, schedules); catching up asks only for the thread that changed.
  ok(!after.some((c) => ['settings:get', 'skills:list', 'schedules:list', 'bots:list'].includes(c)), `caught up without reloading everything (asked for: ${after.join(', ') || 'nothing'})`)
  const [p1, p2] = [await order(phone), await order(laptop)]
  ok(JSON.stringify(p1.map((i) => i >= 0)) === JSON.stringify(p2.map((i) => i >= 0)), 'the phone shows what the laptop shows')

  // A call made offline waits, and goes once back.
  await phoneCtx.setOffline(true)
  await phone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await until(async () => (await phone.locator('[data-connection=offline]').count()) > 0, 'offline again', 20_000)
  const queued = phone.evaluate(() => window.api.jobs.list().then((j) => j.length))
  await sleep(500)
  await phoneCtx.setOffline(false)
  await phone.evaluate(() => window.dispatchEvent(new Event('online')))
  ok((await queued) >= 0, 'a call made offline is answered once the phone is back')

  // Refused at the computer.
  ok(await phone.evaluate(() => window.api.browser.attach(1).then(() => false, (e) => e.message.includes('computer'))), 'the built-in browser is refused over remote access')

  await phone.screenshot({ path: join(outDir, 'phone.png') })
  await laptop.screenshot({ path: join(outDir, 'laptop.png') })

  // Settings › Devices on the computer: the QR code needs Tailscale; the devices list doesn't.
  const status = await win.evaluate(() => window.api.remote.status())
  ok(status.listening && status.devices.length === 2, `Settings has both devices connected (${status.devices.map((d) => d.device).join(', ')})`)
  console.log(`   providers: ${status.providers.map((p) => `${p.id}=${p.state}`).join(', ')}; via: ${status.devices.map((d) => d.via).join(', ')}`)
  // The tab itself, on the computer and on a device.
  await win.evaluate(() => document.querySelector('button[aria-label="Settings"], [data-open-settings]')?.click())
  await win.keyboard.press('Control+,').catch(() => {})
  await win.waitForSelector('nav[aria-label="Settings sections"]', { timeout: 10_000 })
  await win.click('nav[aria-label="Settings sections"] >> text=Devices')
  await until(async () => (await win.locator('[data-devices] .srow').count()) === 2, 'Settings › Devices on the computer lists the two devices')
  await capture('settings-devices')
  ok((await win.locator('img[data-qr="custom"]').count()) === 1, 'Settings › Devices shows the QR code for an address that reaches Tomo')
  ok((await win.locator('[role=radiogroup][aria-label="Connect by"] [role=radio]').count()) === 2, 'with two addresses, it offers a choice of which the QR code is for')
  await win.locator('[data-devices]').scrollIntoViewIfNeeded()
  await capture('settings-devices-pairing')
  await laptop.keyboard.press('Control+,').catch(() => {})
  if (await laptop.locator('nav[aria-label="Settings sections"]').count()) {
    await laptop.click('nav[aria-label="Settings sections"] >> text=Devices')
    await until(async () => (await text(laptop)).includes('Set up on the computer'), "a device's Settings › Devices says it's set up on the computer")
    await laptop.screenshot({ path: join(outDir, 'laptop-settings-devices.png') })
    await laptop.keyboard.press('Escape')
  }
  await win.keyboard.press('Escape')

  // A tablet on the Wi-Fi: plain HTTP, so no crypto.randomUUID, clipboard or microphone.
  const tabletCtx = await browser.newContext({ viewport: { width: 820, height: 1180 } })
  const tablet = await tabletCtx.newPage()
  watch(tablet, 'tablet')
  await tablet.goto(`http://tomo.test:${port}/pair?code=${code}`)
  await tablet.waitForSelector('textarea', { timeout: 20_000 })
  ok(await tablet.evaluate(() => !isSecureContext && !navigator.clipboard && !navigator.mediaDevices), 'a tablet pairs over plain HTTP, without a secure context')
  await tablet.fill('textarea', 'hello over plain http')
  await tablet.keyboard.press('Enter')
  await until(async () => (await text(tablet)).includes('Echo: hello over plain http'), 'it sends a message and gets its reply')
  await until(async () => (await text(phone)).includes('Echo: hello over plain http'), 'which the phone shows too')
  await until(async () => (await win.evaluate(() => window.api.remote.status())).devices.some((d) => d.via === 'tomo.test'), 'the computer names the address the tablet came in by')
  await tablet.locator('button[aria-label="Copy"]').last().click({ force: true })
  await until(async () => (await tablet.locator('button[aria-label="Copied"]').count()) > 0, 'copying a reply works without the clipboard API')
  await tabletCtx.close()
  ok(errors.length === 0, `no errors in the pages' consoles${errors.length ? `: ${errors.join(' | ')}` : ''}`)

  // Turned off on the computer: the devices lose it.
  await win.evaluate(() => window.api.settings.update({ settings: { remoteUrls: [] } }))
  await until(async () => (await fetch(`${base}/api/ping`).then(() => 'up', () => 'down')) === 'down', 'turning it off stops the server')
  await until(async () => (await phone.locator('[data-connection=offline]').count()) > 0, 'and the phone says so', 30_000)
} catch (e) {
  failed = true
  console.log(`FAILED: ${e?.stack ?? e}`)
} finally {
  await browser.close()
  await app.close().catch(() => {})
}
if (failed) {
  console.log('--- app output ---\n' + log.slice(-40).join('\n'))
  process.exit(1)
}
console.log('Remote smoke passed.')
