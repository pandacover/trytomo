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
const pending = new Map()
const send = message => { if (!quitting && process.connected) process.send(message) }
function act(action, text) {
  send({ action, text })
  audio?.edge(action)
}

function pause(origin) {
  send({ action: 'pause', origin })
  audio?.edge('pause')
}

function shutdown(message, helperClosed = false) {
  if (quitting) return
  quitting = true
  audio?.edge('quit')
  // Electron exits after handing off the quit message. We cannot observe
  // the shortcut helper receiving EOF once this process has gone away.
  const shortcutHelper = !helper?.pid ? 'not_started' : helperClosed ? 'closed'
    : helper.exitCode != null || helper.signalCode != null ? 'exited' : 'stdin_end_requested'
  helper?.stdin.end()
  const exit = () => app.exit(message ? 1 : 0)
  if (process.connected) process.send({ action: 'quit', text: message, shortcutHelper }, exit)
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
  // Keep each mode's hit area stable across phase and audio updates.
  const size = state?.editing ? { width: 518, height: 58 }
    : state?.handsFree ? { width: 280, height: 46 } : { width: 70, height: 46 }
  const rects = bounds(screen.getPrimaryDisplay(), inset, size)
  pill.setBounds(rects.pill)
  overlay.setBounds(rects.overlay)
}

function protect(win) {
  win.setContentProtection(true)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_, __, callback) => callback(false))
  win.webContents.session.setPermissionCheckHandler(() => false)
  win.on('unresponsive', failed)
}

function from(event, win, file) {
  return win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame?.url === pathToFileURL(join(__dirname, file)).href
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
  protect(win)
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

let accounts, settings, nextResumeId = 0

function canListen(shown) {
  return !settings && !reviewVoice && shown?.shortcut && shown.canListen && audio.available
}

function endListening() {
  if (state?.handsFree && audio.handsFree) act('end-listening')
}

// Keep consent in a native menu. The renderer may end a session, but
// cannot grant access, and a dialog would steal focus from the target app.
function listeningMenu(shown) {
  if (shown?.handsFree) return { label: 'End listening', click: endListening }
  const local = accounts?.backend === 'moonshine'
  return {
    label: reviewVoice ? 'Hands-free requires review off' : 'Hands-free',
    visible: !!shown?.shortcut, enabled: !!canListen(shown),
    submenu: [
      { label: local ? 'Moonshine keeps mic audio on this device' : 'Streams mic audio to ElevenLabs until ended', enabled: false },
      { label: local ? 'The mic stays on until you end listening' : 'Separate charges may apply, even during silence', enabled: false },
      { label: 'Recognized instructions go to OpenAI automatically', enabled: false },
      ...(shown?.captureContent ? [
        { label: 'Local logs save voice instructions and screenshots until deleted', enabled: false }
      ] : []),
      ...(shown?.screenSampling ? [
        { label: 'Tomo checks the screen while deciding and may send updates to OpenAI', enabled: false },
        { label: 'End mic stops audio. Pause or Stop ends screen checks.', enabled: false }
      ] : []),
      { label: local ? 'Use Pause if “stop” is missed. End mic closes the mic.' : 'Say “stop” to pause or click End mic to stop listening', enabled: false },
      { type: 'separator' },
      { label: 'Start listening', click() {
        if (shown === state && canListen(shown)) act('listen')
      } }
    ]
  }
}

// Bind both Resume controls to the exact state shown. A mouse press or
// an open menu can outlive a pause, even through another takeover.
function resume(resumeId) {
  if (!resumeId || resumeId !== state?.resumeId || settings) return
  delete state.resumeId
  act('resume')
}

function revealAccounts() {
  // An open settings window blocks capture even when it is minimized.
  // focus() alone can leave it invisible.
  if (settings.isMinimized()) settings.restore()
  settings.show()
  if (mac) app.focus({ steal: true })
  settings.moveTop()
  settings.focus()
}

function requestAccounts() {
  if (settings) return revealAccounts()
  audio.edge('cancel')
  send({ action: 'accounts-open' })
}

// The host grants this only once the desktop attempt has closed. Use a
// separate in-memory session with no microphone or task capability.
async function showAccounts() {
  if (quitting || settings) return
  clearTimeout(hideOverlay)
  hideOverlay = undefined
  overlay.hide()
  overlay.webContents.send('state', {})
  const win = settings = new BrowserWindow({
    show: false, title: 'Accounts', useContentSize: true, width: 460, height: 560,
    resizable: false, fullscreenable: false, backgroundColor: '#f7f6f2',
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: join(__dirname, 'accounts-preload.cjs'), partition: 'tomo-accounts',
      devTools: false, spellcheck: false
    }
  })
  if (state?.resumeId) {
    delete state.resumeId
    pill.webContents.send('state', state)
  }
  protect(win)
  win.webContents.on('context-menu', (_, params) => {
    if (params.isEditable) Menu.buildFromTemplate([{ role: 'paste' }]).popup({ window: win })
  })
  win.on('closed', () => {
    settings = undefined
    send({ action: 'accounts-close' })
  })
  await win.loadFile(join(__dirname, 'accounts.html'))
  if (quitting || win !== settings) return
  win.webContents.send('accounts', accounts)
  revealAccounts()
}

let hideOverlay
let queue = Promise.resolve()
process.on('message', message => {
  if (quitting) return
  if (message.accounts) {
    accounts = message.accounts
    settings?.webContents.send('accounts', accounts)
  } else if (message.showAccounts) {
    queue = queue.then(showAccounts)
  } else if (message.capture) {
    audio.command(message.capture, message.token)
  } else if (message.command) {
    if (message.command === 'done') audio?.edge('done')
    queue = queue.then(async () => send({ id: message.id, ok: await windowCommand(message.command) }))
  } else {
    if (!!state?.shortcut !== !!message.state.shortcut) {
      const enable = !!message.state.shortcut
      if (!enable) audio.edge('cancel')
      queue = queue.then(async () => {
        if (!await native(enable ? 'voice-on' : 'voice-off')) {
          if (enable) send({ action: 'shortcut-error' })
          else failed()
        }
      })
    }
    const prior = state
    state = message.state
    if (prior?.questionVersion && prior.questionVersion !== state.questionVersion)
      pill.webContents.send('question-version', 0)
    reviewVoice = state.reviewVoice ?? reviewVoice
    // Cover preflight and helper startup before the desktop has its own monitor.
    const watch = !!(state.handsFree && state.busy)
    if (watch !== !!(prior?.handsFree && prior.busy)) {
      // Queue the target check behind this acknowledgement so an unavailable
      // monitor pauses the host before the check can authorize work.
      queue = queue.then(async () => {
        const ok = await native(watch ? 'watch-mouse' : 'unwatch-mouse')
        if (watch && !ok && state.handsFree && state.busy) pause('monitor')
      })
    }
    if (!settings && !state.editing && !state.busy && ['paused', 'takeover'].includes(state.phase)) {
      // Live microphone updates must not invalidate a press on the same pause.
      state.resumeId = state.handsFree && prior?.handsFree && prior.phase === state.phase && !prior.busy
        ? prior.resumeId : ++nextResumeId
    }
    if (!!prior?.editing !== !!state.editing || !!prior?.handsFree !== !!state.handsFree) layout()
    pill.webContents.send('state', state)
    if (!settings && (state.question || state.transcript || state.error || state.reply)) {
      clearTimeout(hideOverlay)
      hideOverlay = undefined
      if (!overlay.isVisible()) overlay.showInactive()
    } else {
      // Start the fade once. Repeated empty updates must not postpone hiding.
      if (!overlay.isVisible() || hideOverlay) return
      hideOverlay = setTimeout(() => {
        hideOverlay = undefined
        overlay.hide()
      }, 230)
    }
    overlay.webContents.send('state', state)
  }
})

async function start() {
  // macOS routes standard text editing shortcuts through the application menu.
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null)
  pill = surface('pill')
  overlay = surface('overlay')
  audio = microphone(pill.webContents, send, pathToFileURL(join(__dirname, 'index.html')).href)
  ipcMain.on('audio', audio.receive)
  ipcMain.on('account', (event, account, value) => {
    if (!from(event, settings, 'accounts.html')) return
    if (account === 'close') return settings.close()
    if (account === 'save-key' && typeof value === 'string') send({ account, value })
    else if (['sign-in', 'cancel-login', 'remove-key', 'voice-on', 'voice-off'].includes(account)) send({ account })
  })
  layout()
  for (const name of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(name, layout)
  for (const name of ['suspend', 'lock-screen']) powerMonitor.on(name, () => pause(name))
  pill.on('blur', () => { if (editing) act('cancel') })
  ipcMain.on('action', (event, action, text) => {
    if (action === 'question-shown') {
      if (from(event, overlay, 'index.html') && !settings && overlay.isVisible() &&
          state?.handsFree && state.questionVersion && state.questionVersion === text)
        pill.webContents.send('question-version', text)
      return
    }
    if (!from(event, pill, 'index.html')) return
    if (settings && action !== 'stop') return revealAccounts()
    if (action === 'end-listening') return endListening()
    if (action === 'resume') return resume(text)
    if (action === 'quit') return shutdown()
    if (action === 'draft' || action === 'submit') {
      if (typeof text === 'string') act(action, text)
    } else if (['edit', 'cancel', 'stop'].includes(action)) act(action)
  })
  pill.webContents.on('context-menu', () => {
    const shown = state
    const local = accounts?.backend === 'moonshine'
    const hint = settings ? 'Close Accounts to use Tomo'
      : shown?.handsFree ? (local ? 'Listening · Moonshine on device' : 'Listening · Say “stop” to pause')
      : shown?.shortcut ? (local ? 'Moonshine · Hold ' : 'Hold ') + shown.shortcut + ' to speak' : 'Click to type'
    Menu.buildFromTemplate([
      { label: 'Accounts…', click: requestAccounts },
      { type: 'separator' },
      { label: hint, enabled: false },
      listeningMenu(shown),
      { label: 'Review voice before sending', type: 'checkbox', visible: !!shown?.shortcut, checked: reviewVoice,
        enabled: !shown?.handsFree,
        click(item) {
          reviewVoice = item.checked
          act(reviewVoice ? 'review-on' : 'review-off')
        } },
      { label: 'Pause', enabled: !!shown?.handsFree || ['thinking', 'working', 'waiting'].includes(shown?.phase), click: () => act('pause') },
      { label: 'Resume', enabled: !!shown?.resumeId, click: () => resume(shown?.resumeId) },
      { label: 'Stop', click: () => act('stop') }, { type: 'separator' },
      { label: 'Quit Tomo', click: () => shutdown() }
    ]).popup({ window: pill })
  })
  await Promise.all([pill, overlay].map(win => win.loadFile(join(__dirname, 'index.html'))))
  helper = require(mac ? './mac.cjs' : './windows.cjs')(shortcut)
  let ready = false
  const helperFailed = (reason, closed) => shutdown(ready
    ? `${mac ? 'Mac' : 'Windows'} pill shortcut helper stopped (${reason}). Restart Tomo.`
    : mac ? 'Pill helper failed. Check Xcode Command Line Tools and shortcut permissions.'
    : `Windows pill shortcut helper failed before ready (${reason}). Check PowerShell 5.1 and Add-Type access.`, closed)
  helper.on('error', () => helperFailed('process error')).on('close', code => helperFailed('exit ' + code, true))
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
    } else if (message.event === 'mouse') {
      if (state?.handsFree && state.busy) pause('mouse')
    } else if (audio.handsFree && ['down', 'up', 'clear', 'cancel'].includes(message.event)) {
      // A stray hold must not release or replace an open hands-free mic.
      if (message.event === 'down') void native('done')
    } else if (message.event === 'down' && (settings || !state?.shortcut)) {
      void native('done')
    } else if (message.event === 'cancel') {
      // A late cancellation of a rejected shortcut must not discard typed text.
      audio?.edge('cancel')
      send({ action: 'cancel-voice' })
    } else act(message.event, message.shortcut)
  })
}
if (process.connected) app.whenReady().then(start)
else app.exit(1)
