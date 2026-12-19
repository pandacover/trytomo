import { createComputerTask, type ComputerTaskRequest } from '../computer/run'
import type { Diagnostics } from '../computer/diagnostics'
import type { DesktopOperation } from '../computer/tools'

const activities: Record<DesktopOperation, string> = {
  look_at_screen: 'Checking the screen', move_mouse: 'Moving the pointer', click: 'Clicking',
  type_text: 'Typing', press_keys: 'Using the keyboard', scroll: 'Scrolling', drag: 'Dragging',
  pointer_path: 'Tracing a path', inspect_field: 'Checking a field', inspect_field_at: 'Checking a field',
  write_field: 'Updating a field'
}

export interface PillPorts {
  diagnostics?: Diagnostics
  request(): Omit<ComputerTaskRequest, 'open'> & {
    open(takeover: (shortcut?: string) => void): ReturnType<ComputerTaskRequest['open']>
  }
  display(state: PillState): void
  window(command: 'focus' | 'review' | 'restore' | 'check' | 'confirm' | 'done'): Promise<boolean>
  audio(command: 'start' | 'end' | 'cancel', id: number): void
  shortcut: string
}

export interface PillState {
  phase: 'idle' | 'listening' | 'finishing' | 'thinking' | 'working' | 'waiting' | 'paused' | 'takeover'
  editing: boolean
  resumeOnSubmit: boolean
  active: boolean
  busy: boolean
  shortcut: string
  activity: string
  question: string
  transcript: string
  levels: number[]
  reply: string
  error: string
}

interface Entry {
  id: number
  version: number | undefined
  voice: boolean
  review: boolean
  interrupted: boolean
  shortcut?: string
  released: boolean
  clear: boolean
  audio?: 'silent' | 'signal'
  heardPartial?: boolean
  final?: string
  submitting?: boolean
}

// One entry owns the editor or microphone until submission, cancellation or loss of scope.
// Never queue a stop behind recognition, a foreground check or an attempt's shutdown.
export class Pill {
  private task?: ReturnType<typeof createComputerTask>
  private attempt?: Promise<void>
  private entry?: Entry
  private serial = 0
  private reviewEnabled = false
  // The desktop and shortcut taps run in separate processes. Match their first
  // hardware event, never a time window that could swallow a real takeover.
  private physical?: { shortcut?: string }
  private dismiss?: ReturnType<typeof setTimeout>
  private watchdog?: ReturnType<typeof setTimeout>
  private activityTimer?: ReturnType<typeof setTimeout>
  private readonly view: PillState
  private readonly record?: Diagnostics['recordInteraction']
  constructor(private readonly ports: PillPorts) {
    this.record = ports.diagnostics?.recordInteraction
    this.view = {
      phase: 'idle', active: false, busy: false, editing: false, resumeOnSubmit: false, shortcut: ports.shortcut,
      activity: '', question: '', transcript: '', levels: [], reply: '', error: ''
    }
  }

  get snapshot() { return this.task?.snapshot }
  render() {
    const s = this.snapshot
    const v = this.view
    v.question = s?.question?.question ?? ''
    v.active = !!s && s.status !== 'stopped'
    v.busy = !!this.attempt || !!this.entry?.submitting
    v.resumeOnSubmit = !!(v.editing && this.entry && this.redirects(this.entry))
    v.phase = this.entry?.voice ? this.entry.released ? 'finishing' : 'listening'
      : s?.status === 'running' ? v.activity ? 'working' : 'thinking'
      : s?.status === 'waiting' || s?.status === 'takeover' || s?.status === 'paused' ? s.status : 'idle'
    this.ports.display({ ...v })
  }

  private notice(error = '', reply = '') {
    clearTimeout(this.dismiss)
    this.view.reply = reply
    this.view.error = error
    if (error || reply) {
      this.dismiss = setTimeout(() => { this.notice(); this.render() }, Math.max(8000, (error || reply).length * 85))
      this.dismiss.unref()
    }
  }

  private clearEntry(outcome: 'cancel' | 'submit' | 'error' = 'cancel') {
    clearTimeout(this.watchdog)
    this.serial++
    this.physical = undefined
    const entry = this.entry
    this.entry = undefined
    if (entry && outcome === 'cancel') this.record?.({ event: 'entry.cancel', entryId: entry.id })
    if (entry?.voice) {
      this.ports.audio('cancel', entry.id)
      void this.ports.window('done')
    } else if (entry && !entry.submitting) void this.ports.window('restore')
    this.view.editing = false
    this.view.transcript = ''
    this.view.levels = []
  }

  private fail(stage: 'focus' | 'target' | 'timeout' | 'empty' | 'recognition' | 'resume', message: string) {
    this.record?.({ event: 'entry.error', entryId: this.entry?.id, stage })
    this.clearEntry('error')
    this.notice(message)
    this.render()
  }

  private taskEvent(event: 'task.pause' | 'task.stop' | 'task.takeover' | 'task.resume') {
    if (!this.record || !this.task) return
    const { id, version } = this.task.snapshot
    this.record({ event, taskId: id, version })
  }

  private pauseTask() {
    this.task!.pause()
    this.taskEvent('task.pause')
  }

  pause() {
    this.clearEntry()
    if (this.snapshot?.status === 'running' || this.snapshot?.status === 'waiting') this.pauseTask()
    this.notice()
    this.render()
  }

  stop(error = '') {
    if (this.task && this.snapshot?.status !== 'stopped') {
      this.task.stop()
      this.taskEvent('task.stop')
    }
    this.clearEntry()
    this.notice(error)
    this.render()
  }

  setShortcut(shortcut: string) {
    if (shortcut === this.view.shortcut) return
    this.view.shortcut = shortcut
    if (!shortcut && this.entry?.voice) this.clearEntry()
    this.render()
  }

  async suspendForSettings() {
    // Invalidate pending checks and release the editor/mic. A pending question
    // remains answerable, while running work requires an explicit Resume.
    if (this.snapshot?.status === 'running') this.pause()
    else this.cancel()
    await this.attempt
  }

  async close() {
    this.stop()
    await this.attempt
  }

  cancel() {
    this.clearEntry()
    this.notice()
    this.render()
  }

  cancelVoice() {
    if (this.entry?.voice) this.cancel()
  }

  reviewVoice(enabled: boolean) {
    this.reviewEnabled = enabled
  }

  private async edit(entry: Entry) {
    const ok = await this.ports.window(entry.review ? 'review' : 'focus')
    if (entry !== this.entry) return
    if (!ok) return this.fail('focus', 'Focus the app you want Tomo to use, then try again.')
    this.view.editing = true
    this.render()
  }

  begin(voice: boolean, shortcut?: string) {
    if (this.entry || this.snapshot?.status === 'stopped' && this.attempt || voice && !this.view.shortcut) {
      if (voice) void this.ports.window('done')
      return
    }
    const interrupted = this.snapshot?.status === 'running'
    if (interrupted) this.pauseTask()
    this.notice()
    const task = this.snapshot
    const entry: Entry = {
      id: ++this.serial, version: task?.version, voice, review: voice && this.reviewEnabled,
      interrupted, shortcut, released: false, clear: false
    }
    this.entry = entry
    this.record?.({
      event: 'entry.start', entryId: entry.id, source: voice ? 'voice' : 'typed', review: entry.review,
      taskId: task?.status === 'stopped' ? undefined : task?.id
    })
    this.render()
    if (voice) {
      // A lost key-up (e.g. a removed Windows hook) must not leave the mic open.
      this.watchdog = setTimeout(() => {
        if (this.entry === entry) this.fail('timeout', 'Voice shortcut timed out. Release the keys and try again.')
      }, 120_000)
      this.watchdog.unref()
      this.ports.audio('start', entry.id)
    } else void this.edit(entry)
  }

  draft(value: string) {
    if (!this.view.editing || this.entry?.submitting) return
    this.view.transcript = value
    this.render()
  }

  submit(value: string) {
    if (this.view.editing && this.entry && value.trim()) void this.commit(this.entry, value.trim())
  }

  release() {
    const e = this.entry
    if (!e?.voice || e.released) return
    e.released = true
    this.record?.({ event: 'voice.release', entryId: e.id })
    this.ports.audio('end', e.id)
    this.render()
  }

  keysClear() {
    const e = this.entry
    if (!e?.voice || !e.released || e.clear) return
    e.clear = true
    this.record?.({ event: 'voice.clear', entryId: e.id })
    if (e.final) void this.commit(e, e.final)
  }

  level(id: number, level: number) {
    const e = this.entry
    if (!e?.voice || e.id !== id) return
    if (!e.audio) this.record?.({ event: 'voice.audio', entryId: id })
    // Include the release tail. Only an all-zero recording proves silence.
    if (level > 0) e.audio = 'signal'
    else e.audio ??= 'silent'
    if (e.released) return
    this.view.levels = [...this.view.levels.slice(-31), level]
    this.render()
  }

  speech(id: number, kind: 'partial' | 'final' | 'error', value: string) {
    const e = this.entry
    if (!e?.voice || id !== e.id || e.final !== undefined) return
    if (kind === 'error') return this.fail('recognition', value)
    if (kind === 'partial') {
      if (!e.heardPartial) this.record?.({ event: 'voice.partial', entryId: id })
      e.heardPartial = true
      this.view.transcript = value
      this.render()
    } else if (e.released) {
      e.final = value.trim()
      this.record?.({ event: 'voice.final', entryId: id, input: e.audio ?? 'none' })
      if (!e.final) {
        if (!e.audio) return this.fail('empty', 'No speech captured. Hold the shortcut until the microphone opens, then speak.')
        if (e.audio === 'silent') return this.fail('empty', 'The microphone was silent. Check mute and the default input in sound settings.')
        return this.fail('empty', 'ElevenLabs returned no words. Check the default microphone and hold the shortcut through the end of your sentence.')
      }
      if (e.clear) void this.commit(e, e.final)
    }
  }

  async resume() {
    const s = this.snapshot
    if (this.entry || this.attempt || !s || !['paused', 'takeover'].includes(s.status)) return
    const id = ++this.serial
    const ok = await this.ports.window('check')
    if (this.serial !== id || this.snapshot?.version !== s.version) return
    if (!ok) return this.fail('resume', 'Release held keys and focus the target app before resuming.')
    this.notice()
    this.run(true)
  }

  private redirects(e: Entry) {
    return (e.voice || e.review) && !!e.shortcut &&
      (e.interrupted && !this.physical || this.physical?.shortcut === e.shortcut)
  }

  private async commit(e: Entry, value: string) {
    if (e.submitting) return
    e.submitting = true
    this.view.editing = false
    this.render()
    const restored = e.voice || await this.ports.window('restore')
    await this.attempt
    if (this.entry !== e) return
    // A reviewed submission must still address the target authorized before editing.
    const safe = restored && await this.ports.window(e.review && !e.voice ? 'confirm' : 'check')
    if (this.entry !== e) return
    if (!safe || this.snapshot?.version !== e.version)
      return this.fail('target', 'The target or task changed. Focus the intended app and try again.')
    if (e.voice && e.review) {
      clearTimeout(this.watchdog)
      this.ports.audio('cancel', e.id)
      // From this point cancellation must restore focus, even while focus is pending.
      this.record?.({ event: 'voice.review', entryId: e.id })
      e.voice = false
      e.submitting = false
      this.view.levels = []
      this.view.transcript = e.final = value.replace(/\r\n?|\n/g, ' ')
      return this.edit(e)
    }
    const redirect = this.redirects(e)
    this.clearEntry('submit')
    const question = this.snapshot?.question
    if (question) {
      this.task!.answer(question, value)
      this.recordSubmission(e)
      this.run(true)
    } else if (this.task && this.snapshot?.status !== 'stopped') {
      this.task.guide(value)
      this.recordSubmission(e)
      if (redirect) return this.run(true)
      this.notice('', 'Correction saved. Choose Resume to continue.')
      this.render()
    } else {
      this.task = createComputerTask(value)
      this.recordSubmission(e)
      this.run(false)
    }
  }

  // Only record text accepted by the task. Never serialize the editor or recognizer state.
  private recordSubmission(entry: Entry) {
    if (!this.record) return
    const { id, instructions } = this.task!.snapshot
    const { version, kind, text } = instructions.at(-1)!
    this.record({
      event: 'entry.submit', entryId: entry.id, source: entry.voice || entry.review ? 'voice' : 'typed',
      edited: entry.review ? text !== entry.final : undefined, taskId: id, version, kind, text
    })
  }

  private run(resume: boolean) {
    const task = this.task!
    this.physical = undefined
    const access = this.ports.request()
    const request: ComputerTaskRequest = {
      ...access,
      diagnostics: this.ports.diagnostics ?? access.diagnostics,
      open: async takeover => {
        const desktop = await access.open(shortcut => {
          this.physical ??= { shortcut }
          takeover()
          if (task.snapshot.status === 'takeover') this.taskEvent('task.takeover')
        })
        // Compiling a native helper can take seconds. Recheck focus after startup.
        if (task.snapshot.status === 'running' && !await this.ports.window('confirm') && task.snapshot.status === 'running') {
          this.pauseTask()
          this.record?.({ event: 'entry.error', stage: 'target' })
          this.notice('Focus changed while opening the desktop. Check the target before resuming.')
        }
        return desktop
      }
    }
    let reply = ''
    request.onText = delta => { reply += delta }
    request.onAction = kind => {
      clearTimeout(this.activityTimer)
      this.view.activity = activities[kind]
      this.render()
      this.activityTimer = setTimeout(() => { this.view.activity = ''; this.render() }, 1500)
    }
    if (resume) this.taskEvent('task.resume')
    this.attempt = (resume ? task.resume(request) : task.start(request))
      .then(result => {
        if (result.question) this.record?.({
          event: 'task.question', taskId: result.id, version: result.version, text: result.question.question
        })
        if (result.status === 'returned') {
          this.task = undefined
          this.notice('', reply.trim() || 'Reply ended. Check the result in the app.')
        }
      }).catch(error => {
        const stopped = task.snapshot.status === 'stopped'
        task.stop()
        this.clearEntry()
        if (!stopped) this.notice(error instanceof Error ? error.message : 'Task failed. Check permissions and sign-in.')
      }).finally(() => {
        clearTimeout(this.activityTimer)
        this.view.activity = ''
        this.attempt = undefined
        this.render()
      })
    this.render()
  }
}
