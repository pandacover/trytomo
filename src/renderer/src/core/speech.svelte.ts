import type { Api } from '@shared/types'
import { startRecording, type Recording } from '../lib/recorder'
import type { Draft, OrbController } from './controller.svelte'

export class Speech {
  phase = $state<'idle' | 'starting' | 'recording' | 'transcribing'>('idle')
  level = $state(0)
  private recording?: Recording
  private frame = 0
  private generation = 0
  private source = $state.raw<Draft>()
  private target?: Draft['target']
  private pointRevision = 0
  busy = $derived(this.phase !== 'idle')
  get locked() { return this.busy && this.source === this.orb.draft }

  constructor(private orb: OrbController, private stt: Api['stt'], private record = startRecording) {}

  async start() {
    if (this.busy || this.orb.draft.pending || this.orb.blocked(this.orb.draft)) return
    const generation = ++this.generation
    // Keep the original draft, including the session and revision, through async permission and STT.
    this.source = this.orb.draft
    this.target = { ...this.source.target }
    this.pointRevision = this.orb.pointRevision
    this.phase = 'starting'
    this.orb.error = ''
    try {
      const granted = await this.stt.microphone()
      if (generation !== this.generation) return
      if (!granted) throw new Error('Allow microphone access for Tomo in system settings.')
      const recording = await this.record()
      if (generation !== this.generation) return recording.cancel()
      this.recording = recording
      this.phase = 'recording'
      const meter = () => {
        this.level += (recording.level() - this.level) * 0.35
        this.frame = requestAnimationFrame(meter)
      }
      meter()
    } catch (e) {
      if (generation === this.generation) this.fail(e)
    }
  }

  async finish() {
    if (this.phase === 'starting') return this.cancel()
    const recording = this.recording
    const draft = this.source
    if (!recording || !draft) return
    const generation = this.generation
    this.recording = undefined
    cancelAnimationFrame(this.frame)
    this.phase = 'transcribing'
    try {
      const { data, mime } = await recording.stop()
      if (generation !== this.generation) return
      const text = (await this.stt.transcribe(data, mime)).trim()
      if (generation !== this.generation) return
      if (!text) throw new Error('No speech detected. Try again.')
      const target = this.target
      const changed = !target || ('sessionId' in target
        ? !('sessionId' in draft.target) || target.sessionId !== draft.target.sessionId || target.expectedRevision !== draft.target.expectedRevision
        : !('mode' in draft.target) || target.mode !== draft.target.mode || (target.mode === 'desktop' && this.pointRevision !== this.orb.pointRevision))
      this.cancel()
      if (changed) {
        this.orb.error = 'The voice target changed. Review the target and repeat your instruction.'
        return
      }
      const append = !!draft.text.trim()
      draft.text = append ? draft.text.trimEnd() + ' ' + text : text
      // Don't send over an existing draft or change the user's selection after they switch.
      if (draft !== this.orb.draft) {
        this.orb.error = 'Voice input saved to the original draft.'
        return
      }
      this.orb.writing = true
      if (!append) void this.orb.send(draft)
    } catch (e) {
      if (generation === this.generation) this.fail(e)
    }
  }

  private fail(e: unknown) {
    this.cancel()
    this.orb.error = e instanceof Error ? e.message : String(e)
  }

  cancel() {
    this.generation++
    this.recording?.cancel()
    this.recording = undefined
    cancelAnimationFrame(this.frame)
    this.level = 0
    this.phase = 'idle'
    this.source = undefined
  }
}
