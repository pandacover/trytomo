import type { CoreCommand, CoreRun, CoreSnapshot } from '@shared/core'
import type { ComputerWait } from '@shared/computer'
import type { Api, StreamEvent } from '@shared/types'

export type Core = NonNullable<Api['core']>
type Mode = CoreRun['kind']
type Target = { mode: Mode } | { sessionId: string; expectedRevision: number }
export type Draft = { target: Target; text: string; pending: boolean }
type Review = 'tasks' | 'history' | { sessionId: string } | null

export const live = (run: CoreRun) => run.status === 'running' || run.status === 'correcting'
export const active = (run: CoreRun) => live(run) || run.status === 'stopping'
export const modeNames = { chat: 'Chat', background: 'Background', desktop: 'Do it' }

const fresh = (target: Target): Draft => ({ target, text: '', pending: false })
const header = () => ({ version: 1 as const, commandId: crypto.randomUUID() })
const message = (e: unknown) => e instanceof Error ? e.message : String(e)

export class OrbController {
  private snapshot = $state.raw<CoreSnapshot>()
  enabled = $derived(this.snapshot?.enabled === true)
  runs = $derived(this.snapshot?.runs ?? [])
  desktop = $derived(this.runs.find(r => r.kind === 'desktop' && active(r)))
  tasks = $derived(this.runs.filter(r => r.kind === 'background' && active(r)))
  private selected = $state<string>()
  task = $derived(this.tasks.find(r => r.sessionId === this.selected) ?? this.tasks[0])
  review = $state<Review>(null)
  detail = $derived(typeof this.review === 'object' && this.review ? this.find(this.review.sessionId) : undefined)
  error = $state('')
  writing = $state(false)
  private drafts = $state<Record<string, Draft>>({
    chat: fresh({ mode: 'chat' }), desktop: fresh({ mode: 'desktop' }), background: fresh({ mode: 'background' })
  })
  private key = $state('chat')
  draft = $derived(this.drafts[this.key]!)
  target = $derived(this.draft.target)
  correcting = $derived('sessionId' in this.target ? this.find(this.target.sessionId) : undefined)
  points = $state.raw<string[]>([])
  pointing = $state(false)
  private waiting = $state.raw<ComputerWait>(null)
  approval = $derived(this.waiting?.kind === 'approval' && this.waiting.sessionId === this.desktop?.sessionId &&
    this.desktop?.status === 'running' ? this.waiting : null)
  answering = $state<string>()
  private waitVersion = 0

  constructor(private core: Core, private api: Pick<Api, 'chat' | 'computer'>) {}

  connect() {
    const offCore = this.core.onEvent(this.receive)
    const offEvents = this.api.chat.onEvent(this.event)
    void this.refresh()
    void this.refreshWait()
    return () => { offCore(); offEvents() }
  }

  private receive = (next: CoreSnapshot) => {
    // Core events carry full snapshots. A slow initial fetch must never roll a correction back.
    if (!this.snapshot || next.seq > this.snapshot.seq) this.snapshot = next
  }

  private async refresh() {
    try {
      this.receive(await this.core.snapshot())
    } catch (e) {
      this.error = message(e)
    }
  }

  private async refreshWait() {
    const version = ++this.waitVersion
    try {
      const wait = await this.api.computer.waiting()
      if (version === this.waitVersion) this.waiting = wait
    } catch (e) {
      if (version === this.waitVersion) this.error = message(e)
    }
  }

  private event = (event: StreamEvent) => {
    if (event.type === 'computer') {
      this.waitVersion++
      this.waiting = event.waiting
    } else if (event.type === 'point' && this.pointing) {
      this.pointing = event.active
      if (event.error) this.error = event.error
      if (event.attachments.length) this.points = event.attachments.map(a => a.id)
    }
  }

  async point() {
    if (!this.enabled || this.pointing || this.desktop || this.drafts.desktop!.pending) return
    this.compose('desktop')
    this.pointing = true
    try {
      if (!await this.api.computer.point()) this.pointing = false
    } catch (e) {
      this.pointing = false
      this.error = message(e)
    }
  }

  async answer(id: string, approve: boolean) {
    if (!this.enabled || this.approval?.id !== id || this.answering === id) return
    this.answering = id
    try {
      await this.api.computer.approve(id, approve)
      if (this.waiting?.id === id) this.waiting = null
    } catch (e) {
      this.error = message(e)
      void this.refreshWait()
    } finally {
      if (this.answering === id) this.answering = undefined
    }
  }

  find(sessionId: string) {
    return this.runs.find(r => r.sessionId === sessionId)
  }

  inspect(run: CoreRun) {
    if (run.kind === 'background' && active(run)) this.selected = run.sessionId
    this.review = { sessionId: run.sessionId }
  }

  compose(mode: Mode) {
    this.key = mode
    this.writing = true
  }

  collapse() {
    // The idle orb has no visible target. Holding it always asks a new question.
    this.key = 'chat'
    this.writing = false
  }

  correct(run: CoreRun) {
    if (run.kind !== 'desktop' || !live(run)) return
    const key = 'correct/' + run.sessionId
    // Switching away and back must not silently rebase an unfinished correction.
    this.drafts[key] ??= fresh({ sessionId: run.sessionId, expectedRevision: run.revision })
    this.key = key
    this.writing = true
  }

  discardCorrection() {
    if ('sessionId' in this.target) delete this.drafts[this.key]
    this.compose('chat')
  }

  blocked({ target }: Draft): string {
    if ('sessionId' in target) {
      const run = this.find(target.sessionId)
      if (!run || !live(run)) return 'This task has ended. The correction was not sent.'
      if (run.revision !== target.expectedRevision) return 'This task changed. Review the latest version before correcting it.'
    } else if (target.mode === 'desktop') {
      if (this.desktop) return 'The desktop is busy. Correct the current task or wait for it to finish.'
      if (this.pointing) return 'Finish pointing first.'
    }
    return ''
  }

  private async command(command: CoreCommand) {
    try {
      const result = await this.core.command(command)
      if (result.status === 'accepted' || result.status === 'duplicate') return result
      this.error = result.reason || (result.status === 'conflict' ? 'This task changed. Review it and try again.' : 'Request denied.')
      void this.refresh()
    } catch (e) {
      this.error = message(e)
    }
  }

  // Stop deliberately bypasses draft submission, transcription and approval requests.
  stop(sessionId: string) {
    if (this.enabled) void this.command({ ...header(), kind: 'stop', sessionId })
  }

  async send(draft = this.draft) {
    const { target } = draft
    const text = draft.text.trim()
    if (!this.enabled || !text || draft.pending || this.blocked(draft)) return
    const review = this.review
    draft.pending = true
    this.error = ''
    const receipt = await this.command('mode' in target
      ? { ...header(), kind: 'start', mode: target.mode, text,
          ...(target.mode === 'desktop' && this.points.length ? { attachmentIds: [...this.points] } : {}) }
      : { ...header(), kind: 'correct', ...target, text })
    draft.pending = false
    if (!receipt) return
    if ('mode' in target && target.mode === 'desktop') this.points = []
    if ('sessionId' in target) delete this.drafts['correct/' + target.sessionId]
    draft.text = ''
    if (this.key !== ('mode' in target ? target.mode : 'correct/' + target.sessionId)) return
    this.collapse()
    if (this.review !== review || !receipt.sessionId) return
    if ('mode' in target && target.mode === 'background') this.selected = receipt.sessionId
    this.review = { sessionId: receipt.sessionId }
  }
}
