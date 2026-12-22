import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { Recognize } from './voice'

const unavailable = 'Moonshine could not start. Run scripts/moonshine/setup.py on this OS and restart the pill.'
const failed = 'Local transcription stopped. Try another hold or type instead.'

function worker() {
  const profile = process.platform === 'win32' ? process.env.USERPROFILE : undefined
  const home = join(profile || homedir(), '.tomo', 'moonshine')
  const python = join(home, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  return [python, '-I', '-u', '-X', 'utf8', resolve(import.meta.dir, '../../../scripts/moonshine/worker.py'),
    join(home, 'models')] as const
}

// Each hold or listening session owns its process and pipes. Only the setup
// script installs dependencies. Python receives no credentials or text context.
export function moonshine(keyterms: readonly string[], {
  command = worker(), timeoutMs = 10_000, apps = [], earlyLaunch = false
}: {
  command?: readonly [string, ...string[]], timeoutMs?: number, apps?: readonly string[], earlyLaunch?: boolean
} = {}): Recognize {
  return (emit, continuous = false, onReady) => {
    const [python, ...args] = command
    const prefixes = earlyLaunch && continuous && apps.length > 0
    const env: NodeJS.ProcessEnv = {}
    for (const name of ['SystemRoot', 'WINDIR', 'USERPROFILE', 'TEMP', 'TMP', 'HOME', 'TMPDIR', 'PATH']) {
      if (process.env[name]) env[name] = process.env[name]
    }
    let closed = false
    let ready = false
    let released = false
    let queued = 0
    const frames: number[] = []
    let child: ReturnType<typeof start> | undefined
    const timer = setTimeout(() => fail(), timeoutMs)

    function start() {
      return spawn(python, args, { windowsHide: true, env, stdio: ['pipe', 'pipe', 'ignore'] })
    }
    function cancel() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      child?.stdin.destroy()
      child?.kill()
    }
    function fail(message = ready ? failed : unavailable) {
      if (closed) return
      cancel()
      emit('error', message)
    }
    function send(message: object) {
      try { child?.stdin.write(JSON.stringify(message) + '\n') }
      catch { fail() }
    }
    function receive(line: string) {
      if (closed) return
      let event
      try { event = JSON.parse(line) }
      catch { return fail() }
      if (!event || typeof event !== 'object' || Object.keys(event).length !== 1) return fail()
      if (!ready) {
        if (event.ready !== true) return fail()
        ready = true
        timer.refresh()
        onReady?.()
      } else if (event.ack === true && frames.length) {
        queued -= frames.shift()!
        timer.refresh()
      } else if (event.error === 'too-long') {
        fail('Moonshine needs shorter phrases. Try again with less than 30 seconds at a time.')
      } else if (prefixes && frames.length && typeof event.partial === 'string') {
        // Discard stale guesses while catching up after startup. An empty
        // update also clears any previous agreement in the launch controller.
        emit('partial', queued > 0.3 * 32000 ? '' : event.partial)
      } else if (typeof event.final === 'string' && (continuous ? frames.length > 0 : released && !frames.length)) {
        if (!continuous) cancel()
        emit('final', event.final)
      } else fail()
    }

    try {
      child = start()
      child.on('error', () => fail()).on('close', () => fail())
      child.stdin.on('error', () => fail())
      child.stdout.on('error', () => fail())
      createInterface({ input: child.stdout }).on('line', receive).on('error', () => fail())
      send({ continuous, keyterms, apps, earlyLaunch: prefixes })
    } catch {
      queueMicrotask(() => fail())
    }

    return {
      audio(data) {
        if (closed || released) return
        // Bound unprocessed PCM even if the OS continues accepting writes.
        queued += data.length
        if (!data.length || data.length % 2 || queued > 10 * 32000 || frames.length >= 100) return fail()
        frames.push(data.length)
        send({ audio: Buffer.from(data).toString('base64') })
      },
      end() {
        if (continuous) return cancel()
        if (closed || released) return
        released = true
        send({ end: true })
      },
      cancel
    }
  }
}

// Check actual model loading (including native libraries and VAD) before
// offering the shortcut. No microphone or downloads are involved.
export function checkMoonshine(recognize: Recognize) {
  return new Promise<string | undefined>(resolve => {
    const probe = recognize(() => resolve(unavailable), true, () => {
      probe.cancel()
      resolve(undefined)
    })
  })
}
