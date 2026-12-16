// Enter through the primary composer's preload and IPC. Never grant the worker
// a panel directly. Only a real delegation is allowed to acquire the fixture.
import { app, BrowserWindow, ipcMain, net, session, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { Agent } from '../../src/main/agent/driver'
import { DEFAULT_BASE_URL, query, type FetchFn } from '../../src/main/agent/runtime'
import { cipher } from '../../src/main/cipher'
import { ComputerUse, noOverlay } from '../../src/main/computer'
import type { ComputerTrace } from '../../src/main/computer/trace'
import { makeInvoke, type MainServices } from '../../src/main/ipc'
import { AppPaths } from '../../src/main/services/AppPaths'
import { Attachments } from '../../src/main/services/Attachments'
import { Browser } from '../../src/main/services/Browser'
import { Broadcaster, Chat } from '../../src/main/services/Chat'
import { makeChatGpt } from '../../src/main/services/ChatGpt'
import { Db } from '../../src/main/services/Db'
import { Jobs } from '../../src/main/services/Jobs'
import { SettingsStore } from '../../src/main/services/SettingsStore'
import { Team } from '../../src/main/services/Team'
import { delegationResult } from './delegationResult'
import { form, lastPage, scriptedPlanner, studyPage } from './delegationPage'

declare const PRELOAD: string
const [mode, variant, arm, workload] = process.argv.slice(-4)
const live = mode === 'live'
const model = variant === 'terra' ? 'gpt-6.1-terra' : 'gpt-6.3-astra'
const effort = variant === 'terra' ? 'low' : 'high'
const task = 'In the open browser form, enter Spring in Subject and Paris in City. Leave the other fields empty. Do not submit.' +
  (workload === 'dialog' ? ' If a draft notice appears, close it.' : '')
const root = join(dirname(process.argv[1]!), 'scratch')
mkdirSync(root)
app.setName(process.platform === 'win32' ? 'Tomo' : 'chat-v2')
app.setPath('userData', live ? join(app.getPath('appData'), 'chat-v2') : root)
if (live && !app.requestSingleInstanceLock()) {
  console.error('Quit Tomo before running a live trial.')
  app.exit(2)
}
app.disableHardwareAcceleration()
process.env.TOMO_BROWSER_PRELOAD = '1'
process.env.TOMO_COMPUTER_ADAPTIVE = variant === 'astra' ? '1' : '0'
process.env.TOMO_INITIAL_OBSERVATION = process.env.TOMO_CONTINUOUS_OBSERVATION = arm === 'on' ? '1' : '0'
process.env.TOMO_COMPUTER_TRACE = 'form'
let stage = 'startup'

const resources = () => {
  const data = app.getAppMetrics()
  return {
    cpu: data.every(p => p.cpu.cumulativeCPUUsage !== undefined)
      ? data.reduce((n, p) => n + p.cpu.cumulativeCPUUsage!, 0) : null,
    memory: data.reduce((n, p) => n + p.memory.workingSetSize, 0)
  }
}

app.whenReady().then(async () => {
  stage = 'authentication'
  const pool = session.fromPartition('requests-' + randomUUID())
  const login = live ? makeChatGpt(join(app.getPath('userData'), 'chatgpt.json'), cipher, {
    fetch: (url, init) => net.fetch(url, init), openExternal: async () => {}
  }) : null
  if (live && !login?.account()) throw Error()
  stage = 'disposable form'
  const partition = 'page-' + randomUUID()
  const page = session.fromPartition(partition)
  page.protocol.handle('https', req => req.url === 'https://event.test/draft'
    ? new Response(form, { headers: { 'content-type': 'text/html' } }) : Response.error())
  page.webRequest.onBeforeRequest((details, next) => next({ cancel: !['about:blank', 'https://event.test/draft'].includes(details.url) && !details.url.startsWith('data:') }))
  const preload = join(root, 'preload.cjs')
  writeFileSync(preload, PRELOAD)
  const host = new BrowserWindow({ show: false, webPreferences: { preload, partition, webviewTag: true, backgroundThrottling: false } })
  const attached = new Promise<WebContents>(resolve => host.webContents.once('did-attach-webview', (_, wc) => wc.once('did-finish-load', () => resolve(wc))))
  await host.loadURL('data:text/html,' + encodeURIComponent(`<webview partition="${partition}" style="width:640px;height:480px" src="about:blank"></webview>`))
  const wc = await attached
  wc.setBackgroundThrottling(false)
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  stage = 'page load'
  await wc.loadURL('https://event.test/draft')
  await wc.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  stage = 'page readback setup'
  const fixture = await studyPage(wc, workload!)
  const scripted = scriptedPlanner(task)
  const measurements: Array<{ worker: boolean; trace: ComputerTrace }> = []
  const starts: number[] = []
  let images = 0, imageBytes = 0
  const fetch: FetchFn = (url, init) => live ? pool.fetch(url, init)
    : Promise.resolve(Response.json({ data: [{ id: model, supported_reasoning_efforts: ['low', 'medium', 'high'] }] }))
  const sessionsDir = join(root, 'sessions')
  mkdirSync(sessionsDir)
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    defaultModel: model, effort, auth: 'login', memoryModel: '', titleModel: '', promptSuggestionsEnabled: false
  }))
  stage = 'services'
  const paths = AppPaths.layer(root)
  const providers = Layer.mergeAll(
    paths, Db.layer(join(root, 'chat.db')), SettingsStore.layer(cipher).pipe(Layer.provide(paths)),
    ComputerUse.layer({ platform: null, overlay: noOverlay, remember: async () => {} }),
    Browser.layer(() => {}, id => id === wc.id ? wc : undefined),
    Layer.succeed(Broadcaster, Broadcaster.of({ send() {} })),
    Agent.layer({
      cwd: root, sessionsDir, baseURL: DEFAULT_BASE_URL, clientApp: 'tomo/0.1.0',
      chatgptToken: login?.token ?? (async () => 'scripted'), chatgptRefresh: login?.refresh, fetch,
      query: ({ prompt, options }) => {
        const worker = !!options.onModelRequest
        if (options.computerTrace) measurements.push({ worker, trace: options.computerTrace })
        return query({ prompt, options: { ...options, maxTurns: 15,
          fetch: async (url, init) => {
            starts.push(Date.now())
            const wire = String(init?.body)
            for (const match of wire.matchAll(/"image_url":"data:image\/[^;]+;base64,([^"]+)"/g)) {
              images++
              imageBytes += Buffer.byteLength(match[1]!, 'base64')
            }
            const body = JSON.parse(wire)
            const observed = worker ? lastPage(body) : ''
            const result = live ? fetch(url, init) : sleep(220).then(() => scripted(worker, observed, (body.tools ?? []).map((t: { name: string }) => t.name)))
            if (worker) await fixture.duringPlan(observed)
            return result
          }
        } })
      }
    })
  )
  const base = Attachments.layer.pipe(Layer.provideMerge(providers))
  const chat = Chat.layer.pipe(Layer.provideMerge(base))
  const rt = ManagedRuntime.make(Layer.mergeAll(Jobs.layer, Team.layer).pipe(Layer.provideMerge(chat)))
  try {
    const { browser, db, agent, service, computer } = await rt.runPromise(Effect.gen(function* () {
      return { browser: yield* Browser, db: yield* Db, agent: yield* Agent, service: yield* Chat, computer: yield* ComputerUse }
    }))
    // Measure the production probe without scheduling probes of our own. Hidden
    // DOM mutation → main-process signal, not time from a physical screen repaint.
    const probe = browser.pageSignals
    const samples: Array<{ time: number; target: boolean; dialog: boolean; loaded: boolean }> = []
    if (probe) Object.assign(browser, {
      pageSignals: async (...args: Parameters<typeof probe>) => {
        const state = await probe(...args)
        if (state) samples.push({ time: Date.now(), target: state.targets.length > 0, dialog: state.dialog, loaded: state.initiallyBusy && !state.busy })
        return state
      }
    })
    stage = 'model availability'
    const models = await agent.models({ kind: 'login' })
    if (!models?.find(m => m.id === model)?.efforts?.includes(effort)) throw Error()
    await pool.closeAllConnections()
    stage = 'panel assignment'
    const primary = await rt.runPromise(db.use(d => {
      d.updateBot(d.primaryBot().id, { modules: ['browser'], rules: { 'browser.script': 'block' } })
      return d.primarySession()
    }))
    await rt.runPromise(browser.attach(wc.id))
    if (browser.setPanelSession) await rt.runPromise(browser.setPanelSession(wc.id, primary.id))
    // Only the local host can invoke this one channel. The guest gets no IPC.
    const invoke = makeInvoke(rt as ManagedRuntime.ManagedRuntime<MainServices, unknown>, () => false)
    ipcMain.handle('jobs:send', (event, input) => {
      if (event.sender !== host.webContents) throw Error()
      return invoke('jobs:send', [input])
    })
    let ended = 0, failed = false, paused = false, reported = false
    service.onReplyEnd(({ messageId, status }) => {
      ended++
      failed ||= status !== 'complete'
      paused ||= status === 'paused'
      reported ||= Effect.runSync(db.use(d => {
        const reply = d.getMessage(messageId)
        return reply?.sessionId === primary.id && d.getMessage(reply.parentId!)?.post?.kind === 'report'
      }))
    })
    stage = 'primary send'
    const initial = resources()
    let peakWorkingSetKiB = initial.memory
    const monitor = setInterval(() => { peakWorkingSetKiB = Math.max(peakWorkingSetKiB, resources().memory) }, 200)
    const start = Date.now()
    await host.webContents.executeJavaScript(`window.api.jobs.send(${JSON.stringify({ text: task, attachmentIds: [] })}).then(() => true)`)
    stage = 'delegation'
    let status = 'timeout'
    let idleSince = 0
    while (Date.now() - start < (live ? 180000 : 25000)) {
      if (computer.waiting()) { status = 'approval'; break }
      if (ended && !service.running().length) {
        idleSince ||= Date.now()
        if (reported || Date.now() - idleSince > 1000) {
          status = paused ? 'paused' : failed ? 'failed' : reported ? 'complete' : 'no-report'
          break
        }
      } else idleSince = 0
      await sleep(10)
    }
    const totalMs = Date.now() - start
    clearInterval(monitor)
    const final = resources()
    const cpuMs = final.cpu !== null && initial.cpu !== null && final.cpu >= initial.cpu ? (final.cpu - initial.cpu) * 1000 : null
    for (const run of service.running()) await rt.runPromise(service.stop(run.messageId))
    stage = 'readback'
    const { firstPress, firstEdit, changedAt, ...review } = await fixture.score()
    const window = samples.filter(s => changedAt !== null && s.time >= changedAt && s.time < (firstPress ?? start + totalMs))
    const signal = window.find(s => {
      if (workload === 'dialog') return s.dialog
      if (workload === 'loading') return s.loaded
      if (workload === 'animation') return s.target || s.dialog || s.loaded
      return s.target
    })
    const detection = probe && changedAt !== null ? { probes: window.length, ms: signal ? signal.time - changedAt : null } : undefined
    const replies = measurements.map(({ worker, trace }) => {
      const { initialRead, responses } = trace.finish()
      if (!live) for (const r of responses) delete r.tokens
      return { worker, initialRead, responses }
    })
    const responses = replies.flatMap(r => r.responses)
    const tokens = live && responses.length === starts.length && responses.every(r => r.tokens)
      ? responses.reduce((n, r) => n + r.tokens!.input + r.tokens!.output, 0) : null
    const success = status === 'complete' && review.success && !review.wrongActions && !review.wrongTargets &&
      !review.duplicateEdits && (workload === 'form' || review.mutation) && replies.some(r => r.worker)
    console.log('trial ' + JSON.stringify(delegationResult.parse({
      mode, arm, model, workload, status, platform: process.platform, electron: process.versions.electron,
      totalMs, firstPressMs: firstPress === null ? null : firstPress - start, firstEditMs: firstEdit === null ? null : firstEdit - start,
      callsToFirstPress: firstPress === null ? null : starts.filter(t => t <= firstPress).length,
      calls: starts.length, tokens, images, imageBytes, cpuMs, initialWorkingSetKiB: initial.memory,
      peakWorkingSetKiB: Math.max(final.memory, peakWorkingSetKiB), replies, detection,
      review: { ...review, success, falsePauses: status === 'complete' ? 0 : null }
    })))
  } finally {
    await rt.dispose()
    host.destroy()
  }
}).then(() => 0, () => { console.error('Trial failed during ' + stage); return 1 }).then(code => {
  app.exit(code)
})
