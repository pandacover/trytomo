import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { Accounts, type AccountOptions } from './accounts'
import { appIndex, discoverTargets, launchApp } from './apps'
import { createDiagnostics, type Diagnostics, type SessionQuit } from '../computer/diagnostics'
import { handsFreeDefaults } from '../computer/run'
import { openMac } from '../computer/macos'
import { openWindows } from '../computer/windows'
import { Pill, type PillPorts } from './controller'
import { parseKeyterms, Scribe } from './scribe'
import { checkMoonshine, moonshine } from './moonshine'
import { Voice, type Recognize, type VoiceBackend } from './voice'

const gui = resolve(import.meta.dir, '../../../gui')
const help = `Usage: bun run pill (--look | --allow) [--voice] [--voice-backend elevenlabs|moonshine]
                  [--index-apps | --no-index-apps] [--early-launch] [--shortcut chord|f8]
                  [--api-key] [--no-diagnostics]
Run on native Windows or macOS. Use a disposable primary desktop.
--look permits screenshots and field checks for this session. --allow also permits input
in ANY focused app. Submitted text, screenshots and results can go to OpenAI.
Local diagnostics save submitted voice instructions and screenshots, even in minimal mode.
Local replay includes pointer paths and timing. Logs may include replies. Files are unencrypted and kept until deleted.
Pass --no-diagnostics to disable logging for this launch.
Right-click the logo to sign in and enable voice in Accounts, or opt in with --voice.
ElevenLabs (default) streams audio with a saved key or ELEVENLABS_API_KEY. Usage
may be billed. TOMO_VOICE_KEYTERMS adds comma-separated hints at extra cost there.
--voice-backend moonshine uses local English transcription with review on by default.
Moonshine indexes local app names by default. With --allow, exact launch commands
open indexed apps directly on submission, including typed and confirmed commands.
--no-index-apps disables this vocabulary and direct launch.
--early-launch allows hands-free launches during speech with indexing enabled.
This can open an app before you correct or cancel. Requires Moonshine and --allow.
Run scripts/moonshine/setup.py first. Selecting a backend alone leaves voice off.
Hands-free includes silence and submits recognized turns automatically.
Hands-free defaults to minimal mode. Set TOMO_DESKTOP_MODE=planned for a plan.
By default, hands-free decisions sample the screen and can send a fresh view on change.
Set TOMO_CONTINUOUS_OBSERVATION=0 to disable sampling. Set TOMO_CONCURRENT=0
to disable replacement on a spare connection or TOMO_WS_RECONNECT_IDLE=0
to disable reconnection after idle disconnects.
Right-click for voice review or Quit, or press Ctrl+C here. See README for setup.`

// Windows Electron can print a blank line before main runs and expose stdin
// as an already-ended stream. Keep both directions on Node's JSON IPC channel.
export function spawnPill(command: string, args: string[]) {
  const env = { ...process.env }
  delete env.OPENAI_API_KEY
  delete env.ELEVENLABS_API_KEY
  delete env.TOMO_VOICE_KEYTERMS
  // Hiding the GUI process sets SW_HIDE on Windows. The nonactivating mark
  // can still appear while the first Accounts window opens invisibly.
  return spawn(command, args, {
    env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'json', windowsHide: false
  })
}

const token = z.int().positive()
const response = z.union([
  z.strictObject({ id: token, ok: z.boolean() }),
  z.strictObject({ action: z.enum(['ready', 'up', 'clear', 'edit', 'cancel', 'cancel-voice',
    'review-on', 'review-off', 'listen', 'end-listening', 'resume', 'stop']) }),
  z.strictObject({ action: z.literal('pause'), origin: z.enum(['mouse', 'monitor', 'suspend', 'lock-screen']).optional() }),
  z.strictObject({ action: z.literal('down'), text: z.string().optional() }),
  z.strictObject({ action: z.literal('quit'), text: z.string().optional(),
    shortcutHelper: z.enum(['not_started', 'stdin_end_requested', 'exited', 'closed']).optional() }),
  z.strictObject({ action: z.enum(['draft', 'submit']), text: z.string() }),
  z.strictObject({ action: z.enum(['accounts-open', 'accounts-close', 'shortcut-error']) }),
  z.strictObject({ account: z.enum(['sign-in', 'cancel-login', 'remove-key', 'voice-on', 'voice-off']) }),
  z.strictObject({ account: z.literal('save-key'), value: z.string() }),
  z.strictObject({ action: z.literal('pcm'), token, data: z.string(), questionVersion: z.int().nonnegative().optional() }),
  z.strictObject({ action: z.literal('drained'), token }),
  z.strictObject({ action: z.literal('mic-error'), token, text: z.string() })
])

export function voiceBackend(name = 'elevenlabs'): VoiceBackend {
  if (name !== 'elevenlabs' && name !== 'moonshine') throw new Error('Choose --voice-backend elevenlabs or moonshine.')
  return name
}

export function recognizer(backend: VoiceBackend, keyterms: string[], key: () => string | undefined,
  apps: readonly string[] = [], earlyLaunch = false): Recognize {
  if (backend === 'moonshine') return moonshine(keyterms, { apps, earlyLaunch })
  // Read the current key on the first frame of each accepted capture.
  return (emit, continuous, onReady) => new Scribe(key()!, emit, { keyterms, continuous, onReady })
}

async function launch(options: AccountOptions, dir: string, input: boolean,
  electron: string, keyterms: string[], mode: string, indexApps: boolean, early: boolean, diagnostics?: Diagnostics) {
  const { signal } = options
  let accounts: Accounts
  const backend = options.backend ?? 'elevenlabs'
  const targets = indexApps && backend === 'moonshine' && !options.voiceError ? await discoverTargets() : []
  const apps = appIndex(targets.map(target => target.name))
  const direct = input && targets.length ? { targets, launch: launchApp, early } : undefined
  signal.throwIfAborted()
  if (indexApps && !apps.length) console.warn('No app names indexed. Using ordinary vocabulary.')
  if (direct) console.log(early ? 'Local launches enabled during speech.' : 'Local launches enabled on submission.')
  const recognize = recognizer(backend, keyterms, () => accounts.speechKey, apps, early)
  if (backend === 'moonshine' && !options.voiceError) {
    console.log('Checking Moonshine Tiny locally. No microphone access.')
    options.voiceError = await checkMoonshine(recognize)
    console.log(options.voiceError ?? 'Moonshine Tiny ready. Audio stays local. Review is on.')
  }
  signal.throwIfAborted()
  const mac = process.platform === 'darwin'
  const shortcut = mode === 'f8' ? 'F8' : mac ? 'Control + Option' : 'Ctrl + Alt'
  const window = spawnPill(electron, ['--user-data-dir=' + dir, gui, mode])
  process.env.TOMO_PILL_PID = String(window.pid)
  return connect(window, recognize, signal, shortcut, () => ({
    auth: accounts.auth!, model: process.env.TOMO_MODEL?.trim() || undefined, sessionsDir: dir,
    signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
    permissions: { screenshots: true, input },
    checkTarget: () => !signal.aborted,
    open: mac ? take => openMac(take, input) : openWindows
  }), changed => accounts = new Accounts(options, changed), keyterms.length, diagnostics, direct)
}

export async function connect(window: ChildProcess, recognize: Recognize | undefined,
  signal: AbortSignal, shortcut: string, request: PillPorts['request'],
  setup?: (changed: () => void) => Accounts, keyterms = 0, diagnostics?: Diagnostics, apps?: PillPorts['apps']) {
  let count = 0
  let ready = false
  let closed = false
  function write(message: object) {
    if (!closed && window.connected) window.send(message)
  }
  const pending = new Map<number, (ok: boolean) => void>()
  const done = Promise.withResolvers<void>()
  const voice = recognize && new Voice(recognize,
    (capture, token) => write({ capture, token }),
    (...args) => pill.speech(...args),
    (token, level) => pill.level(token, level),
    token => pill.recognitionReady(token))
  let settings = false
  const accounts = setup?.(publish)
  let authorized = false
  function publish() {
    if (!accounts || !ready) return
    // An expired sign-in invalidates pending entries as well as task history.
    if (authorized && !accounts.auth) pill.stop(accounts.status.error, 'account')
    authorized = !!accounts.auth
    write({ accounts: { ...accounts.status, shortcut, keyterms } })
    pill.setShortcut(accounts.auth && accounts.voiceEnabled ? shortcut : '')
  }
  async function openAccounts() {
    if (settings || !accounts) return
    settings = true
    // Wait for desktop teardown before exposing any credential entry.
    await pill.suspendForSettings()
    if (!ready) return
    publish()
    write({ showAccounts: true })
  }
  const pill: Pill = new Pill({
    backend: accounts?.status.backend,
    apps,
    shortcut: accounts ? '' : shortcut,
    diagnostics,
    request,
    audio(command, id) { voice?.command(command, id) },
    display(state) { if (ready) write({ state }) },
    window: commandWindow
  })
  function commandWindow(command: Parameters<PillPorts['window']>[0]) {
    if (!ready) return Promise.resolve(false)
    const id = ++count
    return new Promise<boolean>(resolve => {
      const timeout = setTimeout(() => { pending.delete(id); resolve(false) }, 5000)
      pending.set(id, ok => { clearTimeout(timeout); pending.delete(id); resolve(ok) })
      write({ id, command })
    })
  }
  function quit(source: SessionQuit['source'], message?: string, shortcutHelper?: SessionQuit['shortcutHelper']) {
    if (closed) return
    closed = true
    diagnostics?.recordInteraction({ event: 'session.quit', source, shortcutHelper })
    if (message) done.reject(new Error(message))
    else done.resolve()
    ready = false
    accounts?.cancel()
    pill.stop('', 'shutdown')
    for (const complete of pending.values()) complete(false)
  }
  if (signal.aborted) quit('signal')
  else signal.addEventListener('abort', () => quit('signal'), { once: true })
  window.on('error', () => quit('electron_error', ready ? 'Lost the Electron connection. Restart the pill.'
    : 'Electron failed to launch. Check the GUI installation and run bun gui/node_modules/electron/install.js.'))
  window.once('exit', code => diagnostics?.recordInteraction({ event: 'electron.exit', code }))
  window.once('close', code => {
    diagnostics?.recordInteraction({ event: 'electron.close', code })
    quit('electron_close', ready ? 'The pill exited unexpectedly. Restart the pill.'
      : `Electron exited before the pill was ready (exit ${code}). Check the GUI installation and native helper.`)
  })
  window.on('message', raw => {
    if (closed) return
    const parsed = response.safeParse(raw)
    if (!parsed.success) return quit('protocol', 'Invalid response from the pill. Check that the GUI and host versions match.')
    const message = parsed.data
    if ('action' in message && message.action === 'quit') {
      return quit('gui', message.text || (ready ? undefined : 'The pill closed before startup completed. Check the native helper.'),
        message.shortcutHelper)
    }
    if ('action' in message && message.action === 'ready') {
      if (ready) return quit('protocol', 'Unexpected second ready message from the pill.')
      ready = true
      diagnostics?.recordInteraction({ event: 'session.ready' })
      pill.render()
      console.log('Tomo ready. Click to type or right-click for Accounts, voice review and Quit.')
      publish()
      if (accounts) void accounts.init().then(() => {
        if (accounts.status.error) console.warn(accounts.status.error)
      }).catch(() => quit('accounts_error', 'Could not initialize Accounts.'))
      return
    }
    if (!ready) return quit('protocol', 'Unexpected message before the pill was ready. Check the GUI installation.')
    if ('id' in message) return pending.get(message.id)?.(message.ok)
    if ('account' in message) {
      if (!settings || !accounts) return
      return void accounts.action(message.account, 'value' in message ? message.value : undefined)
    }
    if (message.action === 'accounts-open') return void openAccounts()
    if (message.action === 'accounts-close') {
      settings = false
      accounts?.cancel()
      pill.render()
      return
    }
    if (message.action === 'shortcut-error') {
      diagnostics?.recordInteraction({ event: 'voice.unavailable' })
      if (!settings) console.warn('Voice shortcut unavailable. Check permissions in Accounts.')
      return void accounts?.action('shortcut-error')
    }
    if (settings && message.action !== 'stop' && message.action !== 'pause') {
      // A physical edge can race the settings window being shown.
      if (message.action === 'down') void commandWindow('done')
      return
    }
    if (accounts && !accounts.auth && ['edit', 'resume'].includes(message.action)) return void openAccounts()
    switch (message.action) {
      case 'pcm': return voice?.receive(message.action, message.token, message.data, message.questionVersion)
      case 'drained': return voice?.receive(message.action, message.token)
      case 'mic-error': return voice?.receive(message.action, message.token, message.text)
      case 'listen': if (voice) pill.listen(); return
      case 'end-listening': return pill.endListening()
      case 'down': return pill.begin(true, message.text)
      case 'up': return pill.release()
      case 'clear': return pill.keysClear()
      case 'edit': return pill.begin(false)
      case 'draft': return pill.draft(message.text)
      case 'submit': return pill.submit(message.text)
      case 'cancel': return pill.cancel()
      case 'cancel-voice': return pill.cancelVoice()
      case 'review-on': case 'review-off': return pill.reviewVoice(message.action === 'review-on')
      case 'pause': return pill.pause(message.origin)
      case 'resume': return void pill.resume()
      case 'stop': return pill.stop()
    }
  })
  try {
    const startup = setTimeout(() => {
      if (!ready) quit('startup_timeout', 'The pill did not start. Check the native helper and shortcut permissions.')
    }, 60_000)
    try { await done.promise } finally { clearTimeout(startup) }
  } finally {
    if (window.connected) window.disconnect()
    const running = () => window.exitCode === null && window.signalCode === null && !!window.pid
    const timeout = setTimeout(() => {
      // A slow desktop shutdown can outlast Electron.
      if (!running()) return
      const killRequested = window.kill()
      diagnostics?.recordInteraction({ event: 'electron.timeout', killRequested })
    }, 2500)
    await Promise.all([pill.close(), running() ? new Promise<void>(resolve => window.once('close', () => resolve())) : undefined])
    clearTimeout(timeout)
  }
}

export function parsePillArgs(args: string[]) {
  const { values } = parseArgs({ args, options: {
    'index-apps': { type: 'boolean' }, 'no-index-apps': { type: 'boolean' }, 'early-launch': { type: 'boolean' },
    'no-diagnostics': { type: 'boolean' }, help: { type: 'boolean' }, 'api-key': { type: 'boolean' }, look: { type: 'boolean' },
    'voice-backend': { type: 'string' }, allow: { type: 'boolean' }, voice: { type: 'boolean' }, shortcut: { type: 'string', default: 'chord' }
  } })
  if (values.help) return
  const backend = voiceBackend(values['voice-backend'])
  const early = !!values['early-launch']
  if (early && (!values.allow || backend !== 'moonshine')) throw new Error('--early-launch requires --allow and --voice-backend moonshine.')
  if (values['index-apps'] && backend !== 'moonshine') throw new Error('--index-apps requires --voice-backend moonshine.')
  if (values['no-index-apps'] && (values['index-apps'] || early))
    throw new Error('--no-index-apps conflicts with --index-apps and --early-launch.')
  if (values.look === values.allow || !['chord', 'f8'].includes(values.shortcut)) throw new Error(help)
  return { values, backend, early, indexApps: backend === 'moonshine' && !values['no-index-apps'] }
}

async function main() {
  const parsed = parsePillArgs(process.argv.slice(2))
  if (!parsed) return console.log(help)
  const { values, backend, early, indexApps } = parsed
  if (!['win32', 'darwin'].includes(process.platform)) throw new Error('Run the pill from native Windows or macOS. The terminal runner also supports WSL.')
  // Strip host secrets before spawning any helper, including the installer.
  const apiKey = values['api-key'] ? process.env.OPENAI_API_KEY?.trim() : undefined
  const speechKey = backend === 'elevenlabs' ? process.env.ELEVENLABS_API_KEY?.trim() : undefined
  delete process.env.OPENAI_API_KEY
  delete process.env.ELEVENLABS_API_KEY
  if (values['api-key'] && !apiKey) throw new Error('Set OPENAI_API_KEY or omit --api-key to use ChatGPT.')
  let keyterms: string[] = []
  let voiceError: string | undefined
  try { keyterms = parseKeyterms(process.env.TOMO_VOICE_KEYTERMS) }
  catch (error) { voiceError = (error as Error).message }
  delete process.env.TOMO_VOICE_KEYTERMS
  if (backend === 'elevenlabs' && keyterms.length) console.warn('Voice vocabulary enabled. ElevenLabs charges extra for keyterms.')
  let electron: string
  try { electron = require(join(gui, 'node_modules/electron')) }
  catch { throw new Error('Install the pill first with bun install --cwd gui --frozen-lockfile.') }
  console.log(help)
  const defaults = handsFreeDefaults()
  console.log(`Hands-free uses ${defaults.desktopMode} mode. Screen sampling during decisions is ${defaults.continuousObservation ? 'on' : 'off'}.`)
  if (defaults.concurrent)
    console.log('Concurrent replacement enabled. Discarded requests may still count toward usage.')
  const stop = new AbortController()
  const abort = () => stop.abort()
  process.on('SIGINT', abort)
  process.on('SIGTERM', abort)
  const dir = await mkdtemp(join(tmpdir(), 'tomo-pill-'))
  const desktop = process.platform === 'darwin' ? 'macos' : 'windows'
  const log = values['no-diagnostics'] ? undefined : await createDiagnostics(desktop, undefined, { captureContent: true }).catch(() => {
    console.warn('Cannot create the diagnostics directory. The pill will continue without logging.')
    return undefined
  })
  let outcome: 'closed' | 'failed' = 'failed'
  try {
    if (values['no-diagnostics']) console.log('Local diagnostics disabled for this launch.')
    if (log) {
      console.log(`Diagnostics saved in ${log.directory}`)
      log.recordInteraction({ event: 'session.start', client: 'pill', desktop, input: !!values.allow, captureContent: log.captureContent })
    }
    await launch({ backend, apiKey, speechKey, voiceError, voice: !!values.voice, signal: stop.signal },
      dir, !!values.allow, electron, keyterms, values.shortcut, indexApps, early, log)
    outcome = 'closed'
  } finally {
    abort()
    log?.recordInteraction({ event: 'session.end', outcome })
    await log?.flush()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

if (import.meta.main) main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Unable to start Tomo.')
  process.exitCode = 1
})
