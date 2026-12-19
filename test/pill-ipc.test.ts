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
      setWindowOpenHandler() {},
      send(channel: string, value: { resumeId?: number }) {
        if (channel === 'state') this.resumeId = value.resumeId
      },
      session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }
    })
    constructor() { super(); windows.push(this) }
    setBounds({ width, height }: { width: number, height: number }) { this.sizes.push([width, height]) }
    isVisible() { return this.visible }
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
  type Item = { label: string, enabled?: boolean, click(): void }
  let menu: Item[] = []
  const electron = {
    BrowserWindow, ipcMain: new EventEmitter(), powerMonitor: new EventEmitter(),
    app: Object.assign(new EventEmitter(), { setName() {}, async whenReady() {} }),
    screen: Object.assign(new EventEmitter(), { getPrimaryDisplay: () => ({ bounds, workArea: bounds }) }),
    Menu: { setApplicationMenu() {}, buildFromTemplate(items: Item[]) { menu = items; return { popup() {} } } }
  }
  const helper = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough()
  })
  const actions: string[] = []
  const host = Object.assign(new EventEmitter(), {
    connected: true, argv: ['off'], send({ action }: { action: string }) { actions.push(action) }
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
  return { pill, overlay, show, item, actions, host, timers, windows, ipcMain: electron.ipcMain }
}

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
async function fixture(script: string, recognize?: Recognize) {
  const child = spawnPill(process.execPath, ['--no-env-file', '-e', `
    process.on('disconnect', () => process.exit(0))
    setTimeout(() => process.exit(1), 3000)
    ${script}
  `])
  await connect(child, recognize, new AbortController().signal, recognize ? 'F8' : '',
    () => { throw new Error('Unexpected task') })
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

test('an early quit cannot be mistaken for a successful launch', async () => {
  await expect(fixture("process.send({ action: 'quit' })")).rejects.toThrow('closed before startup completed')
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
