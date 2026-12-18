import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { computerAccount, ensureLogin, type ComputerAuth } from '../computer/auth'
import { openMac } from '../computer/macos'
import { openWindows } from '../computer/windows'
import { Pill, type PillPorts } from './controller'
import { Scribe } from './scribe'
import { Voice, type Recognize } from './voice'

const gui = resolve(import.meta.dir, '../../../gui')
const help = `Usage: bun run pill (--look | --allow) [--voice] [--shortcut chord|f8] [--api-key]
Run on native Windows or macOS. Use a disposable primary desktop.
--look permits screenshots and field checks for this session. --allow also permits input
in ANY focused app. Instructions, final transcripts, screenshots and results go to OpenAI.
--voice streams push-to-talk audio to ElevenLabs (usage may be billed). Set ELEVENLABS_API_KEY
in the host environment. Without both, only typing is enabled.
Right-click to quit, or press Ctrl+C here. See README for optional dependencies.`

function child(command: string, args: string[]) {
  const env = { ...process.env }
  delete env.OPENAI_API_KEY
  delete env.ELEVENLABS_API_KEY
  const p = spawn(command, args, { env, stdio: 'pipe', windowsHide: true })
  p.stderr.resume()
  p.stdin.on('error', () => p.kill())
  return p
}

function write(p: ChildProcessWithoutNullStreams, message: object) {
  if (p.stdin.writable) p.stdin.write(JSON.stringify(message) + '\n')
}

async function launch(auth: ComputerAuth, signal: AbortSignal, dir: string, input: boolean,
  electron: string, speechKey: string | undefined, mode: string) {
  const recognize: Recognize | undefined = speechKey ? emit => new Scribe(speechKey, emit) : undefined
  signal.throwIfAborted()
  const mac = process.platform === 'darwin'
  const shortcut = !recognize ? '' : mode === 'f8' ? 'F8' : mac ? 'Control + Option' : 'Ctrl + Alt'
  const window = child(electron, ['--user-data-dir=' + dir, gui, recognize ? mode : 'off'])
  process.env.TOMO_PILL_PID = String(window.pid)
  return connect(window, recognize, signal, shortcut, () => ({
    auth, model: process.env.TOMO_MODEL?.trim() || undefined, sessionsDir: dir,
    signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
    permissions: { screenshots: true, input },
    checkTarget: () => !signal.aborted,
    open: mac ? take => openMac(take, input) : openWindows
  }))
}

export async function connect(window: ChildProcessWithoutNullStreams, recognize: Recognize | undefined,
  signal: AbortSignal, shortcut: string, request: PillPorts['request']) {
  let count = 0
  let ready = false
  const pending = new Map<number, (ok: boolean) => void>()
  const done = Promise.withResolvers<void>()
  const voice = recognize && new Voice(recognize,
    (capture, token) => write(window, { capture, token }),
    (token, kind, text) => pill.speech(token, kind, text),
    (token, level) => pill.level(token, level))
  const pill: Pill = new Pill({
    shortcut,
    request,
    audio(command, id) { voice?.command(command, id) },
    display(state) { if (ready) write(window, { state }) },
    window(command) {
      if (!ready) return Promise.resolve(false)
      const id = ++count
      return new Promise<boolean>(resolve => {
        const timeout = setTimeout(() => { pending.delete(id); resolve(false) }, 5000)
        pending.set(id, ok => { clearTimeout(timeout); pending.delete(id); resolve(ok) })
        write(window, { id, command })
      })
    }
  })
  function quit(message?: string) {
    if (message) done.reject(new Error(message))
    else done.resolve()
    ready = false
    pill.stop()
    for (const complete of pending.values()) complete(false)
  }
  if (signal.aborted) quit()
  else signal.addEventListener('abort', () => quit(), { once: true })
  window.on('error', () => quit('Electron failed to launch. Install the GUI dependencies.'))
  window.on('close', () => quit('The pill exited. Check the native helper and shortcut permissions.'))
  createInterface({ input: window.stdout }).on('line', line => {
    try {
      const { id, ok, action, text, token, data } = JSON.parse(line)
      if (id) return pending.get(id)?.(ok === true)
      if (action === 'quit') return quit(text)
      if (action === 'ready') {
        ready = true
        pill.render()
        console.log('Tomo ready. Click to type.' + (shortcut ? ' Hold ' + shortcut + ' to speak.' : '') + ' Right-click to quit.')
        return
      }
      if (!ready) return
      switch (action) {
        case 'pcm': case 'drained': case 'mic-error':
          return voice?.receive(action, token, action === 'pcm' ? data : text)
        case 'down': return pill.begin(true, text)
        case 'up': return pill.release()
        case 'clear': return pill.keysClear()
        case 'edit': return pill.begin(false)
        case 'draft': return pill.draft(text)
        case 'submit': return pill.submit(text)
        case 'cancel': return pill.cancel()
        case 'pause': return pill.pause()
        case 'resume': return void pill.resume()
        case 'stop': return pill.stop()
      }
    } catch { quit('Invalid response from the pill.') }
  })
  try {
    const startup = setTimeout(() => { if (!ready) quit('The pill did not start. Check the native helper and shortcut permissions.') }, 60_000)
    try { await done.promise } finally { clearTimeout(startup) }
  } finally {
    window.stdin.end()
    const timeout = setTimeout(() => window.kill(), 2500)
    await Promise.all([pill.close(), window.exitCode !== null || window.signalCode !== null || !window.pid
      ? undefined : new Promise<void>(resolve => window.once('close', () => resolve()))])
    clearTimeout(timeout)
  }
}

async function main() {
  const { values } = parseArgs({ args: process.argv.slice(2), options: {
    help: { type: 'boolean' }, 'api-key': { type: 'boolean' }, look: { type: 'boolean' },
    allow: { type: 'boolean' }, voice: { type: 'boolean' }, shortcut: { type: 'string', default: 'chord' }
  } })
  if (values.help) return console.log(help)
  if (values.look === values.allow || !['chord', 'f8'].includes(values.shortcut)) throw new Error(help)
  if (!['win32', 'darwin'].includes(process.platform)) throw new Error('Run the pill from native Windows or macOS. The terminal runner also supports WSL.')
  // Only the Bun host holds this credential. Remove it before auth or any
  // helper (including Electron's installer) can inherit the environment.
  const speechKey = values.voice ? process.env.ELEVENLABS_API_KEY?.trim() : undefined
  delete process.env.ELEVENLABS_API_KEY
  if (values.voice && !speechKey) console.warn('ELEVENLABS_API_KEY is missing. Voice is off. Click the pill to type.')
  let electron: string
  try { electron = require(join(gui, 'node_modules/electron')) }
  catch { throw new Error('Install the pill first with bun install --cwd gui --frozen-lockfile.') }
  console.log(help)
  const stop = new AbortController()
  const abort = () => stop.abort()
  process.on('SIGINT', abort)
  process.on('SIGTERM', abort)
  const dir = await mkdtemp(join(tmpdir(), 'tomo-pill-'))
  try {
    let auth: ComputerAuth
    if (values['api-key']) {
      const key = process.env.OPENAI_API_KEY?.trim()
      if (!key) throw new Error('Set OPENAI_API_KEY or omit --api-key to use ChatGPT.')
      auth = { kind: 'apiKey', key }
    } else {
      const account = await computerAccount()
      await ensureLogin(account, stop.signal)
      auth = { kind: 'login', account }
    }
    await launch(auth, stop.signal, dir, !!values.allow, electron, speechKey, values.shortcut)
  } finally {
    abort()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

if (import.meta.main) main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Unable to start Tomo.')
  process.exitCode = 1
})
