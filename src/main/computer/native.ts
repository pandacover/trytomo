import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { TimedOut, within } from '../bounded'
import {
  unknownVerification, type Action, type Baseline, type Desktop, type DesktopPlatform,
  type Expectation, type Frame, type NativeShutdown, type StrokePosition, type Verification
} from './desktop'
import type { FieldRequest, FieldResult } from './fields'
import { nativeCommand, nativeFailure, type NativeCommand } from './native-failure'
import type { PointerPath } from './paths'
import { armPathTimeout } from './pathTimeout'

interface Response {
  shutdown?: unknown
  ready?: boolean
  released?: boolean
  stopToReleaseMs?: number
  takeover?: boolean
  shortcut?: string
  error?: string
  failure?: unknown
  frame?: Frame | null
  preflighted?: boolean
  matches?: boolean
  verification?: Verification
  field?: FieldResult
}

// Keep the original rejection for callers while letting loggers distinguish
// potentially sensitive helper text from host-authored messages.
const nativeErrors = new WeakSet<Error>()
function nativeError(message: string) {
  const error = new Error(message)
  nativeErrors.add(error)
  return error
}

export function isNativeError(error: unknown): boolean {
  return error instanceof Error && nativeErrors.has(error)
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
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  const shutdown: NativeShutdown = {}
  const child = spawn(command, args,
    { env, windowsHide: true, detached: process.platform !== 'win32', stdio: 'pipe' })
  child.stdin.once('finish', () => { shutdown.stdinFinishMs = elapsed() })
  child.stdout.once('end', () => { shutdown.stdoutEndMs = elapsed() })
  child.stderr.once('end', () => { shutdown.stderrEndMs = elapsed() })
  child.once('exit', code => {
    shutdown.exitMs = elapsed()
    shutdown.exitCode = code
  })
  const closed = new Promise<void>(resolve => child.once('close', () => {
    shutdown.closeMs = elapsed()
    resolve()
  }))
  let startupError: string | undefined = ''
  let failure: Error | undefined
  let release: Parameters<NonNullable<Desktop['onDragRelease']>>[0] | undefined
  let onFailure: Parameters<NonNullable<Desktop['onNativeFailure']>>[0] | undefined
  let pending: ReturnType<typeof Promise.withResolvers<Response>> | undefined
  const stop = () => {
    if (!child.stdin.writableEnded && shutdown.stdinEndMs === undefined) {
      shutdown.stdinEndMs = elapsed()
      child.stdin.end()
    }
  }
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
    } else if (message.shutdown !== undefined) {
      // Never echo arbitrary output or settle a request with a status line.
      switch (message.shutdown) {
        case 'eof': shutdown.eofMs ??= elapsed(); break
        case 'read_error': shutdown.readErrorMs ??= elapsed(); break
        case 'cleanup_start': shutdown.cleanupStartMs ??= elapsed(); break
        case 'cleanup_end': shutdown.cleanupEndMs ??= elapsed(); break
      }
    } else pending?.resolve(message)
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

  async function close(report?: (snapshot: NativeShutdown) => void) {
    shutdown.closeStartMs = elapsed()
    stop()
    // Exit can precede pipe closure. Freeze the deadline evidence before
    // kill() can trigger more events, then report eventual closure separately.
    if (report) void closed.then(() => report({ ...shutdown }))
    await within(closed, 5000, `${label} desktop shutdown`, () => {
      shutdown.timeoutMs = elapsed()
      const snapshot = { ...shutdown }
      if (shutdown.exitMs !== undefined || child.exitCode !== null || child.signalCode !== null) {
        shutdown.termination = 'already_exited'
      } else {
        try { shutdown.termination = child.kill() ? 'requested' : 'failed' }
        catch { shutdown.termination = 'failed' }
      }
      report?.({ ...snapshot, termination: shutdown.termination })
    })
  }

  try {
    const response = await request(startup)
    if (response.error) throw nativeError(response.error)
    if (!response.ready) throw new Error(`${label} desktop helper failed to start.`)
    startupError = undefined
  } catch (error) {
    await close()
    throw error
  }
  type Request = FieldRequest | (Action & { baseline?: Baseline; stroke?: StrokePosition })
    | { kind: 'check_click'; x: number; y: number }
    | { kind: 'preflight_strokes'; paths: PointerPath['paths'] }
    | { kind: 'waitForUpdate' } | { kind: 'verify'; expect: Expectation }
  // Report in the caller's async context, never from the shared stdout reader.
  function reportFailure(command: NativeCommand, raw: unknown) {
    if (!onFailure) return
    try {
      const known = nativeCommand.safeParse(command)
      if (known.success) onFailure(known.data, nativeFailure.safeParse(raw).data ?? { stage: 'command', reason: 'failed' })
    } catch { /* A diagnostic sink cannot replace the original error. */ }
  }
  async function send(action: Request, signal: AbortSignal) {
    signal.throwIfAborted()
    const cancel = () => fail(new Error(`${label} desktop stopped.`))
    signal.addEventListener('abort', cancel, { once: true })
    let response: Response
    try {
      response = await request(JSON.stringify(action), action.kind === 'pointer_path' ? action : undefined)
    } catch (error) {
      if (!signal.aborted) reportFailure(action.kind, {
        stage: 'transport', reason: error instanceof TimedOut ? 'timeout' : 'failed'
      })
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
      signal.throwIfAborted()
    }
    if (response.error) {
      reportFailure(action.kind, response.failure)
      throw nativeError(response.error)
    }
    return response
  }
  return {
    platform,
    onDragRelease(report) { release = report },
    onNativeFailure(report) { onFailure = report },
    async checkClick(x, y, signal) {
      const { matches } = await send({ kind: 'check_click', x, y }, signal)
      if (typeof matches !== 'boolean') reportFailure('check_click', {
        stage: 'transport', reason: matches == null ? 'missing' : 'invalid'
      })
      return matches === true
    },
    async preflightStrokes(strokes, signal) {
      const paths = strokes.flatMap(stroke => stroke.paths)
      const result = await send({ kind: 'preflight_strokes', paths }, signal)
      if (result.preflighted !== true) {
        reportFailure('preflight_strokes', result.preflighted === false ? result.failure : {
          stage: 'transport', reason: result.preflighted == null ? 'missing' : 'invalid'
        })
        throw new Error('Could not confirm the drawing target.')
      }
    },
    async perform(action, signal, baseline, stroke) {
      const drag = action.kind === 'drag' || (action.kind === 'pointer_path' && action.mode === 'drag')
      const command = drag && release ? { ...action, reportRelease: true } : action
      const { frame } = await send({ ...command, baseline, stroke }, signal)
      if (action.kind === 'look_at_screen' && !frame) reportFailure(action.kind, { stage: 'transport', reason: 'missing' })
      return frame ?? undefined
    },
    async waitForUpdate(signal) {
      await send({ kind: 'waitForUpdate' }, signal)
    },
    async verify(expect, signal) {
      const { verification } = await send({ kind: 'verify', expect }, signal)
      if (!verification) reportFailure('verify', { stage: 'transport', reason: 'missing' })
      return verification ?? unknownVerification('response', 'missing')
    },
    async field(request, signal) {
      const { field } = await send(request, signal)
      if (!field) {
        reportFailure(request.kind, { stage: 'transport', reason: 'missing' })
        throw new Error('Missing field response.')
      }
      return field
    },
    close
  }
}
