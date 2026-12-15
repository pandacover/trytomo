import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { DemonstrationStatus } from '@shared/skills'
import { trackChild } from '../children'
import { linuxRecorder } from './linux'
import { macosRecorder } from './macos'
import { windowsRecorder } from './windows'
import { demonstrationStep, demonstrationDraft } from './steps'

export const launchRecorder = (): ChildProcessWithoutNullStreams => {
  const env = { ...process.env, TOMO_OWNER_PID: String(process.pid) }
  const options = { env, windowsHide: true }
  switch (process.platform) {
    case 'win32':
      return trackChild(spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
        Buffer.from(windowsRecorder, 'utf16le').toString('base64')], options))
    case 'darwin':
      return trackChild(spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macosRecorder], options))
    case 'linux':
      return trackChild(spawn('python3', ['-I', '-u', '-c', linuxRecorder], options))
    default: throw new Error('Desktop demonstrations are unavailable on this system.')
  }
}

const unavailable = process.platform === 'darwin'
  ? 'Could not record clicks. Allow Tomo in System Settings → Privacy & Security → Accessibility, then try again.'
  : process.platform === 'linux'
    ? 'Could not record clicks. Use an X11 desktop with Python 3, PyGObject, AT-SPI and XInput 2.'
    : 'Could not record clicks. Check Windows PowerShell and UI Automation access, then try again.'

/** One local, short-lived recording. Never relay helper output, errors or raw input to the renderer. */
export class Demonstration {
  private steps: string[] = []
  private missed = 0
  private notice?: string
  private child?: ChildProcessWithoutNullStreams
  private timeout?: ReturnType<typeof setTimeout>
  private ready = false
  private settled = false
  private started?: ReturnType<typeof Promise.withResolvers<DemonstrationStatus>>

  constructor(private readonly release: () => void, private readonly launch = launchRecorder) {}

  status(): DemonstrationStatus {
    return { phase: this.child ? 'recording' : 'stopped', count: this.steps.length, skipped: this.missed, notice: this.notice }
  }

  start() {
    if (this.settled || this.child) throw new Error('This demonstration has already started.')
    const started = this.started = Promise.withResolvers<DemonstrationStatus>()
    let child: ChildProcessWithoutNullStreams
    try { child = this.child = this.launch() }
    catch { this.stop(unavailable); return started.promise }
    const failed = () => this.stop(this.ready ? 'The recorder stopped responding. Review the steps captured so far.' : unavailable)
    this.timeout = setTimeout(failed, 15_000)
    child.once('error', failed)
    child.once('close', failed)
    child.stdin.on('error', failed)
    child.stdout.on('error', failed)
    child.stderr.on('error', failed)
    child.stderr.resume()
    let buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (this.settled) return
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop()!
      if (buffer.length > 4096) return failed()
      for (const line of lines) {
        if (this.settled) break
        if (!line.trim()) continue
        if (line.length > 4096) return failed()
        try {
          const event = JSON.parse(line)
          if (!this.ready) {
            if (event?.ready !== true) return failed()
            this.ready = true
            clearTimeout(this.timeout)
            this.timeout = setTimeout(() => this.stop('Recording stopped after 10 minutes.'), 600_000)
            started.resolve(this.status())
            continue
          }
          const step = demonstrationStep(event)
          if (!step) { this.missed++; continue }
          if (this.steps.reduce((n, s) => n + s.length + 6, 0) + step.length + 6 > 8000) {
            this.missed++
            this.stop('The skill reached its text limit. Review the captured steps.')
            break
          }
          this.steps.push(step)
          if (this.steps.length >= 80) this.stop('Recording stopped at 80 steps.')
        } catch { return failed() }
      }
    })
    return started.promise
  }

  stop(notice?: string) {
    if (this.settled) return
    this.settled = true
    this.notice = notice
    clearTimeout(this.timeout)
    const child = this.child
    this.child = undefined
    if (child && child.exitCode === null && child.signalCode === null) {
      child.stdin.end()
      child.kill()
      const reap = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      }, 750)
      reap.unref()
      child.once('close', () => clearTimeout(reap))
    }
    this.release()
    if (!this.ready) this.started?.reject(new Error(notice ?? 'Recording was cancelled.'))
  }

  finish(review: boolean): DemonstrationStatus {
    this.stop()
    const status = this.status()
    const draft = review && this.steps.length ? demonstrationDraft(this.steps) : undefined
    this.steps = []
    return { ...status, phase: 'idle', draft }
  }
}
