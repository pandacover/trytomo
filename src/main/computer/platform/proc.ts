// Running a desktop tool so that the call always ends. The macOS and Linux adapters start a process
// per action, and one that hangs (an Accessibility call on a busy app, a read on a dead network
// folder) must not hold the reply.
import { type ChildProcess, spawn } from 'node:child_process'

export interface ProcOptions {
  input?: string | undefined
  env?: NodeJS.ProcessEnv | undefined
  /** When this runs out, the signals in `kill` are sent in turn, `graceMs` apart. */
  timeoutMs: number
  kill: ReadonlyArray<NodeJS.Signals>
  /** Also how long after the last signal the call stops waiting for the pipes to close. */
  graceMs: number
  /** Told about the process as it starts, and again when the call is over. */
  started?: (p: ChildProcess) => void
  ended?: (p: ChildProcess) => void
}

export interface ProcResult {
  out: Buffer
  /** What it wrote to stderr (the first 4 KB or so). */
  err: string
  /** Null when a signal ended it, or its pipes had to be let go of. */
  code: number | null
  timedOut: boolean
}

/**
 * Runs a tool to its end. It fails only when the tool can't be started; a timeout or an exit code
 * is the caller's to read. A killed tool's 'close' also waits for anything it started that still
 * holds the pipes (an app osascript launched, a child of a script), so after the last signal the
 * call ends on its own.
 */
export const runProcess = (cmd: string, args: string[], o: ProcOptions): Promise<ProcResult> =>
  new Promise((resolve, reject) => {
    let p: ChildProcess
    try {
      p = spawn(cmd, args, { stdio: [o.input ? 'pipe' : 'ignore', 'pipe', 'pipe'], ...(o.env ? { env: o.env } : {}) })
    } catch (e) {
      reject(e as Error)
      return
    }
    o.started?.(p)
    const out: Buffer[] = []
    let err = ''
    let timedOut = false
    let settled = false
    const next = (signal: number) => {
      timedOut = true
      if (signal < o.kill.length) {
        p.kill(o.kill[signal])
        timer = setTimeout(() => next(signal + 1), o.graceMs)
        return
      }
      p.stdout?.destroy()
      p.stderr?.destroy()
      end(null)
    }
    let timer = setTimeout(() => next(0), o.timeoutMs)
    const done = () => {
      settled = true
      clearTimeout(timer)
      o.ended?.(p)
    }
    p.stdout!.on('data', (d: Buffer) => out.push(d))
    p.stderr!.setEncoding('utf8').on('data', (d: string) => {
      if (err.length < 4096) err += d
    })
    p.stdin?.on('error', () => undefined)
    p.on('error', (e) => {
      if (settled) return
      done()
      reject(e)
    })
    p.on('close', (code) => end(code))
    function end(code: number | null) {
      if (settled) return
      done()
      resolve({ out: Buffer.concat(out), err, code, timedOut })
    }
    if (o.input) p.stdin!.end(o.input)
  })
