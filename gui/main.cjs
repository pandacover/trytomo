const { app, BrowserWindow, ipcMain, Menu, screen, powerMonitor } = require('electron')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const microphone = require('./audio.cjs')
const { createInterface } = require('node:readline')
const { setTimeout: delay } = require('node:timers/promises')
const bounds = require('./bounds.cjs')

const mac = process.platform === 'darwin'
const shortcut = process.argv.at(-1)
let pill, overlay, helper, audio, state, inset = 0, id = 0, quitting = false
let size = { width: 600, height: 100 }
const pending = new Map()
const send = message => { if (!quitting && process.connected) process.send(message) }
function act(action, text) {
  send({ action, text })
  audio?.edge(action)
}

function shutdown(message) {
  if (quitting) return
  quitting = true
  audio?.edge('quit')
  helper?.stdin.end()
  const exit = () => app.exit(message ? 1 : 0)
  if (process.connected) process.send({ action: 'quit', text: message }, exit)
  else exit()
}
const failed = () => shutdown('Pill window or shortcut helper unavailable. Check native setup and restart.')
process.on('disconnect', () => shutdown())
process.on('error', failed)
process.on('uncaughtException', failed)
process.on('unhandledRejection', failed)
app.on('before-quit', () => shutdown())
app.on('render-process-gone', failed)
app.on('child-process-gone', (_, details) => { if (details.reason !== 'clean-exit') failed() })
app.setName('Tomo')
if (mac) app.setActivationPolicy('accessory')

function layout() {
  if (!pill || !overlay || quitting) return
  const rects = bounds(screen.getPrimaryDisplay(), inset, size)
  pill.setBounds(rects.pill)
  overlay.setBounds(rects.overlay)
}

function surface(name) {
  const win = new BrowserWindow({
    show: false, frame: false, transparent: true, hasShadow: false, resizable: false,
    skipTaskbar: true, focusable: false, acceptFirstMouse: true, fullscreenable: false,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      preload: join(__dirname, 'preload.cjs'), additionalArguments: ['--' + name],
      partition: 'tomo-pill', devTools: false, spellcheck: false
    }
  })
  win.setAlwaysOnTop(true, 'floating')
  if (mac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  if (name === 'overlay') win.setIgnoreMouseEvents(true)
  win.setContentProtection(true)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_, __, callback) => callback(false))
  win.on('unresponsive', failed)
  win.on('closed', () => shutdown())
  return win
}

function native(command) {
  return new Promise(resolve => {
    const key = ++id
    const timer = setTimeout(() => { pending.delete(key); resolve(false) }, 2000)
    pending.set(key, ok => { clearTimeout(timer); pending.delete(key); resolve(ok) })
    helper.stdin.write(JSON.stringify({ command, id: key }) + '\n')
  })
}

let editing = false
let reviewVoice = false
async function windowCommand(command) {
  if (command === 'focus' || command === 'review') {
    if (!await native(command === 'review' ? 'review' : 'remember')) return false
    editing = true
    pill.setFocusable(true)
    pill.show()
    if (mac) app.focus({ steal: true })
    pill.focus()
    for (let i = 0; i < 20 && !pill.isFocused(); i++) await delay(20)
    return pill.isFocused()
  }
  if (command === 'restore') {
    if (!editing) return false
    editing = false
    let ok = await native('restore')
    pill.blur()
    pill.setFocusable(false)
    if (!mac && !ok) ok = await native('restore')
    return ok
  }
  if (command === 'confirm') return !editing && !pill.isFocused() && native('confirm')
  if (command === 'check') {
    // Enter, mouse-up and their native release notifications may follow submit.
    for (let i = 0; i < 20; i++) {
      if (!editing && !pill.isFocused() && await native('check')) return true
      await delay(25)
    }
    return false
  }
  return command === 'done' && native('done')
}

let hideOverlay
let queue = Promise.resolve()
process.on('message', message => {
  if (quitting) return
  if (message.capture) {
    audio.command(message.capture, message.token)
  } else if (message.command) {
    if (message.command === 'done') audio?.edge('done')
    queue = queue.then(async () => send({ id: message.id, ok: await windowCommand(message.command) }))
  } else {
    state = message.state
    clearTimeout(hideOverlay)
    if (state.question || state.transcript || state.error || state.reply) {
      if (!overlay.isVisible()) overlay.showInactive()
    } else if (overlay.isVisible()) hideOverlay = setTimeout(() => overlay.hide(), 230)
    for (const win of [pill, overlay]) win.webContents.send('state', state)
  }
})

async function start() {
  Menu.setApplicationMenu(null)
  pill = surface('pill')
  overlay = surface('overlay')
  if (shortcut === 'chord' || shortcut === 'f8') {
    audio = microphone(pill.webContents, send, pathToFileURL(join(__dirname, 'index.html')).href)
    ipcMain.on('audio', audio.receive)
  }
  layout()
  for (const name of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(name, layout)
  for (const name of ['suspend', 'lock-screen']) powerMonitor.on(name, () => act('pause'))
  pill.on('blur', () => { if (editing) act('cancel') })
  ipcMain.on('action', (event, action, text) => {
    if (event.sender !== pill.webContents) return
    if (action === 'quit') return shutdown()
    if (action === 'draft' || action === 'submit') {
      if (typeof text === 'string') act(action, text)
    } else if (['edit', 'cancel', 'stop', 'pause', 'resume'].includes(action)) act(action)
  })
  ipcMain.on('size', (event, width, height) => {
    if (event.sender !== pill.webContents || !Number.isFinite(width) || !Number.isFinite(height)) return
    size = { width: Math.min(600, Math.max(1, Math.ceil(width))), height: Math.min(180, Math.max(1, Math.ceil(height))) }
    layout()
  })
  pill.webContents.on('context-menu', () => Menu.buildFromTemplate([
    { label: state?.shortcut ? 'Hold ' + state.shortcut + ' to speak' : 'Click to type', enabled: false },
    { label: 'Review voice before sending', type: 'checkbox', visible: !!state?.shortcut, checked: reviewVoice,
      click(item) {
        reviewVoice = item.checked
        act(reviewVoice ? 'review-on' : 'review-off')
      } },
    { label: 'Pause', enabled: !!state?.active, click: () => act('pause') },
    { label: 'Stop', click: () => act('stop') }, { type: 'separator' },
    { label: 'Quit Tomo', click: () => shutdown() }
  ]).popup({ window: pill }))
  await Promise.all([pill, overlay].map(win => win.loadFile(join(__dirname, 'index.html'))))
  helper = require(mac ? './mac.cjs' : './windows.cjs')(shortcut)
  let ready = false
  const helperFailed = reason => shutdown(ready
    ? `${mac ? 'Mac' : 'Windows'} pill shortcut helper stopped (${reason}). Restart Tomo.`
    : mac ? 'Pill helper failed. Check Xcode Command Line Tools and shortcut permissions.'
    : `Windows pill shortcut helper failed before ready (${reason}). Check PowerShell 5.1 and Add-Type access.`)
  helper.on('error', () => helperFailed('process error')).on('close', code => helperFailed('exit ' + code))
  helper.stdin.on('error', () => helperFailed('pipe error'))
  helper.stderr.resume()
  createInterface({ input: helper.stdout }).on('line', line => {
    const message = JSON.parse(line)
    if (message.id) return pending.get(message.id)?.(message.ok === true)
    if (message.event === 'error') return shutdown(message.message)
    if (message.event === 'ready' || message.event === 'inset') {
      inset = message.inset
      layout()
      if (message.event === 'ready') {
        ready = true
        pill.showInactive()
        act('ready')
      }
    } else if (message.event === 'cancel') {
      // A late cancellation of a rejected shortcut must not discard typed text.
      audio?.edge('cancel')
      send({ action: 'cancel-voice' })
    } else act(message.event, message.shortcut)
  })
}
if (process.connected) app.whenReady().then(start)
else app.exit(1)
