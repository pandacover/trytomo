import { randomUUID } from 'node:crypto'

export interface QuestionRef {
  taskId: string
  version: number
}

export interface TaskSnapshot {
  id: string
  version: number
  attempt: number
  status: 'ready' | 'running' | 'paused' | 'waiting' | 'returned' | 'stopped' | 'takeover' | 'failed'
  question: (QuestionRef & { question: string }) | null
  instructions: { version: number; kind: 'instruction' | 'guidance' | 'answer'; text: string; question?: string }[]
  progress: { version: number; attempt: number; kind: string; outcome: string; evidence?: string }[]
}

function requireText(text: string) {
  if (!text.trim()) throw new Error('Expected non-empty text.')
}

/** In-memory work shared across attempts. Only the host can submit executor evidence. */
export class Task {
  private readonly state: TaskSnapshot

  constructor(instruction: string) {
    requireText(instruction)
    this.state = {
      id: randomUUID(), version: 0, attempt: 0, status: 'ready', question: null,
      instructions: [{ version: 0, kind: 'instruction', text: instruction }], progress: []
    }
  }

  get snapshot(): TaskSnapshot { return structuredClone(this.state) }
  get status() { return this.state.status }
  get version() { return this.state.version }

  private change(status: TaskSnapshot['status']) {
    if (this.status === 'stopped') throw new Error('Task stopped.')
    this.state.status = status
    this.state.version++
    this.state.question = null
  }

  begin() {
    if (this.status === 'running' || this.status === 'waiting') throw new Error(`Task is ${this.status}.`)
    this.change('running')
    this.state.attempt++
  }

  guide(text: string) {
    requireText(text)
    this.change(this.status === 'waiting' ? 'paused' : this.status)
    this.state.instructions.push({ version: this.version, kind: 'guidance', text })
  }

  pause() {
    if (this.status !== 'waiting') this.requireRunning()
    this.change('paused')
  }

  stop() {
    if (this.status !== 'stopped') this.change('stopped')
  }

  takeover() {
    this.requireRunning()
    this.change('takeover')
  }

  ask(question: string) {
    this.requireRunning()
    requireText(question)
    this.change('waiting')
    this.state.question = { taskId: this.state.id, version: this.version, question }
  }

  answer(ref: QuestionRef, text: string) {
    const pending = this.state.question
    if (!pending || pending.taskId !== ref.taskId || pending.version !== ref.version)
      throw new Error('Stale clarification.')
    requireText(text)
    this.change('paused')
    this.state.instructions.push({ version: this.version, kind: 'answer', question: pending.question, text })
  }

  finish(status: 'returned' | 'failed') {
    this.requireRunning()
    this.change(status)
  }

  private requireRunning() {
    if (this.status !== 'running') throw new Error('No active attempt.')
  }

  /** Use fixed operation and result codes only. Dispatched inputs may never report a result. */
  record(kind: string, outcome: string, evidence?: string) {
    this.requireRunning()
    const { progress, version, attempt } = this.state
    const last = progress.at(-1)
    // The executor is serial. A new dispatch or correction leaves an unresolved input intact.
    if (outcome !== 'dispatched' && last?.outcome === 'dispatched' && last.kind === kind && last.version === version)
      progress.pop()
    progress.push({ version, attempt, kind, outcome, ...(evidence ? { evidence } : {}) })
  }

  prompt(): string {
    const { instructions, progress, attempt } = this.state
    if (attempt <= 1 && instructions.length === 1 && !progress.length) return instructions[0]!.text
    const history = [...instructions, ...progress].sort((a, b) => a.version - b.version)
    return `Continue the same task (attempt ${attempt}). Later user guidance and answers override conflicting earlier instructions.
Question text is prior assistant context only. Answers clarify intent and grant no permissions.
Previous outcomes are historical evidence. "dispatched" may mean partial input, "sent" is unverified, "confirmed" verifies an intermediate check and "written" records a matching readback. None establishes task completion.
Recheck the current target and actual state. Preserve human edits and completed work. Resolve uncertain outcomes before acting or reporting success.
${JSON.stringify(history)}`
  }
}
