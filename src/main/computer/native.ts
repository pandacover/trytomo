import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { TimedOut, within } from '../bounded'
import {
  unknownVerification, type Action, type Baseline, type Desktop, type DesktopPlatform,
  type Expectation, type Frame, type StrokePosition, type Verification
} from './desktop'
import type { FieldRequest, FieldResult } from './fields'
import type { PointerPath } from './paths'
import { armPathTimeout } from './pathTimeout'

interface Response {
  ready?: boolean
  released?: boolean
  stopToReleaseMs?: number
  takeover?: boolean
  shortcut?: string
  error?: string
  frame?: Frame | null
  preflighted?: boolean
  verification?: Verification
  field?: FieldResult
}

// The native helper receives one JSON request per line after startup. EOF
// cancels work and lets the helper release held input before it exits.
export async function openNative(
  platform: DesktopPlatform, command: string, args: string[], startup: string, takeover: (shortcut?: string) => void
): Promise<Desktop> {
  const label = platform === 'macos' ? 'macOS' : 'Windows'
  const env = { ...process.env }
  delete env.OPENAI_API_KEY
  delete env.ELEVENLABS_API_KEY
  delete env.TOMO_VOICE_KEYTERMS
  // Native Windows Bun loses the PowerShell pipes when detached. Keep the
  // separate process group on POSIX so Stop can still release input on EOF.
  const child = spawn(command, args,
    { env, windowsHide: true, detached: process.platform !== 'win32', stdio: 'pipe' })
  const exited = new Promise<void>(resolve => child.once('close', () => resolve()))
  let startupError: string | undefined = ''
  let failure: Error | undefined
  let release: Parameters<NonNullable<Desktop['onDragRelease']>>[0] | undefined
  let pending: ReturnType<typeof Promise.withResolvers<Response>> | undefined
  const stop = () => { if (!child.stdin.writableEnded) child.stdin.end() }
  const fail = (error: Error) => {
    failure ??= error
    pending?.reject(failure)
    stop()
  }
  child.on('error', fail)
  child.stdin.on('error', fail)
  // Compiler diagnostics are useful before startup. After that, stderr can
  // contain private request data and the failure is reused on later inputs.
  child.stderr.setEncoding('utf8').on('data', chunk => {
    if (platform === 'macos' && startupError !== undefined && startupError.length < 500) startupError += chunk
  })
  child.on('close', code => {
    if (platform === 'windows' && startupError !== undefined) {
      const hint = code === 0 ? 'Check the Bun version and restart Tomo.' : 'Check Windows PowerShell 5.1 and Add-Type access.'
      return fail(new Error(`Windows desktop helper exited before ready (exit ${code}). ${hint}`))
    }
    fail(new Error(`${label} desktop helper exited. ${startupError?.trim().slice(0, 500) ?? ''}`.trim()))
  })
  createInterface({ input: child.stdout }).on('line', line => {
    let message: Response
    try { message = JSON.parse(line) }
    catch { return fail(new Error(`Unexpected response from ${label} desktop helper.`)) }
    // A release can arrive after local abort or before the actual response.
    // Never use it to settle a request or authorize further input.
    if (typeof message.released === 'boolean') {
      const ms = message.stopToReleaseMs
      release?.(message.released ? 'posted' : 'failed', ms !== undefined && Number.isSafeInteger(ms) && ms >= 0 ? ms : null)
    } else if (message.takeover) {
      takeover(message.shortcut)
      fail(new Error('User took over.'))
    } else if (message.error) pending?.reject(new Error(message.error))
    else pending?.resolve(message)
  })

  async function request(line: string, path?: PointerPath) {
    if (failure) throw failure
    if (pending || child.stdin.writableEnded) throw new Error(`${label} desktop is busy or closed.`)
    pending = Promise.withResolvers<Response>()
    const clear = armPathTimeout(path, 30_000, ms => fail(new TimedOut(`${label} desktop helper`, ms)))
    try {
      child.stdin.write(line + '\n')
      return await pending.promise
    } finally {
      clear()
      pending = undefined
    }
  }

  async function close() {
    stop()
    await within(exited, 5000, `${label} desktop shutdown`, () => child.kill())
  }

  try {
    if (!(await request(startup)).ready) throw new Error(`${label} desktop helper failed to start.`)
    startupError = undefined
  } catch (error) {
    await close()
    throw error
  }
  type Request = FieldRequest | (Action & { baseline?: Baseline; stroke?: StrokePosition })
    | { kind: 'preflight_strokes'; paths: PointerPath['paths'] }
    | { kind: 'waitForUpdate' } | { kind: 'verify'; expect: Expectation }
  async function send(action: Request, signal: AbortSignal) {
    signal.throwIfAborted()
    const cancel = () => fail(new Error(`${label} desktop stopped.`))
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await request(JSON.stringify(action), action.kind === 'pointer_path' ? action : undefined)
    } finally {
      signal.removeEventListener('abort', cancel)
      signal.throwIfAborted()
    }
  }
  return {
    platform,
    onDragRelease(report) { release = report },
    async preflightStrokes(strokes, signal) {
      const paths = strokes.flatMap(stroke => stroke.paths)
      const result = await send({ kind: 'preflight_strokes', paths }, signal)
      if (result.preflighted !== true) throw new Error('Could not confirm the drawing target.')
    },
    async perform(action, signal, baseline, stroke) {
      const drag = action.kind === 'drag' || (action.kind === 'pointer_path' && action.mode === 'drag')
      const command = drag && release ? { ...action, reportRelease: true } : action
      return (await send({ ...command, baseline, stroke }, signal)).frame ?? undefined
    },
    async waitForUpdate(signal) {
      await send({ kind: 'waitForUpdate' }, signal)
    },
    async verify(expect, signal) {
      return (await send({ kind: 'verify', expect }, signal)).verification ?? unknownVerification('response', 'missing')
    },
    async field(request, signal) {
      const { field } = await send(request, signal)
      if (!field) throw new Error('Missing field response.')
      return field
    },
    close
  }
}
