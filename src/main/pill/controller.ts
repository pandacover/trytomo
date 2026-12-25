import { createComputerTask, handsFreeDefaults, type ComputerTaskRequest } from '../computer/run'
import type { Diagnostics } from '../computer/diagnostics'
import type { DesktopOperation } from '../computer/tools'
import type { VoiceBackend } from './voice'
import { launchCommand, type LocalApps } from './apps/commands'
import type { AppTarget } from './apps'

const activities: Record<DesktopOperation, string> = {
  look_at_screen: 'Checking the screen', move_mouse: 'Moving the pointer', click: 'Clicking',
  type_text: 'Typing', press_keys: 'Using the keyboard', scroll: 'Scrolling', drag: 'Dragging',
  pointer_path: 'Tracing a path', inspect_field: 'Checking a field', inspect_field_at: 'Checking a field',
  write_field: 'Updating a field'
}

export interface PillPorts {
  backend?: VoiceBackend
  apps?: LocalApps
  diagnostics?: Diagnostics
  request(): Omit<ComputerTaskRequest, 'open'> & {
    open(takeover: (shortcut?: string) => void): ReturnType<ComputerTaskRequest['open']>
  }
  display(state: PillState): void
  window(command: 'focus' | 'review' | 'restore' | 'check' | 'confirm' | 'done'): Promise<boolean>
  audio(command: 'start' | 'listen' | 'end' | 'cancel', id: number): void
  shortcut: string
}

export interface PillState {
  phase: 'idle' | 'listening' | 'finishing' | 'thinking' | 'working' | 'waiting' | 'paused' | 'takeover'
  handsFree: boolean
  screenSampling: boolean
  captureContent?: boolean
  reviewVoice: boolean
  canListen: boolean
  editing: boolean
  resumeOnSubmit: boolean
  active: boolean
  busy: boolean
  shortcut: string
  activity: string
  question: string
  // Launch-local presentation ID. Task versions alone can repeat across tasks.
  questionVersion?: number
  transcript: string
  levels: number[]
  reply: string
  error: string
}

export type PauseOrigin = 'control' | 'voice-partial' | 'voice-final' | 'capture' | 'recognition' | 'watchdog'
  | 'mouse' | 'monitor' | 'desktop' | 'shortcut' | 'settings' | 'target' | 'suspend' | 'lock-screen'
  | 'edit' | 'hold' | 'shutdown' | 'account'

type ListenEnd = 'end-mic' | 'pause' | 'takeover' | 'stop' | 'review' | 'cancel' | 'error'

// IDs are local to this launch. Only a submitted instruction can carry text.
export type HandsFreeDiagnostic = { listenId: number } & (
  | { event: 'listen.start'; backend?: VoiceBackend }
  | { event: 'listen.audio' | 'listen.ready' }
  | { event: 'listen.ack'; voiceTurn: number }
  | { event: 'listen.detected'; voiceTurn: number; acousticOnsetAt?: number }
  | { event: 'listen.commit'; voiceTurn: number; detectedToCommitMs: number | null; acousticOnsetAt?: number; control: boolean }
  | { event: 'listen.submit'; voiceTurn: number; kind: 'instruction' | 'guidance' | 'answer'
      taskId: string; version: number; attempt: number | null; text?: string }
  | { event: 'listen.pause'; origin: PauseOrigin; voiceTurn?: number }
  | { event: 'listen.end'; reason: ListenEnd; pending: number }
)

interface Launch {
  target: AppTarget
  done: Promise<boolean>
}

interface Listening {
  id: number
  voiceTurn: number
  detectedAt?: number
  questionVersion?: number
  presented?: { version: number; marker: number }
  pending: { text: string; voiceTurn: number; launch?: Launch; answerVersion?: number; overlap: boolean }[]
  candidate?: AppTarget
  probing?: symbol
  early?: Launch
  checking: boolean
  caption?: ReturnType<typeof setTimeout>
}

const voicePause = (value: string) => /^(?:stop|pause)[.!?,…]*$/i.test(value.trim())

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
  private listening?: Listening
  private launching?: AbortController
  private serial = 0
  private presentation = 0
  private resuming = false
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
      screenSampling: handsFreeDefaults().continuousObservation,
      captureContent: !!ports.diagnostics?.captureContent,
      reviewVoice: ports.backend === 'moonshine',
      phase: 'idle', handsFree: false, canListen: false, active: false, busy: false, editing: false, resumeOnSubmit: false, shortcut: ports.shortcut,
      activity: '', question: '', transcript: '', levels: [], reply: '', error: ''
    }
  }

  get snapshot() { return this.task?.snapshot }
  render() {
    const s = this.snapshot
    const v = this.view
    const pending = s?.question
    const session = this.listening
    if (session && this.ports.backend === 'moonshine' && pending && session.presented?.version !== pending.version)
      session.presented = { version: pending.version, marker: ++this.presentation }
    v.questionVersion = pending ? session?.presented?.marker : undefined
    v.question = pending?.choices ? pending.question + ' ' + pending.choices.join(' / ') : pending?.question ?? ''
    v.active = !!s && s.status !== 'stopped'
    v.busy = this.resuming || !!this.attempt || !!this.entry?.submitting || !!this.listening?.checking ||
      !!this.listening?.probing || !!this.launching
    v.handsFree = !!this.listening
    v.canListen = this.canListen(s)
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

  private clearEntry(outcome: 'cancel' | 'submit' | 'error' = 'cancel', reason?: ListenEnd) {
    this.launching?.abort()
    this.closeMic(reason ?? (outcome === 'error' ? 'error' : 'cancel'))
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
    if (stage === 'focus' || stage === 'target' || stage === 'resume') this.task?.clearReferences()
    this.record?.({ event: 'entry.error', entryId: this.entry?.id ?? this.listening?.id, stage })
    this.clearEntry('error')
    this.notice(message)
    this.render()
  }

  private taskEvent(event: 'task.pause' | 'task.stop' | 'task.takeover' | 'task.resume', origin?: PauseOrigin) {
    if (!this.record || !this.task) return
    const { id, version, attempt } = this.task.snapshot
    this.record({ event, taskId: id, version, attempt: event === 'task.resume' ? attempt + 1 : attempt, origin })
  }

  private pauseTask(origin: PauseOrigin) {
    if (origin === 'target') this.task!.clearReferences()
    this.task!.pause()
    this.taskEvent('task.pause', origin)
  }

  pause(origin: PauseOrigin = 'control') {
    if (origin === 'target' || origin === 'account' || origin === 'lock-screen' || origin === 'suspend')
      this.task?.clearReferences()
    const session = this.listening
    if (session) this.record?.({
      event: 'listen.pause', listenId: session.id, origin,
      voiceTurn: origin === 'voice-partial' || origin === 'voice-final' ? session.voiceTurn : undefined
    })
    // Keep committed speech even if takeover beat the foreground check.
    // No permissions carry over from the interrupted check.
    // A launch already handed to the OS must never become a fresh instruction on Resume.
    if (session?.pending[0]?.launch) session.pending.shift()
    if (session?.pending.length) this.admit(session)
    const status = this.snapshot?.status
    if (status === 'ready' || status === 'running' || status === 'waiting' || status === 'returned') this.pauseTask(origin)
    this.clearEntry('cancel', 'pause')
    this.notice()
    this.render()
  }

  stop(error = '', origin: PauseOrigin = 'control') {
    if (this.task && this.snapshot?.status !== 'stopped') {
      this.task.stop()
      this.taskEvent('task.stop', origin)
    }
    this.clearEntry('cancel', 'stop')
    this.notice(error)
    this.render()
  }

  setShortcut(shortcut: string) {
    if (shortcut === this.view.shortcut) return
    this.view.shortcut = shortcut
    if (!shortcut && this.listening) return this.pause('shortcut')
    if (!shortcut && this.entry?.voice) this.clearEntry()
    this.render()
  }

  async suspendForSettings() {
    // Invalidate pending checks and release the editor/mic. A pending question
    // remains answerable, while running work requires an explicit Resume.
    if (this.snapshot?.status === 'running') this.pause('settings')
    else this.cancel()
    await this.attempt
  }

  async close() {
    this.stop('', 'shutdown')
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
    this.view.reviewVoice = enabled
    if (enabled) this.closeMic('review')
    this.render()
  }

  private canListen(s = this.snapshot) {
    return !this.resuming && !this.launching && !!this.view.shortcut && !this.view.reviewVoice && !this.entry && !this.listening && !this.attempt &&
      (!s || s.status === 'stopped' || !!this.task?.desktopMode && (s.status === 'paused' || s.status === 'takeover'))
  }

  listen() {
    if (!this.canListen()) {
      if (!this.listening) void this.ports.window('done')
      return
    }
    this.notice()
    const session: Listening = { id: ++this.serial, pending: [], checking: false, voiceTurn: 1 }
    this.listening = session
    this.record?.({ event: 'listen.start', listenId: session.id, backend: this.ports.backend })
    this.watchdog = setTimeout(() => {
      if (this.listening === session) this.micError('Microphone stopped responding. Check access and try again.', 'watchdog')
    }, 30_000)
    this.watchdog.unref()
    this.render()
    this.ports.audio('listen', session.id)
  }

  private closeMic(reason: ListenEnd) {
    const session = this.listening
    if (!session) return
    this.launching?.abort()
    this.listening = undefined
    this.record?.({ event: 'listen.end', listenId: session.id, reason, pending: session.pending.length })
    session.pending.length = 0
    clearTimeout(session.caption)
    clearTimeout(this.watchdog)
    this.ports.audio('cancel', session.id)
    this.view.transcript = ''
    this.view.levels = []
    if (this.snapshot?.status === 'returned') this.task = undefined
  }

  endListening() {
    this.closeMic('end-mic')
    this.render()
  }

  private micError(message: string, origin: 'recognition' | 'capture' | 'watchdog') {
    this.record?.({ event: 'entry.error', entryId: this.listening?.id, stage: 'recognition' })
    this.pause(origin)
    this.notice(message)
    this.render()
  }

  // Screenshots can coincide with speech. Never put hands-free drafts
  // on the desktop, even when the OS supports capture exclusion.
  private acknowledge(session: Listening, voiceTurn: number, text: string) {
    clearTimeout(session.caption)
    this.view.transcript = text
    session.caption = setTimeout(() => {
      if (this.listening !== session) return
      this.view.transcript = ''
      this.render()
    }, 2400)
    session.caption.unref()
    this.render()
    this.record?.({ event: 'listen.ack', listenId: session.id, voiceTurn })
  }

  private submitted(session: Listening, voiceTurn: number) {
    if (!this.record) return
    const { id, instructions, status, attempt } = this.task!.snapshot
    const { version, kind, text } = instructions.at(-1)!
    this.record({
      event: 'listen.submit', listenId: session.id, voiceTurn, taskId: id, version, kind,
      attempt: status === 'running' ? attempt : null,
      ...(this.view.captureContent && { text })
    })
  }

  private admit(session: Listening, standalone = false) {
    const first = session.pending.shift()!
    const s = this.snapshot
    const resume = !!s && s.status !== 'stopped'
    if (!resume) this.task = createComputerTask(first.text, {
      desktopMode: handsFreeDefaults().desktopMode,
      // Use the same sampling setting that was disclosed before listening.
      continuousObservation: this.view.screenSampling
    })
    else if (s.question && first.answerVersion === s.question.version) this.task!.answer(s.question, first.text, 'speech')
    else this.task!.guide(first.text, first.overlap)
    if (first.launch) this.task!.launchRequested(standalone)
    this.submitted(session, first.voiceTurn)
    for (const addition of session.pending.splice(0)) {
      this.task!.guide(addition.text, addition.overlap)
      this.submitted(session, addition.voiceTurn)
    }
    return resume
  }

  private dispatch(target: AppTarget, origin: { listenId: number; voiceTurn: number } | { entryId: number },
    phase: 'early' | 'final'): Launch | undefined {
    const apps = this.ports.apps
    if (!apps || this.ports.backend !== 'moonshine' || this.launching) return
    const access = this.ports.request()
    if (!access.permissions.input || access.signal.aborted) return
    const controller = this.launching = new AbortController()
    const signal = AbortSignal.any([controller.signal, access.signal])
    const start = performance.now()
    const event = { event: 'app.launch' as const, phase, ...origin }
    const done = async () => {
      this.record?.({ ...event, outcome: 'dispatched' })
      let sent = false
      try {
        await apps.launch(target, signal)
        sent = !signal.aborted
      } catch {
        // A native error can contain a private path. Never retry an uncertain dispatch.
      } finally {
        this.record?.({ ...event, outcome: signal.aborted ? 'aborted' : sent ? 'sent' : 'failed',
          durationMs: Math.round(performance.now() - start) })
        this.launching = undefined
        this.render()
      }
      return sent
    }
    return { target, done: done() }
  }

  private async prefix(session: Listening, text: string) {
    const apps = this.ports.apps
    if (!apps?.early || this.ports.backend !== 'moonshine' || session.early || session.checking ||
      this.attempt || this.resuming || this.launching) return
    const status = this.snapshot?.status
    if (status && status !== 'stopped' && status !== 'returned') return
    const match = launchCommand(text, apps)
    const target = match?.linked ? match.target : undefined
    if (target !== session.candidate) {
      session.candidate = target
      if (session.probing) {
        session.probing = undefined
        this.render()
      }
      return
    }
    if (!target || session.probing || !match?.remainder) return
    const { voiceTurn } = session
    const probe = session.probing = Symbol()
    this.render()
    const ok = await this.ports.window('check')
    if (session.probing !== probe) return
    session.probing = undefined
    if (ok && this.listening === session && session.voiceTurn === voiceTurn &&
      session.candidate === target && !session.checking && !this.attempt) {
      session.early = this.dispatch(target, { listenId: session.id, voiceTurn }, 'early')
    }
    this.render()
  }

  // During execution the executor owns target checks. Between attempts,
  // serialize confirmation of the foreground without losing arriving turns.
  private async accept(session: Listening, voiceTurn: number, text: string) {
    this.notice()
    const { status, question } = this.snapshot ?? {}
    const local = this.ports.backend === 'moonshine'
    const owner = session.questionVersion
    const overlap = !!question && (local
      ? session.presented?.version !== question.version || owner !== session.presented.marker
      : question.version !== owner)
    if (overlap && !local) {
      this.notice('A question appeared while you were speaking. Please answer again.')
      return this.render()
    }
    if (status === 'running') {
      this.task!.enqueue(text)
    } else if (status === 'paused' || status === 'takeover') {
      this.task!.guide(text)
      this.notice('', 'Correction saved. Choose Resume to continue.')
    } else {
      const first = { text, voiceTurn, launch: session.early, overlap, answerVersion: overlap ? undefined : question?.version }
      session.early = undefined
      session.pending.push(first)
      // Zero positively identifies speech captured with no question shown.
      // Missing timing or an earlier question cannot authorize continuation.
      if (overlap && owner !== 0) {
        this.pause('recognition')
        this.notice('Could not link speech to this question. Guidance saved. Add details or choose Resume.')
        return this.render()
      }
      // Acknowledge receipt even while checking focus. This does not submit
      // the instruction or authorize execution before that check completes.
      if (session.checking) return this.acknowledge(session, voiceTurn, text)
      session.checking = true
      this.acknowledge(session, voiceTurn, text)
      await this.attempt
      if (this.listening !== session) return
      const apps = this.ports.apps
      const command = apps && !question ? launchCommand(text, apps) : undefined
      if (first.launch && (first.launch.target !== command?.target || command.linked && !command.remainder)) {
        this.record?.({ event: 'app.launch', phase: 'early', outcome: 'mismatch', listenId: session.id, voiceTurn })
        return this.fail('target', 'The request changed after an early launch. Check the app and repeat the request.')
      }
      if (!first.launch) {
        const ok = await this.ports.window('check')
        if (this.listening !== session) return
        if (!ok && first.overlap) {
          this.pause('target')
          this.notice('Focus changed. Correction saved. Check the target before resuming.')
          return this.render()
        }
        if (!ok) return this.fail('target', 'Focus the app you want Tomo to use, then start listening again.')
        if (command && (!command.linked || command.remainder) && session.pending.length === 1) {
          first.launch = this.dispatch(command.target, { listenId: session.id, voiceTurn }, 'final')
        }
      }
      if (first.launch) {
        const sent = await first.launch.done
        if (this.listening !== session) return
        if (!sent) return this.fail('target', 'Could not confirm the launch request. Check the app before trying again.')
        if (!command?.linked && session.pending.length === 1) {
          // Keep the original request and receipt for "now draw a cat" in
          // the next turn, without opening a desktop or starting a model.
          this.admit(session, true)
          session.checking = false
          this.notice('', 'Launch requested.')
          return this.render()
        }
        // The launch can intentionally move focus. Establish a fresh target
        // before the ordinary desktop loop performs its own confirmation.
        const ok = await this.ports.window('check')
        if (this.listening !== session) return
        if (!ok) return this.fail('target', 'Check the newly opened app before continuing.')
      }
      if (this.listening !== session) return
      session.checking = false
      this.notice()
      const resume = this.admit(session)
      return this.run(resume)
    }
    this.submitted(session, voiceTurn)
    this.acknowledge(session, voiceTurn, text)
  }

  private async edit(entry: Entry) {
    const ok = await this.ports.window(entry.review ? 'review' : 'focus')
    if (entry !== this.entry) return
    if (!ok) return this.fail('focus', 'Focus the app you want Tomo to use, then try again.')
    this.view.editing = true
    this.render()
  }

  begin(voice: boolean, shortcut?: string) {
    if (this.listening || this.launching || this.entry || this.snapshot?.status === 'stopped' && this.attempt || voice && !this.view.shortcut) {
      if (voice) void this.ports.window('done')
      return
    }
    const interrupted = this.snapshot?.status === 'running'
    if (interrupted) this.pauseTask(voice ? 'hold' : 'edit')
    this.notice()
    const task = this.snapshot
    const entry: Entry = {
      id: ++this.serial, version: task?.version, voice, review: voice && this.view.reviewVoice,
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
    if (this.listening?.id === id) {
      if (!this.view.levels.length) this.record?.({ event: 'listen.audio', listenId: id })
      this.watchdog?.refresh()
      this.view.levels = [...this.view.levels.slice(-31), level]
      return this.render()
    }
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

  recognitionReady(id: number) {
    if (this.listening?.id === id) this.record?.({ event: 'listen.ready', listenId: id })
  }

  speech(id: number, kind: 'partial' | 'final' | 'error', value: string,
    origin: 'capture' | 'recognition' = 'recognition', acousticOnsetAt?: number, questionVersion?: number) {
    const e = this.entry
    const session = this.listening
    if (session?.id === id) {
      if (kind === 'error') return this.micError(value, origin)
      const text = value.trim()
      if (kind === 'final' || !text) {
        session.candidate = undefined
        if (session.probing) {
          session.probing = undefined
          this.render()
        }
      }
      if (kind === 'final' && !text) {
        session.detectedAt = undefined
        if (session.early) return this.fail('empty', 'Speech unclear after an early launch. Check the app before continuing.')
      }
      if (!text) return
      const { voiceTurn } = session
      // Moonshine binds the first confirmed speech window in captured PCM.
      // Scribe has no sample offsets, so retain its first-transcript check.
      if (this.ports.backend === 'moonshine') {
        if (session.detectedAt === undefined) session.questionVersion = questionVersion
        else if (questionVersion !== session.questionVersion) session.questionVersion = undefined
      } else if (session.detectedAt === undefined)
        session.questionVersion = this.view.question ? this.snapshot?.question?.version : undefined
      // Only recognizer events establish detection. The onset estimate is diagnostic.
      if (kind === 'partial' && session.detectedAt === undefined) {
        session.detectedAt = performance.now()
        this.record?.({ event: 'listen.detected', listenId: id, voiceTurn, acousticOnsetAt })
      }
      const control = voicePause(text)
      if (kind === 'final') this.record?.({
        event: 'listen.commit', listenId: id, voiceTurn, control, acousticOnsetAt,
        detectedToCommitMs: session.detectedAt === undefined ? null : Math.round(performance.now() - session.detectedAt)
      })
      // A standalone stop can only remove authority, even on a partial.
      if (control) return this.pause(kind === 'partial' ? 'voice-partial' : 'voice-final')
      if (kind === 'partial') void this.prefix(session, text)
      if (kind === 'final') {
        session.detectedAt = undefined
        session.voiceTurn++
        void this.accept(session, voiceTurn, text)
      }
      return
    }
    if (!e?.voice || id !== e.id || e.final !== undefined) return
    if (kind === 'error') return this.fail('recognition', value)
    if (kind === 'partial') {
      if (!e.heardPartial && value.trim()) {
        this.record?.({ event: 'voice.partial', entryId: id, acousticOnsetAt })
        e.heardPartial = true
      }
      this.view.transcript = value
      this.render()
    } else if (e.released) {
      e.final = value.trim()
      this.record?.({ event: 'voice.final', entryId: id, input: e.audio ?? 'none', acousticOnsetAt })
      if (!e.final) {
        if (!e.audio) return this.fail('empty', 'No speech captured. Hold the shortcut until the microphone opens, then speak.')
        if (e.audio === 'silent') return this.fail('empty', 'The microphone was silent. Check mute and the default input in sound settings.')
        const provider = this.ports.backend === 'moonshine' ? 'Moonshine' : 'ElevenLabs'
        return this.fail('empty', `${provider} returned no words. Check the default microphone and hold the shortcut through the end of your sentence.`)
      }
      if (e.clear) void this.commit(e, e.final)
    }
  }

  async resume() {
    const s = this.snapshot
    if (this.resuming || this.entry || this.attempt || !s || !['paused', 'takeover'].includes(s.status)) return
    const id = ++this.serial
    this.resuming = true
    this.render()
    const ok = await this.ports.window('check')
    this.resuming = false
    if (this.serial !== id || this.snapshot?.version !== s.version) return this.render()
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
    // Review still gets the first chance to correct a misheard command.
    const reviewing = e.review && !e.voice
    if ((reviewing || e.voice && !e.review) && voicePause(value)) return this.pause('voice-final')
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
    let launched = false
    const status = this.snapshot?.status
    if (this.ports.apps && (!status || status === 'stopped')) {
      const command = launchCommand(value, this.ports.apps)
      if (command && (!command.linked || command.remainder)) {
        const launch = this.dispatch(command.target, { entryId: e.id }, 'final')
        if (launch) {
          const sent = await launch.done
          if (this.entry !== e) return
          if (!sent) return this.fail('target', 'Could not confirm the launch request. Check the app before trying again.')
          if (!command.linked) {
            // A standalone launch has no task or subsequent recordSubmission.
            if ((e.voice || e.review) && this.view.captureContent) this.record?.({
              event: 'entry.submit', entryId: e.id, source: 'voice', kind: 'launch',
              edited: e.review ? value !== e.final : undefined, text: value
            })
            this.clearEntry('submit')
            this.notice('', 'Launch requested.')
            return this.render()
          }
          // Release the held target before binding to the intentionally switched app.
          if (e.voice) await this.ports.window('done')
          if (this.entry !== e) return
          const ok = await this.ports.window('check')
          if (this.entry !== e) return
          if (!ok) return this.fail('target', 'Check the newly opened app before continuing.')
          launched = true
        }
      }
    }
    this.clearEntry('submit')
    const question = this.snapshot?.question
    if (question) {
      const spoken = e.voice || (reviewing && value === e.final)
      this.task!.answer(question, value, spoken ? 'speech' : undefined)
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
      if (launched) this.task.launchRequested(false)
      this.recordSubmission(e)
      this.run(false)
    }
  }

  // Only record text accepted by the task. Never serialize the editor or recognizer state.
  private recordSubmission(entry: Entry) {
    if (!this.record) return
    const { id, instructions } = this.task!.snapshot
    const { version, kind, text, choices } = instructions.at(-1)!
    const voice = entry.voice || entry.review
    const hidden = (this.task!.desktopMode || choices) && !(voice && this.view.captureContent)
    this.record({
      event: 'entry.submit', entryId: entry.id, source: voice ? 'voice' : 'typed',
      edited: entry.review ? text !== entry.final : undefined, taskId: id, version, kind,
      text: hidden ? '[hidden]' : text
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
          // A shortcut that took over a hands-free session cannot also
          // authorize resumption when the delayed key edge arrives.
          this.physical ??= { shortcut: this.listening ? undefined : shortcut }
          takeover()
          if (task.snapshot.status === 'takeover') {
            this.taskEvent('task.takeover', 'desktop')
            this.closeMic('takeover')
            this.render()
          }
        })
        // Compiling a native helper can take seconds. Recheck focus after startup.
        if (task.snapshot.status === 'running' && !await this.ports.window('confirm') && task.snapshot.status === 'running') {
          this.pauseTask('target')
          this.closeMic('pause')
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
          event: 'task.question', taskId: result.id, version: result.version,
          text: task.desktopMode || result.question.choices ? '[hidden]' : result.question.question
        })
        if (result.status === 'paused') this.closeMic('pause')
        if (result.status === 'takeover') this.closeMic('takeover')
        if (result.status === 'stopped') this.closeMic('stop')
        if (result.status === 'returned' && task.snapshot.status === 'returned') {
          if (!this.listening) this.task = undefined
          this.notice('', reply.trim() || 'Reply ended. Check the result in the app.')
        }
      }).catch(error => {
        const stopped = task.snapshot.status === 'stopped'
        task.stop()
        this.clearEntry('error')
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
