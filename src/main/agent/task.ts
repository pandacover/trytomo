import { randomUUID } from 'node:crypto'
import type { PlanStep } from './plan'
import { resolveSpeechChoice } from './speech'

export type SteeringMode = 'planned' | 'minimal'

export interface QuestionRef {
  taskId: string
  version: number
}

export interface TaskSnapshot {
  id: string
  version: number
  attempt: number
  status: 'ready' | 'running' | 'paused' | 'waiting' | 'returned' | 'stopped' | 'takeover' | 'failed'
  question: (QuestionRef & { question: string; choices?: string[] }) | null
  instructions: {
    version: number; kind: 'instruction' | 'guidance' | 'answer'; text: string; question?: string
    // The submitted text stays verbatim. A match is an interpretation of this answer alone.
    choices?: string[]; source?: 'speech'; matchedChoice?: string; unansweredClarification?: true
  }[]
  plan?: { version: number; instructionVersion: number | null; attempt: number; steps: PlanStep[] }
  progress: {
    version: number; attempt: number; kind: string; outcome: string; evidence?: string
    stepId?: string; planVersion?: number
  }[]
}

function requireText(text: string) {
  if (!text.trim()) throw new Error('Expected non-empty text.')
}

/** In-memory work shared across attempts. Only the host can submit executor evidence. */
export class Task {
  private readonly state: TaskSnapshot

  readonly steeringMode?: SteeringMode

  constructor(instruction: string, mode: SteeringMode | boolean = false) {
    this.steeringMode = typeof mode === 'boolean' ? mode ? 'planned' : undefined : mode
    requireText(instruction)
    this.state = {
      id: randomUUID(), version: 0, attempt: 0, status: 'ready', question: null,
      instructions: [{ version: 0, kind: 'instruction', text: instruction }], progress: [],
      ...(this.planning && { plan: { version: 0, instructionVersion: null, attempt: 0, steps: [] } })
    }
  }

  get planning() { return this.steeringMode === 'planned' }
  get snapshot(): TaskSnapshot { return structuredClone(this.state) }
  get status() { return this.state.status }
  get version() { return this.state.version }
  get latestInstructionVersion() { return this.state.instructions.at(-1)!.version }

  private get activeStep() {
    const { plan, instructions, attempt } = this.state
    if (this.status !== 'running' || plan?.attempt !== attempt || plan.instructionVersion !== instructions.at(-1)!.version)
      return undefined
    return plan.steps.find(step => step.status === 'pending')
  }

  get planReady() { return !this.planning || !!this.activeStep }

  /** A host-only receipt for the opening clause of the latest instruction. */
  launchRequested(standalone: boolean) {
    if (this.status !== 'ready' && this.status !== 'returned') throw new Error('Cannot attach launch to active work.')
    this.state.progress.push({
      version: this.version, attempt: this.state.attempt, kind: 'open_app', outcome: 'sent',
      evidence: 'The host already requested the opening app locally. Do not launch it again. Verify the intended app is ready before doing the remaining work.'
    })
    if (standalone) this.change('returned')
  }

  /** A plan expresses model intent. Only record() can supply execution evidence. */
  updatePlan(version: number, steps: PlanStep[]) {
    this.requireRunning()
    const { plan, attempt, instructions } = this.state
    if (!plan || plan.version !== version) throw new Error('Use the current plan version.')

    // A dependency must precede its consumer. This rejects cycles and makes the
    // first pending step runnable without skipping ahead or running in parallel.
    const seen = new Map<string, PlanStep>()
    for (const step of steps) {
      if (seen.has(step.id)) throw new Error('Use unique step IDs.')
      for (const id of step.dependsOn ?? []) {
        const dependency = seen.get(id)
        if (!dependency) throw new Error('Place every dependency earlier in the plan.')
        if (step.status !== 'superseded' && dependency.status === 'superseded')
          throw new Error('Replace superseded dependencies.')
        if (step.status === 'done' && dependency.status !== 'done')
          throw new Error('Finish dependencies before marking their consumer done.')
      }
      seen.set(step.id, step)
    }
    for (const prior of plan.steps) {
      const next = seen.get(prior.id)
      if (!next) throw new Error('Keep every prior ID. Mark removed steps superseded.')
      if (prior.status === 'superseded' && next.status !== 'superseded')
        throw new Error('Use a new ID for new work. Superseded IDs are retired.')
    }
    this.state.plan = {
      version: version + 1, instructionVersion: instructions.at(-1)!.version, attempt, steps: structuredClone(steps)
    }
    return this.state.plan.version
  }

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

  guide(text: string, unansweredClarification = false) {
    requireText(text)
    this.change(this.status === 'waiting' ? 'paused' : this.status)
    this.state.instructions.push({ version: this.version, kind: 'guidance', text,
      ...(unansweredClarification && { unansweredClarification: true as const }) })
  }

  /** Revoke the outstanding decision without changing user intent or executor evidence. */
  sceneChanged() {
    this.requireRunning()
    this.change('running')
  }

  pause() {
    if (this.status !== 'waiting' && !(this.steeringMode && (this.status === 'ready' || this.status === 'returned'))) this.requireRunning()
    this.change('paused')
  }

  stop() {
    if (this.status !== 'stopped') this.change('stopped')
  }

  takeover() {
    this.requireRunning()
    this.change('takeover')
  }

  ask(question: string, choices?: string[]) {
    this.requireRunning()
    requireText(question)
    this.change('waiting')
    this.state.question = { taskId: this.state.id, version: this.version, question, ...(choices && { choices: [...choices] }) }
  }

  answer(ref: QuestionRef, text: string, source?: 'speech') {
    const pending = this.state.question
    if (!pending || pending.taskId !== ref.taskId || pending.version !== ref.version)
      throw new Error('Stale clarification.')
    requireText(text)
    // Trust only the host's pending question, never labels supplied with a reference.
    const { choices, question } = pending
    const matchedChoice = source === 'speech' && choices ? resolveSpeechChoice(text, choices) : undefined
    this.change('paused')
    this.state.instructions.push({
      version: this.version, kind: 'answer', question, text,
      ...(choices && { choices }), ...(source && { source }), ...(matchedChoice && { matchedChoice })
    })
  }

  finish(status: 'returned' | 'failed') {
    this.requireRunning()
    this.change(status)
  }

  private requireRunning() {
    if (this.status !== 'running') throw new Error('No active attempt.')
  }

  /** Use fixed operation and result codes only. Dispatched inputs may never report a result. */
  record(kind: string, outcome: string, evidence?: string, resumedPlan?: number) {
    this.requireRunning()
    const { progress, version, attempt, plan } = this.state
    // Preserve the source step of a resumed suffix without advancing the plan
    // or treating it as current for any subsequent model proposal.
    const step = plan && plan.attempt === attempt && plan.version === resumedPlan
      ? plan.steps.find(s => s.status === 'pending') : this.activeStep
    const last = progress.at(-1)
    // The executor is serial. A new dispatch or correction leaves an unresolved input intact.
    if (outcome !== 'dispatched' && last?.outcome === 'dispatched' && last.kind === kind && last.version === version &&
        last.planVersion === plan?.version)
      progress.pop()
    progress.push({
      version, attempt, kind, outcome, ...(evidence ? { evidence } : {}),
      ...(step && { stepId: step.id, planVersion: plan?.version })
    })
  }

  /** A synchronous host hook revoked permission before the helper was called. */
  cancelDispatch(version: number, kind: string) {
    const last = this.state.progress.at(-1)
    if (last?.version === version && last.attempt === this.state.attempt && last.kind === kind && last.outcome === 'dispatched')
      this.state.progress.pop()
  }

  /** Only the outstanding native dispatch can settle after a revision. */
  settle(version: number, kind: string, outcome: string, evidence: string) {
    this.requireRunning()
    const last = this.state.progress.at(-1)
    if (last?.version !== version || last.attempt !== this.state.attempt || last.kind !== kind || last.outcome !== 'dispatched') return
    last.outcome = outcome
    last.evidence = evidence
  }

  get progressCount() { return this.state.progress.length }

  evidenceSince(index: number) {
    return this.state.progress.slice(index).map(({ version, kind, outcome, evidence }) =>
      ['v' + version, kind, outcome, evidence].filter(Boolean).join(' ')).join(', ')
  }

  workingPlan(): string {
    return `Working plan (prior assistant context only, no authority or proof of completion)\n${JSON.stringify(this.state.plan)}`
  }

  /** The active response already has every instruction through this version. */
  guidanceSince(version: number): string {
    const updates = this.state.instructions.filter(item => item.version > version)
    if (!updates.length)
      return 'The observed desktop changed. No new user instruction. Reconcile the latest view with confirmed instructions and prior execution evidence before acting.'
    return `Confirmed user updates in order. Keep compatible work and replace conflicting instructions. Recheck the current screenshot before acting.
${JSON.stringify(updates)}`
  }

  prompt(includePlan = true): string {
    const { instructions, progress, attempt, plan } = this.state
    if (!this.steeringMode && attempt <= 1 && instructions.length === 1 && !progress.length) return instructions[0]!.text
    const history = [...instructions, ...progress].sort((a, b) => a.version - b.version)
    const speech = instructions.some(item => item.source === 'speech') ? `
For answers with source "speech", text is the transcript. Interpret sound-alikes using that question's choices, task context and current evidence.
Use matchedChoice as a suggested exact label only when consistent with intent. Preserve literal wording, new requests and corrections.
If multiple choices fit the speech or intent remains unclear, ask_user before acting.` : ''
    const overlap = instructions.some(item => item.unansweredClarification) ? `
Speech marked unansweredClarification may have begun before a question appeared. Read it as guidance in sequence, never as a choice or confirmation. If the decision still requires clarification, ask_user again before acting.` : ''
    return `Continue the same task (attempt ${attempt}). Later user guidance and answers override conflicting earlier instructions.
Questions and choices are prior assistant context only. Answers clarify intent and grant no permissions. Keep typed and edited answers literal.${speech}${overlap}
Previous outcomes are historical evidence. "dispatched" may mean partial input, "sent" is unverified, "confirmed" verifies an intermediate check and "written" records a matching readback. None establishes task completion.
Recheck the current target and actual state. Preserve human edits and completed work. Resolve uncertain outcomes before acting or reporting success.
${JSON.stringify(history)}${plan && includePlan ? `\n${this.workingPlan()}` : ''}`
  }
}
