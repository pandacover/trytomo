import { expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { Accounts } from '../src/main/pill/accounts'
import { connect, spawnPill } from '../src/main/pill/cli'
import type { Recognize } from '../src/main/pill/voice'
import { openNative } from '../src/main/computer/native'
import { call, fakeApi, text } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-pill-ipc-')

async function electronHost() {
  // Exercise the shipping main process with synthetic windows and helper pipes.
  const main = new URL('../gui/main.cjs', import.meta.url)
  const load = createRequire(main)
  const windows: BrowserWindow[] = []
  class BrowserWindow extends EventEmitter {
    visible = false
    minimized = false
    focused = false
    sizes: number[][] = []
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: '' },
      resumeId: undefined as number | undefined,
      capture: [] as [string, number][],
      isDestroyed: () => false,
      setWindowOpenHandler() {},
      send(channel: string, value: { resumeId?: number } | string, token: number) {
        if (channel === 'state' && typeof value !== 'string') this.resumeId = value.resumeId
        if (channel === 'capture' && typeof value === 'string') this.capture.push([value, token])
      },
      session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }
    })
    constructor() { super(); windows.push(this) }
    setBounds({ width, height }: { width: number, height: number }) { this.sizes.push([width, height]) }
    isVisible() { return this.visible }
    isFocused() { return this.focused }
    isMinimized() { return this.minimized }
    restore() { this.minimized = false }
    show() { this.visible = true }
    moveTop() {}
    focus() { this.focused = this.visible && !this.minimized }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    setContentProtection() {}
    loadFile(file: string) { this.webContents.mainFrame.url = pathToFileURL(file).href }
  }
  const bounds = { x: 0, y: 0, width: 1200, height: 800 }
  type Item = { label: string, enabled?: boolean, checked?: boolean, submenu?: Item[], click(item?: { checked: boolean }): void }
  let menu: Item[] = []
  const electron = {
    BrowserWindow, ipcMain: new EventEmitter(), powerMonitor: new EventEmitter(),
    app: Object.assign(new EventEmitter(), { setName() {}, async whenReady() {} }),
    screen: Object.assign(new EventEmitter(), { getPrimaryDisplay: () => ({ bounds, workArea: bounds }) }),
    Menu: { setApplicationMenu() {}, buildFromTemplate(items: Item[]) { menu = items; return { popup() {} } } }
  }
  const helper = Object.assign(new EventEmitter(), {
    pid: 1, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough()
  })
  const actions: string[] = []
  const pauses: (string | undefined)[] = []
  const quits: (string | undefined)[] = []
  const host = Object.assign(new EventEmitter(), {
    connected: true, argv: ['off'], send({ action, origin, shortcutHelper }: { action: string; origin?: string; shortcutHelper?: string }) {
      actions.push(action)
      if (action === 'pause') pauses.push(origin)
      if (action === 'quit') quits.push(shortcutHelper)
    }
  })
  const timers = new Set<() => void>()
  await runInNewContext(await Bun.file(main).text(), {
    process: host, __dirname: import.meta.dir,
    require: (name: string) => name === 'electron' ? electron : name === './windows.cjs' ? () => helper : load(name),
    setTimeout(fn: () => void) { timers.add(fn); return fn },
    clearTimeout(fn: () => void) { timers.delete(fn) }
  })
  const pill = windows[0]!, overlay = windows[1]!
  const show = (phase: string, props = {}) => host.emit('message', { state: { phase, editing: false, ...props } })
  const item = (label: string) => {
    pill.webContents.emit('context-menu')
    return menu.find(x => x.label === label)!
  }
  return { pill, overlay, show, item, actions, pauses, quits, host, timers, windows, ipcMain: electron.ipcMain, helper }
}

test('Quit reports only what Electron observed about the shortcut helper before disconnecting', async () => {
  for (const status of ['not_started', 'stdin_end_requested', 'exited', 'closed']) {
    const { item, helper, quits } = await electronHost()
    if (status === 'not_started') helper.pid = 0
    if (status === 'exited') Object.assign(helper, { exitCode: 0 })
    if (status === 'closed') helper.emit('close', 1)
    item('Quit Tomo').click()
    expect(helper.stdin.writableEnded).toBe(true)
    expect(quits).toEqual([status])
  }
})

test('only fresh native consent and host acceptance open hands-free, and End mic cancels locally', async () => {
  const { pill, show, item, actions, ipcMain, host, helper } = await electronHost()
  const sender = pill.webContents
  const click = (action: string) => ipcMain.emit('action', { sender, senderFrame: sender.mainFrame }, action)
  const choose = () => item('Hands-free').submenu!.find(x => x.label === 'Start listening')!
  const ready = { shortcut: 'F8', canListen: true }
  show('idle', ready)
  click('listen')
  host.emit('message', { capture: 'listen', token: 1 })
  expect(sender.capture).toEqual([])
  expect(actions).toEqual(['drained'])
  const old = choose()
  show('idle', ready)
  old.click()
  expect(actions).toEqual(['drained'])
  item('Review voice before sending').click({ checked: true })
  expect(item('Hands-free requires review off').enabled).toBe(false)
  item('Review voice before sending').click({ checked: false })
  choose().click()
  const live = { shortcut: 'F8', handsFree: true }
  show('idle', live)
  click('end-listening')
  host.emit('message', { capture: 'listen', token: 2 })
  expect(sender.capture).toEqual([])
  expect(actions.slice(-3)).toEqual(['listen', 'end-listening', 'drained'])
  show('idle', ready)
  choose().click()
  host.emit('message', { capture: 'listen', token: 3 })
  show('idle', live)
  for (const event of ['down', 'up', 'clear', 'cancel']) helper.stdout.write(JSON.stringify({ event }) + '\n')
  await Bun.sleep(0)
  expect(item('Review voice before sending').enabled).toBe(false)
  expect(sender.capture).toEqual([['start', 3]])
  click('end-listening')
  expect(sender.capture.at(-1)).toEqual(['cancel', 3])
  expect(actions.slice(-2)).toEqual(['listen', 'end-listening'])
})

test('hands-free discloses screen sampling and how to stop it only when enabled', async () => {
  const { show, item, actions } = await electronHost()
  for (const screenSampling of [true, false]) {
    show('idle', { shortcut: 'F8', canListen: true, screenSampling })
    const choices = item('Hands-free').submenu!
    const notices = choices.filter(choice => choice.label?.includes('screen'))
    if (screenSampling) {
      expect(notices).toMatchObject([
        { label: expect.stringMatching(/checks the screen.*OpenAI/), enabled: false },
        { label: expect.stringMatching(/End mic stops audio.*Pause or Stop/), enabled: false }
      ])
    } else expect(notices).toHaveLength(0)
    expect(choices.at(-1)?.label).toBe('Start listening')
  }
  expect(actions).toEqual([])
})

test('hands-free discloses local saved instructions and images only when content logging is active', async () => {
  const { show, item } = await electronHost()
  for (const captureContent of [true, false]) {
    show('idle', { shortcut: 'F8', canListen: true, screenSampling: false, captureContent })
    const choices = item('Hands-free').submenu!
    const notice = choices.find(choice => choice.label?.includes('Local logs'))
    if (captureContent) expect(notice).toMatchObject({
      label: expect.stringMatching(/voice instructions and screenshots/), enabled: false
    })
    else expect(notice).toBeUndefined()
  }
})

test('the Moonshine menu reflects review and discloses automatic model submission before listening', async () => {
  const { show, item, host, actions } = await electronHost()
  host.emit('message', { accounts: { backend: 'moonshine' } })
  show('idle', { shortcut: 'F8', reviewVoice: true, canListen: false })
  const review = item('Review voice before sending')
  expect(review.checked).toBeTrue()
  expect(item('Hands-free requires review off').enabled).toBeFalse()
  review.click({ checked: false })
  show('idle', { shortcut: 'F8', reviewVoice: false, canListen: true })
  const choices = item('Hands-free').submenu!
  const description = choices.map(choice => choice.label).join(' ')
  expect(description).toContain('Moonshine')
  expect(description).toContain('OpenAI')
  expect(description).not.toMatch(/ElevenLabs|charges/)
  expect(actions).toEqual(['review-off'])
  choices.find(choice => choice.label === 'Start listening')!.click()
  expect(actions).toEqual(['review-off', 'listen'])
})

test('hands-free has stable Resume controls and pauses on physical mouse input during startup', async () => {
  const { pill, show, item, actions, pauses, host, helper } = await electronHost()
  const commands: string[] = []
  helper.stdin.on('data', chunk => {
    const { id, command } = JSON.parse(chunk)
    commands.push(command)
    helper.stdout.write(JSON.stringify({ id, ok: true }) + '\n')
  })
  show('takeover', { shortcut: 'F8', canListen: true })
  item('Hands-free').submenu!.at(-1)!.click()
  host.emit('message', { capture: 'listen', token: 4 })
  const live = { shortcut: 'F8', handsFree: true }
  show('takeover', live)
  const resume = item('Resume')
  show('takeover', { ...live, levels: [.1] })
  resume.click()
  show('takeover', { ...live, busy: true })
  show('working', { ...live, busy: true })
  await Bun.sleep(0)
  helper.stdout.write('{"event":"mouse"}\n')
  await Bun.sleep(0)
  show('paused', { shortcut: 'F8' })
  await Bun.sleep(0)
  expect(actions).toEqual(['listen', 'resume', 'pause'])
  expect(pauses).toEqual(['mouse'])
  expect(commands.filter(command => command.endsWith('mouse'))).toEqual(['watch-mouse', 'unwatch-mouse'])
  expect(pill.sizes).toEqual([[70, 46], [280, 46], [70, 46]])
  expect(pill.webContents.capture).toEqual([['start', 4], ['cancel', 4]])
})

test('unavailable mouse monitoring pauses hands-free before the target check', async () => {
  const { show, item, actions, pauses, host, helper } = await electronHost()
  const order: string[] = []
  helper.stdin.on('data', chunk => {
    const { id, command } = JSON.parse(chunk)
    if (command === 'check') order.push(...actions, command)
    helper.stdout.write(JSON.stringify({ id, ok: command !== 'watch-mouse' }) + '\n')
  })
  show('idle', { shortcut: 'F8', canListen: true })
  item('Hands-free').submenu!.at(-1)!.click()
  host.emit('message', { capture: 'listen', token: 5 })
  show('idle', { shortcut: 'F8', handsFree: true, busy: true })
  host.emit('message', { command: 'check', id: 2 })
  await Bun.sleep(0)
  expect(order).toEqual(['listen', 'pause', 'check'])
  expect(pauses).toEqual(['monitor'])
})

test('Electron keeps passive bounds, hides empty captions once and rejects stale Resume clicks', async () => {
  const { pill, overlay, show, item, actions, timers } = await electronHost()
  show('listening', { transcript: 'Hello' })
  show('finishing')
  const hide = [...timers][0]!
  for (const phase of ['working', 'thinking', 'idle', 'working']) show(phase)
  expect([...timers]).toEqual([hide])
  expect(item('Pause').enabled).toBe(true)
  item('Pause').click()
  show('waiting', { question: 'Continue?' })
  expect(timers.size).toBe(0)
  expect(overlay.visible).toBe(true)
  show('takeover')
  for (const fn of timers) fn()
  expect(overlay.visible).toBe(false)
  const old = item('Resume')
  expect(old.enabled).toBe(true)
  show('paused', { busy: true })
  expect(item('Resume').enabled).toBe(false)
  show('paused')
  old.click()
  item('Resume').click()
  item('Stop').click()
  expect(actions).toEqual(['pause', 'resume', 'stop'])
  expect(pill.sizes).toEqual([[70, 46]])
  show('paused', { editing: true })
  show('paused', { editing: true, transcript: 'Change it' })
  show('paused')
  expect(pill.sizes).toEqual([[70, 46], [518, 58], [70, 46]])
})

test('only the current overlay can mark a question after a paint opportunity', async () => {
  const { pill, overlay, show, ipcMain, actions } = await electronHost()
  const marks: number[] = []
  const frames: (() => void)[] = []
  const step = () => frames.splice(0).forEach(fn => fn())
  const send = (action: string, id: number, sender = overlay.webContents) =>
    ipcMain.emit('action', { sender, senderFrame: sender.mainFrame }, action, id)
  let update!: (state: object) => void
  const caption = { children: [], classList: { add() {}, contains: () => false } }
  runInNewContext(await Bun.file(new URL('../gui/view.js', import.meta.url)).text(), {
    window: { tomo: { surface: 'overlay', send, onState(fn: typeof update) { update = fn } } },
    document: { getElementById: () => caption }, matchMedia: () => ({}),
    requestAnimationFrame(fn: () => void) { frames.push(fn) }, clearTimeout, ResizeObserver: class {}
  })
  Object.assign(pill.webContents, { send(channel: string, value: number) {
    if (channel === 'question-version') marks.push(value)
  } })
  Object.assign(overlay.webContents, { send(channel: string, value: object) {
    if (channel === 'state') update(value)
  } })
  const ask = (questionVersion: number) => show('waiting', { questionVersion, handsFree: true, question: 'Which?' })
  ask(1)
  step()
  send('question-shown', 1, pill.webContents)
  expect(marks).toEqual([])
  ask(2)
  step()
  ask(2)
  send('question-shown', 1)
  expect(marks).toEqual([0])
  step()
  step()
  expect(marks).toEqual([0, 2])
  show('working', { handsFree: true })
  send('question-shown', 2)
  expect(marks).toEqual([0, 2, 0])
  expect(actions).toEqual([])
})

test('the play button and menu share one Resume for the displayed pause only', async () => {
  const { pill, overlay, show, item, ipcMain, actions, host } = await electronHost()
  const sender = pill.webContents
  const click = (id?: number, source = sender) =>
    ipcMain.emit('action', { sender: source, senderFrame: source.mainFrame }, 'resume', id)
  show('paused')
  const old = sender.resumeId
  expect(old).toBeGreaterThan(0)
  for (const phase of ['idle', 'waiting', 'working', 'listening', 'thinking', 'finishing']) {
    show(phase)
    expect(sender.resumeId).toBeUndefined()
    click(old)
  }
  for (const phase of ['paused', 'takeover']) {
    for (const blocked of [{ editing: true }, { busy: true }]) {
      show(phase, blocked)
      expect(sender.resumeId).toBeUndefined()
      click()
    }
    show(phase)
    const current = sender.resumeId
    const menu = item('Resume')
    click(old)
    click(current, overlay.webContents)
    expect(item('Resume').enabled).toBe(true)
    click(current)
    click(current)
    menu.click()
    expect(item('Resume').enabled).toBe(false)
  }
  expect(actions).toEqual(['resume', 'resume'])
  show('paused')
  const beforeSettings = sender.resumeId
  host.emit('message', { showAccounts: true })
  await Bun.sleep(0)
  expect(sender.resumeId).toBeUndefined()
  click(beforeSettings)
  expect(actions).toEqual(['resume', 'resume'])
})

test('Accounts reopens a hidden or minimized window from the menu and the mark', async () => {
  const { pill, host, item, ipcMain, windows, actions } = await electronHost()
  item('Accounts…').click()
  expect(actions).toEqual(['accounts-open'])
  host.emit('message', { showAccounts: true })
  await Bun.sleep(0)
  const accounts = windows[2]!
  expect(accounts.focused).toBe(true)
  expect(item('Close Accounts to use Tomo').enabled).toBe(false)
  const sender = pill.webContents
  for (const reopen of [
    () => item('Accounts…').click(),
    () => ipcMain.emit('action', { sender, senderFrame: sender.mainFrame }, 'edit')
  ]) {
    accounts.focused = accounts.visible = false
    accounts.minimized = true
    reopen()
    expect(accounts.focused).toBe(true)
    expect(windows).toHaveLength(3)
  }
  expect(actions).toEqual(['accounts-open'])
  accounts.emit('closed')
  expect(item('Click to type').enabled).toBe(false)
  ipcMain.emit('action', { sender, senderFrame: sender.mainFrame }, 'edit')
  expect(actions).toEqual(['accounts-open', 'accounts-close', 'edit'])
})

// Exercise the production channel in both directions without a desktop or account.
async function fixture(script: string, recognize?: Recognize, diagnostics?: Awaited<ReturnType<typeof createDiagnostics>>,
  setup?: (changed: () => void) => Accounts) {
  const child = spawnPill(process.execPath, ['--no-env-file', '-e', `
    process.on('disconnect', () => process.exit(0))
    setTimeout(() => process.exit(1), 3000)
    ${script}
  `])
  await connect(child, recognize, new AbortController().signal, recognize ? 'F8' : '',
    () => { throw new Error('Unexpected task') }, setup, 0, diagnostics)
  expect(child.exitCode).toBe(0)
}

test.skipIf(process.platform !== 'win32')('Windows launches the GUI without a hidden first window', async () => {
  // Inspect the actual 64-bit STARTUPINFOW received by the child. No GUI,
  // microphone or desktop access is needed to catch a launch with SW_HIDE.
  await fixture(`
    const { dlopen, ptr } = require('bun:ffi')
    const kernel = dlopen('kernel32.dll', { GetStartupInfoW: { args: ['ptr'], returns: 'void' } })
    const info = new Uint8Array(104)
    kernel.symbols.GetStartupInfoW(ptr(info))
    const data = new DataView(info.buffer)
    const useShowWindow = data.getUint32(60, true) & 1
    const showWindow = data.getUint16(64, true)
    if (useShowWindow && showWindow === 0) process.exit(2)
    process.send({ action: 'ready' })
    process.send({ action: 'quit' })
  `)
})

test('Windows startup CRLF and closed stdin do not interfere with typing or shutdown', async () => {
  await fixture(`
    process.stdout.write('\\r\\n')
    process.stdin.on('end', () => process.send({ action: 'ready' })).resume()
    process.on('message', ({ state, command, id }) => {
      if (state?.phase === 'idle' && state.shortcut === '' && !state.editing)
        process.send({ action: 'edit' })
      if (command === 'focus') process.send({ id, ok: true })
      if (state?.editing && !state.transcript) process.send({ action: 'draft', text: 'test draft' })
      if (state?.transcript === 'test draft') process.send({ action: 'quit' })
    })
  `)
})

test('malformed IPC fails closed even if ready follows, without echoing the payload', async () => {
  await expect(fixture(`
    process.send({ action: 'ready', text: 'private' })
    process.send({ action: 'ready' })
  `)).rejects.toThrow(new Error('Invalid response from the pill. Check that the GUI and host versions match.'))
})

test('hands-free IPC accepts only known pause origins and ignores a late recognition signal', async () => {
  const log = await createDiagnostics('windows', tempDir())
  await fixture(`
    process.send({ action: 'ready' })
    process.send({ action: 'listen' })
    process.on('message', ({ capture, token }) => {
      if (capture === 'listen') {
        process.send({ action: 'pcm', token, data: 'AQA=' })
        process.send({ action: 'pause', origin: 'mouse' })
      }
      if (capture === 'cancel') process.send({ action: 'quit' })
    })
  `, (emit, _, onReady) => ({
    audio() { onReady?.(); emit('partial', 'private draft') },
    end() {},
    cancel() { onReady?.(); emit('final', 'private late') }
  }), log)
  await expect(fixture(`
    process.send({ action: 'ready' })
    process.send({ action: 'pause', origin: 'private reason' })
  `, undefined, log)).rejects.toThrow('Invalid response from the pill')
  await log.flush()
  const saved = await Bun.file(join(log.directory, 'events.jsonl')).text()
  expect(saved).not.toMatch(/private|AQA=/)
  const rows = saved.trim().split('\n').map(line => JSON.parse(line)).filter(r => r.event.startsWith('listen.'))
  expect(rows.map(r => r.event)).toEqual(['listen.start', 'listen.audio', 'listen.ready', 'listen.detected', 'listen.pause', 'listen.end'])
  expect(rows[3]).toMatchObject({ acousticOnsetMs: null, onsetToEventMs: null, onsetSource: null })
  expect(rows[4]).toMatchObject({ origin: 'mouse' })
})

test('an early quit cannot be mistaken for a successful launch', async () => {
  await expect(fixture("process.send({ action: 'quit' })")).rejects.toThrow('closed before startup completed')
})

test('shutdown records Electron separately and accepts only fixed shortcut states', async () => {
  const log = await createDiagnostics('windows', tempDir())
  await fixture(`
    process.send({ action: 'ready' })
    process.send({ action: 'quit', shortcutHelper: 'stdin_end_requested' })
  `, undefined, log)
  await expect(fixture(`
    process.send({ action: 'quit', shortcutHelper: 'private state', text: 'private details' })
  `, undefined, log)).rejects.toThrow('Invalid response from the pill')
  await log.flush()
  const saved = await Bun.file(join(log.directory, 'events.jsonl')).text()
  expect(saved).not.toMatch(/private|electron.timeout/)
  const rows = saved.trim().split('\n').map(line => JSON.parse(line))
  expect(rows.filter(r => r.event === 'session.quit')).toMatchObject([
    { source: 'gui', shortcutHelper: 'stdin_end_requested' }, { source: 'protocol' }
  ])
  expect(rows.filter(r => r.event.startsWith('electron.')).map(r => [r.event, r.code])).toEqual([
    ['electron.exit', 0], ['electron.close', 0], ['electron.exit', 0], ['electron.close', 0]
  ])
})

test('early Electron exit identifies the startup stage and exit code', async () => {
  await expect(fixture('process.exit(7)')).rejects.toThrow('before the pill was ready (exit 7)')
})

test('voice frames and release reach the recognizer through JSON IPC', async () => {
  const events: string[] = []
  await fixture(`
    process.send({ action: 'ready' })
    process.send({ action: 'down', text: '123' })
    process.on('message', ({ capture, token }) => {
      if (capture === 'start') {
        process.send({ action: 'pcm', token, data: 'AQA=' })
        process.send({ action: 'up' })
      }
      if (capture === 'end') {
        process.send({ action: 'drained', token })
        process.send({ action: 'quit' })
      }
    })
  `, () => ({
    audio(frame) { events.push('audio ' + frame.length) },
    end() { events.push('end') },
    cancel() { events.push('cancel') }
  }))
  expect(events).toEqual(['audio 2', 'end', 'cancel'])
})

test('hands-free and held speech log the same estimated onset at detection and commit without retaining samples', async () => {
  for (const continuous of [true, false]) {
    const log = await createDiagnostics('windows', tempDir())
    const pcm = Buffer.alloc(3200, 8).toString('base64')
    await fixture(`
      process.send({ action: 'ready' })
      process.send(${continuous ? "{ action: 'listen' }" : "{ action: 'down', text: '123' }"})
      process.on('message', ({ capture, token }) => {
        if (capture === 'listen' || capture === 'start') {
          process.send({ action: 'pcm', token, data: '${pcm}' })
          if (capture === 'start') process.send({ action: 'up' })
        }
        if (capture === 'end') process.send({ action: 'drained', token })
        if (capture === 'end' || capture === 'cancel') process.send({ action: 'quit' })
      })
    `, emit => ({
      audio(frame) {
        expect(Buffer.from(frame).toString('base64')).toBe(pcm)
        emit('partial', '')
        emit('partial', 'private draft')
        if (continuous) emit('final', 'Stop!')
      },
      end() { emit('final', 'unconfirmed hold') },
      cancel() {}
    }), log)
    await log.flush()
    const saved = await Bun.file(join(log.directory, 'events.jsonl')).text()
    expect(saved).not.toMatch(/private draft|unconfirmed hold|acousticOnsetAt/)
    expect(saved).not.toContain(pcm)
    const rows = saved.trim().split('\n').map(line => JSON.parse(line))
    const events = continuous ? ['listen.detected', 'listen.commit'] : ['voice.partial', 'voice.final']
    const speech = rows.filter(row => events.includes(row.event))
    expect(speech.map(row => row.event)).toEqual(events)
    for (const row of speech) {
      expect(row.onsetSource).toBe('pcm-energy-estimate')
      expect(row.acousticOnsetMs).toBeGreaterThanOrEqual(0)
      expect(row.acousticOnsetMs).toBe(speech[0].acousticOnsetMs)
      expect(row.onsetToEventMs).toBe(row.elapsedMs - row.acousticOnsetMs)
    }
  }
})

test('Moonshine opt-in without a speech key opens review on release and cancellation discards the draft', async () => {
  const log = await createDiagnostics('windows', tempDir())
  const events: string[] = []
  await fixture(`
    const act = action => process.send({ action })
    let step = 0
    process.on('message', ({ accounts, showAccounts, state, capture, token, command, id }) => {
      if (command) process.send({ id, ok: true })
      if (step === 0 && accounts && !accounts.loading) {
        if (accounts.voice || accounts.backend !== 'moonshine') process.exit(2)
        step++
        act('down')
        act('listen')
        act('accounts-open')
      } else if (step === 1 && showAccounts) {
        step++
        process.send({ account: 'voice-on' })
      } else if (step === 2 && state?.shortcut) {
        if (!state.reviewVoice || state.canListen) process.exit(3)
        step++
        act('accounts-close')
        act('listen')
        act('down')
      } else if (step === 3 && capture === 'start') {
        step++
        process.send({ action: 'pcm', token, data: 'AQD//w==' })
        act('up')
        act('clear')
      } else if (capture === 'start' || capture === 'listen') process.exit(4)
      else if (capture === 'end') process.send({ action: 'drained', token })
      else if (step === 4 && state?.editing && state.transcript === 'Private draft') {
        step++
        act('cancel')
      } else if (step === 5 && command === 'restore') act('quit')
    })
    act('ready')
  `, emit => ({
    audio() { events.push('audio') },
    end() { emit('final', 'Private draft') },
    cancel() { events.push('cancel'); emit('final', 'Late result') }
  }), log, changed => new Accounts({
    signal: new AbortController().signal, apiKey: 'fixture', backend: 'moonshine', voice: false
  }, changed, {
    account: async () => { throw Error('Unexpected login') },
    secrets: { get: async () => null, set: async () => {}, delete: async () => false }
  }))
  await log.flush()
  const saved = await Bun.file(join(log.directory, 'events.jsonl')).text()
  expect(events).toEqual(['audio', 'cancel'])
  expect(saved).toContain('voice.review')
  expect(saved).toContain('entry.cancel')
  expect(saved).not.toMatch(/entry.submit|Private draft|Late result|AQD\/\/w==/)
})

test('hands-free IPC opens a continuous stream and End mic discards partials and late input', async () => {
  const events: string[] = []
  await fixture(`
    let stage = 0
    process.on('message', ({ state, capture, token }) => {
      if (stage === 0 && state?.canListen) {
        stage++
        process.send({ action: 'listen' })
      } else if (stage === 1 && capture === 'listen') {
        stage++
        process.send({ action: 'pcm', token, data: 'AQA=' })
      } else if (stage === 2 && state?.handsFree && state.levels.length && !state.transcript) {
        stage++
        process.send({ action: 'end-listening' })
      } else if (stage === 3 && capture === 'cancel') {
        stage++
        process.send({ action: 'pcm', token, data: 'AQA=' })
      } else if (stage === 4 && state?.canListen && !state.handsFree && !state.transcript) {
        process.send({ action: 'quit' })
      }
    })
    process.send({ action: 'ready' })
  `, (emit, continuous) => ({
    audio() { events.push(continuous ? 'continuous' : 'manual'); emit('partial', 'unfinished') },
    end() { events.push('end') },
    cancel() { events.push('cancel'); emit('final', 'late') }
  }))
  expect(events).toEqual(['continuous', 'cancel'])
})

// Exercise the second helper, opened only after submission. Run this test
// with native Windows Bun to catch detached PowerShell losing its pipes.
for (const review of [false, true]) test.skipIf(!Bun.which('powershell.exe'))(
  'Ctrl+Alt release in look mode completes the Windows desktop handshake ' + (review ? 'after editing' : 'automatically'), async () => {
  const api = fakeApi(call('mcp__computer__look_at_screen', {}), text('Finished'))
  const samples: number[] = []
  const log = await createDiagnostics('windows', tempDir())
  const child = spawnPill(process.execPath, ['--no-env-file', '-e', `
    process.on('disconnect', () => process.exit(0))
    const commands = ${review} ? ['check', 'review', 'restore', 'confirm', 'confirm'] : ['check', 'done', 'confirm']
    process.on('message', ({ state, capture, token, id, command }) => {
      if (capture === 'start') {
        process.send({ action: 'pcm', token, data: 'AQD//w==' })
        process.send({ action: 'up' })
        process.send({ action: 'clear' })
      }
      if (capture === 'end') {
        process.send({ action: 'pcm', token, data: 'AgA=' })
        process.send({ action: 'drained', token })
      }
      if (command) process.send({ id, ok: command === commands.shift() })
      if (state?.editing && state.transcript === 'Draw a cat on X Kill a draw')
        process.send({ action: 'submit', text: 'Draw a cat on Excalidraw' })
      if (state?.error) process.send({ action: 'quit', text: state.error })
      if (state?.reply === 'Finished' && !commands.length) process.send({ action: 'quit' })
    })
    process.send({ action: 'ready' })
    if (${review}) process.send({ action: 'review-on' })
    process.send({ action: 'down', text: '123' })
  `])
  const script = `
    $ErrorActionPreference = 'Stop'
    if ([Console]::ReadLine().Length -ne 90000) { exit 2 }
    [Console]::WriteLine('{"ready":true}')
    while ($null -ne ($line = [Console]::ReadLine())) {
      if (($line | ConvertFrom-Json).kind -ne 'look_at_screen') { exit 3 }
      [Console]::WriteLine('{"frame":{"width":2,"height":2,"mimeType":"image/png","data":"YWJj"}}')
    }
  `
  await connect(child, emit => ({
    audio(data) { samples.push(...data) },
    end() { emit('final', review ? 'Draw a cat on X Kill a draw' : 'Draw a cat on Excalidraw') },
    cancel() {}
  }), AbortSignal.timeout(12_000), 'Ctrl + Alt', () => ({
    auth: { kind: 'apiKey', key: 'fixture' }, fetch: api.fetch, sessionsDir: tempDir(),
    signal: new AbortController().signal, permissions: { screenshots: true, input: false },
    checkTarget: () => true,
    open: take => openNative('windows', 'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], 'A'.repeat(90_000), take)
  }), undefined, 0, log)
  await log.flush()
  const saved = await Bun.file(join(log.directory, 'events.jsonl')).text()
  expect(saved).toContain('Draw a cat on Excalidraw')
  expect(saved).toContain('001.png')
  expect(saved).not.toMatch(/X Kill a draw|AQD\/\/w==|AgA=|YWJj|fixture/)
  expect(child.exitCode).toBe(0)
  expect(samples).toEqual([1, 0, 255, 255, 2, 0])
  expect(api.requests).toHaveLength(2)
  expect(JSON.stringify(api.requests[0]!.body.input)).toContain('Draw a cat on Excalidraw')
  expect(JSON.stringify(api.requests[0]!.body.input)).not.toContain('X Kill a draw')
  expect(JSON.stringify(api.requests[1]!.body.input)).toContain('YWJj')
}, 16_000)

test('early Windows helper exit reports the stage and code without echoing stderr', async () => {
  const script = "console.error('private startup details'); process.exit(7)"
  await expect(openNative('windows', process.execPath, ['--no-env-file', '-e', script], 'fixture', () => {}))
    .rejects.toThrow(/^Windows desktop helper exited before ready \(exit 7\)\. Check Windows PowerShell 5\.1 and Add-Type access\.$/)
})

test('Accounts IPC gates key changes and capture and never sends secrets back', async () => {
  let saved = ''
  const signal = AbortSignal.timeout(4500)
  const child = spawnPill(process.execPath, ['--no-env-file', '-e', `
    process.on('disconnect', () => process.exit(0))
    setTimeout(() => process.exit(1), 3000)
    const act = action => process.send({ action })
    const key = value => process.send({ account: 'save-key', value })
    let step = 0
    process.on('message', m => {
      if (JSON.stringify(m).includes('private')) process.exit(2)
      const { accounts, showAccounts, state, capture, command, id } = m
      if (command) process.send({ id, ok: true })
      if (step === 0 && accounts && !accounts.loading) {
        step++
        key('private-ignored')
        act('accounts-open')
      } else if (step === 1 && showAccounts) {
        step++
        key('private-stored')
      } else if (step === 2 && accounts?.key === 'stored' && !accounts.saving) {
        if (accounts.voice) process.exit(3)
        step++
        process.send({ account: 'voice-on' })
      } else if (step === 3 && state?.shortcut) {
        step++
        act('down')
        act('edit')
        act('resume')
        act('accounts-close')
        act('down')
      } else if (step === 4 && capture === 'start') {
        step++
        act('accounts-open')
      } else if (step === 5 && capture === 'cancel') {
        step++
      } else if (step === 6 && showAccounts) {
        step++
        process.send({ account: 'remove-key' })
      } else if (step === 7 && accounts?.key === 'none' && !accounts.saving && !accounts.voice) {
        step++
        act('accounts-close')
        act('down')
        act('edit')
      } else if (step === 8 && state?.editing && !state.shortcut) act('quit')
      else if (capture === 'start' || command === 'focus' && step !== 8) process.exit(4)
    })
    act('ready')
  `])
  const writes: string[] = []
  const log = await createDiagnostics('windows', tempDir())
  await connect(child, () => { throw Error('Unexpected stream') }, signal, 'F8',
    () => { throw Error('Unexpected request') },
    changed => new Accounts({ signal, voice: false, apiKey: 'private-api' }, changed, {
      account: async () => { throw Error('Unexpected login') },
      secrets: {
        get: async () => null,
        async set({ value }) { writes.push(value); saved = value },
        async delete() { saved = ''; return true }
      }
    }), 0, log)
  await log.flush()
  const savedLog = await Bun.file(join(log.directory, 'events.jsonl')).text()
  expect(savedLog).toContain('entry.cancel')
  expect(savedLog).not.toContain('private')
  expect(child.exitCode).toBe(0)
  expect(writes).toEqual(['private-stored'])
  expect(saved).toBe('')
})
