import { app, BrowserWindow, screen } from 'electron'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { makePlatform } from '../../src/main/computer/platform'
import { makeControl } from '../../src/main/computer/control'
import { frameFeedback } from '../../src/main/computer/frameFeedback'
import { recentFrames } from '../../src/main/computer/recentFrames'

const dir = join(dirname(process.argv[1]!), 'profile')
mkdirSync(dir)
app.setPath('userData', dir)
app.commandLine.appendSwitch('force-renderer-accessibility')
const title = 'Local capture ' + randomUUID()
const rounds = Number(process.argv.at(-1))
let host: number | undefined
// The fixture itself runs in this Electron process. Treat its launcher as
// Tomo, and require the fixture's unguessable title before starting a lease.
const p = makePlatform({ ownerPid: process.ppid, track: child => { host = child.pid } })
let stage = 'startup'
const stats = (values: number[]) => {
  const a = values.toSorted((a, b) => a - b), n = a.length
  return n ? { n, median: (a[Math.floor(n/2)]! + a[Math.floor((n-1)/2)]!) / 2, p95: a[Math.ceil(n * 0.95) - 1] } : { n }
}
function hostStats() {
  if (process.platform !== 'win32' || !host) return
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
    `Get-Process -Id ${host} | Select-Object CPU,WorkingSet64 | ConvertTo-Json -Compress`], { encoding: 'utf8' }))
}
async function main() {
  await app.whenReady()
  const win = new BrowserWindow({ title, width: 800, height: 600, frame: false, show: false, webPreferences: { sandbox: true } })
  win.on('page-title-updated', e => e.preventDefault())
  const html = '<body style="margin:0;background:#aaa"><div id="target" style="position:absolute;inset:40%;background:#333"></div><div id="noise" style="height:10%;background:white"></div><div id="caret" style="position:absolute;left:50%;top:50%;height:20px;width:1px"></div></body>'
  await win.loadURL('data:text/html,' + encodeURIComponent(html))
  win.show()
  stage = 'fixture foreground'
  const w = await p.actualForeground!()
  if (!w.id || w.title !== title || !w.bounds || !w.screen || w.blocked || w.modal) throw Error()
  const b = w.bounds
  const target = { x: b.x + b.width * .3, y: b.y + b.height * .3, width: b.width * .4, height: b.height * .4 }
  console.log(JSON.stringify({ platform: process.platform, electron: process.versions.electron, displays: screen.getAllDisplays().length,
    scale: screen.getDisplayMatching(win.getBounds()).scaleFactor, width: b.width, height: b.height, rounds }))
  stage = 'warm-up'
  const first = await p.screenshot(1024, { observation: w })
  if (first.window.id !== w.id || first.cursor || !first.data) throw Error()
  for (const continuous of [false, true]) {
    stage = continuous ? 'continuous' : 'on-demand'
    await win.webContents.executeJavaScript("document.getElementById('target').style.background='#333'")
    await sleep(150)
    const hostBefore = hostStats(), cpu = process.cpuUsage(), start = performance.now()
    const startedAt = Date.now()
    const rss = [process.memoryUsage().rss], costs: number[] = [], ages: number[] = [], signals: number[] = []
    const frames = recentFrames({ ...p, screenshot: async (width, options) => {
      const now = performance.now()
      const result = await p.screenshot(width, options)
      costs.push(performance.now() - now)
      return result
    } }, () => true, { changed: () => signals.push(Date.now()) })
    const controller = new AbortController()
    const reset = async () => {
      frames.start(w, controller.signal)
      frames.watch(target)
      if (!(await frames.sample())) throw Error()
    }
    await reset()
    if (!continuous) frames.clear()
    const latencies: number[] = []
    let misses = 0, falsePositives = 0
    for (let i = 0; i < rounds; i++) {
      for (const id of ['noise', 'caret', 'target']) {
        await sleep(25 + (i * 19) % 80)
        signals.length = 0
        const stamp = await win.webContents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => {
          document.getElementById('${id}').style.background = '${i % 2 ? '#222' : '#eee'}'
          resolve(Date.now())
        }))`)
        await sleep(300)
        if (!continuous && id === 'target') await reset()
        if (continuous || id === 'target') {
          const latest = frames.latest(500)
          if (!latest) throw Error()
          ages.push(performance.now() - latest.at)
          if (!continuous) frames.clear()
        }
        if (continuous) {
          if (id !== 'target') falsePositives += signals.length
          else if (!signals.length) misses++
          else latencies.push(signals[0]! - stamp)
        }
        rss.push(process.memoryUsage().rss)
      }
    }
    controller.abort()
    const elapsedMs = performance.now() - start, usage = process.cpuUsage(cpu), hostAfter = hostStats()
    console.log(JSON.stringify({ continuous, startedAt, elapsedMs, captureMs: stats(costs), ageMs: stats(ages),
      ...(continuous && { detectionMs: stats(latencies), misses, falsePositives }),
      cpuMs: (usage.user + usage.system) / 1000, peakRSS: Math.max(...rss), initialRSS: rss[0],
      hostCpuMs: hostAfter && (hostAfter.CPU - hostBefore.CPU) * 1000, hostRSS: hostAfter?.WorkingSet64 }))
  }
  stage = 'regional feedback'
  const frames = recentFrames(p, () => true)
  const control = makeControl(p)
  const feedback = frameFeedback(frames, control)
  frames.start(w, new AbortController().signal)
  try {
    const base = await frames.sample()
    if (!base) throw Error()
    frames.pin(base)
    control.adopt(base.shot)
    await win.webContents.executeJavaScript("document.getElementById('target').style.background='#dd4400'")
    feedback.request(performance.now(), target)
    await sleep(300)
    const view = await feedback.take()
    const current = frames.latest()
    if (!current || typeof view !== 'object') throw Error()
    console.log(JSON.stringify({ cropped: frames.cropped, selectedBytes: Buffer.byteLength(view.image.data, 'base64'),
      fullBytes: Buffer.byteLength(current.shot.data, 'base64') }))
  } finally { frames.clear() }
  stage = 'protected field'
  await win.webContents.executeJavaScript("document.body.appendChild(document.createElement('input')).type='password'")
  await sleep(300)
  const withheld = await p.screenshot(1024, { observation: w }).then(() => false, () => true)
  console.log(JSON.stringify({ withheld }))
  if (!withheld) throw Error()
}
main().then(() => finish(0), () => { console.error('Fixture stopped during ' + stage); finish(1) })
function finish(code: number) {
  p.dispose()
  app.exit(code)
}
