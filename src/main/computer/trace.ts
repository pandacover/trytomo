// Per reply. Only fixed categories, elapsed times and counters cross the file boundary.
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { EFFORTS, type Effort } from '@shared/models'
import { decisionReasons, type Decision } from './decision'

export const task = z.enum(['draft', 'form', 'switch', 'search', 'document', 'nonvisual', 'browser', 'review', 'excalidraw', 'resolve'])
const platform = z.enum(['windows', 'macos', 'linux'])
const transport = z.enum(['http', 'websocket', 'incremental', 'fallback'])
const skip = z.enum(['pixels', 'unverified', 'failed', 'replan', 'permission', 'steering', 'unavailable', 'guard', 'alreadySet', 'stopped', 'incomplete'])
type Skip = z.infer<typeof skip>
const ms = z.number().nonnegative()
const count = z.int().nonnegative()
const actions = z.strictObject({
  proposed: count, executed: count, verified: count, skipped: count,
  skipReasons: z.partialRecord(skip, count)
})
export type ActionCounts = z.infer<typeof actions>
const emptyActions = () => ({ proposed: 0, executed: 0, verified: 0, skipped: 0, skipReasons: {} })
export const desktopDecision = z.strictObject({
  reason: z.enum(decisionReasons),
  platform,
  outcome: z.enum(['allowed', 'approved', 'blocked', 'uncertain']),
  inspections: z.union([z.literal(0), z.literal(1)]),
  elapsedMs: ms
})
const signal = z.enum(['loaded', 'dialog', 'focus', 'target'])
const response = z.strictObject({
  observationAgeMs: z.array(ms).optional(),
  changes: z.partialRecord(signal, count).optional(),
  model: z.enum(['gpt-6.3-astra', 'gpt-6.1-terra', 'other']).optional(),
  // Start is relative to reply setup. Other milestones are offsets from this
  // model call's start. A retry invalidates the single-attempt breakdown.
  startMs: ms.optional(), sentMs: ms.optional(), headersMs: ms.optional(),
  firstEventMs: ms.optional(), completedMs: ms.optional(), upgradeMs: ms.optional(),
  discovery: z.boolean().optional(), snapshot: z.boolean().optional(),
  browserCaptureMs: ms.optional(),
  effort: z.enum(EFFORTS).nullable().optional(),
  transport: transport.optional(),
  tokens: z.strictObject({ input: count, cached: count.optional(), output: count, reasoning: count.optional() }).optional(),
  localStepMs: z.array(ms).optional(),
  decisions: z.array(desktopDecision).optional(),
  firstTokenMs: ms.nullable(), planMs: ms.nullable(),
  permissionMs: ms, userWaitMs: ms, executionMs: ms, verificationMs: ms, settleMs: ms,
  captureMs: ms, encodingMs: ms.nullable(),
  // Existing files store desktop counters directly on the response.
  ...actions.shape, browser: actions.default(emptyActions),
  retries: count, captures: count, mismatches: count, staleGuards: count, inputAfterStop: count
})
type Response = z.infer<typeof response>
type Phase = 'permissionMs' | 'executionMs' | 'verificationMs' | 'settleMs' | 'captureMs' | 'browserCaptureMs'

const initialRead = z.strictObject({
  source: z.enum(['browser', 'computer']),
  result: z.enum(['included', 'unavailable', 'timeout', 'stale']),
  captureMs: ms.optional(), elapsedMs: ms
})
export const liveRun = z.strictObject({
  source: z.literal('live'), task,
  platform: platform.optional(),
  initialRead: initialRead.optional(),
  toolWaitMs: ms.optional(),
  firstActionMs: ms.nullable().optional(), betweenActionsMs: z.array(ms).optional(),
  firstActivityMs: ms.nullable(), firstObservationMs: ms.nullable(), firstVerifiedMs: ms.nullable(), totalMs: ms,
  responses: z.array(response),
  // Optional ground truth from an independent observer, never inferred from a model reply.
  review: z.strictObject({
    success: z.boolean(), wrongTargets: count, staleObservations: count.optional(), inputAfterStop: count.optional(),
    wrongActions: count.optional(), falsePauses: count.optional()
  }).optional()
})
export type RunMetrics = Omit<z.infer<typeof liveRun>, 'source' | 'task' | 'review'>

export class ComputerTrace {
  private readonly start = performance.now()
  private modelStart = 0
  private initialRead?: z.infer<typeof initialRead>
  initial(source: 'browser' | 'computer', result: z.infer<typeof initialRead>['result'], captureMs: number | undefined, elapsedMs: number) {
    this.initialRead = { source, result, captureMs, elapsedMs }
  }
  private toolWaitMs?: number
  private waiting: number | null = null
  private firstActivityMs: number | null = null
  private firstObservationMs: number | null = null
  private firstVerifiedMs: number | null = null
  private firstActionMs: number | null = null
  private lastAction: number | null = null
  private readonly betweenActionsMs: number[] = []
  private readonly responses: Response[] = []
  private pending: 'desktop' | 'browser' | null = null
  private get row() { return this.responses.at(-1) }

  private readonly observed: Partial<Record<'desktop' | 'browser', number>> = {}
  boundary(kind: 'desktop' | 'browser', at = performance.now()) {
    this.observed[kind] = at
  }
  change(reason: z.infer<typeof signal>) {
    if (!this.row) return
    const changes = this.row.changes ??= {}
    changes[reason] = (changes[reason] ?? 0) + 1
  }
  activity() { this.firstActivityMs ??= performance.now() - this.start }
  observation() { this.firstObservationMs ??= performance.now() - this.start }

  waitForTools() {
    const start = performance.now()
    return () => { this.toolWaitMs = performance.now() - start }
  }
  model(model?: string, effort?: Effort | null) {
    this.closePlan('incomplete')
    this.modelStart = performance.now()
    this.responses.push({
      startMs: this.modelStart - this.start,
      ...(model && { model: model === 'gpt-6.3-astra' || model === 'gpt-6.1-terra' ? model : 'other', effort: effort ?? null }),
      firstTokenMs: null, planMs: null, permissionMs: 0, userWaitMs: 0,
      executionMs: 0, verificationMs: 0, settleMs: 0, captureMs: 0, encodingMs: null,
      ...emptyActions(), browser: emptyActions(),
      retries: 0, captures: 0, mismatches: 0, staleGuards: 0, inputAfterStop: 0
    })
  }
  milestone(key: 'sentMs' | 'headersMs' | 'firstEventMs' | 'completedMs') {
    if (this.row && !this.row.retries) this.row[key] ??= performance.now() - this.modelStart
  }
  upgrade(duration: number) { if (this.row) this.row.upgradeMs = duration }
  tool(name: string) {
    if (!this.row) return
    if (name === 'ToolSearch') this.row.discovery = true
    if (name === 'mcp__browser__snapshot') this.row.snapshot = true
  }
  transport(value: z.infer<typeof transport>) {
    if (this.row) this.row.transport = value
  }
  usage(raw?: Record<string, unknown>) {
    if (!this.row || !raw) return
    // Provider input includes cached tokens. Output includes reasoning.
    const parsed = response.shape.tokens.safeParse({
      input: raw.input_tokens, output: raw.output_tokens,
      cached: (raw.input_tokens_details as { cached_tokens?: unknown })?.cached_tokens,
      reasoning: (raw.output_tokens_details as { reasoning_tokens?: unknown })?.reasoning_tokens
    })
    if (parsed.success) this.row.tokens = parsed.data
  }
  token() { if (this.row) this.row.firstTokenMs ??= performance.now() - this.modelStart }
  plan(proposed: number, browser = 0) {
    if (!this.row) return
    this.row.planMs = performance.now() - this.modelStart
    this.row.proposed = proposed
    this.row.browser.proposed = browser
  }
  decision(value: Decision) {
    const row = this.row
    if (!row) return
    const parsed = desktopDecision.safeParse(value)
    if (parsed.success) (row.decisions ??= []).push(parsed.data)
  }
  retry() { if (this.row) this.row.retries++ }
  stale() { if (this.row) this.row.staleGuards++ }
  verdict(result: 'verified' | 'mismatch' | 'unknown', kind: 'desktop' | 'browser' = 'desktop') {
    if (!this.row) return
    if (result === 'verified') {
      this.firstVerifiedMs ??= performance.now() - this.start
      const counters = kind === 'browser' ? this.row.browser : this.row
      counters.verified++
    }
    if (result === 'mismatch') this.row.mismatches++
    if (result !== 'unknown') this.observation()
  }

  // Inputs run serially. Multiple native calls or Chromium events can belong
  // to one action. A blocked preflight or idempotent no-op sent no input.
  beginAction(kind: 'desktop' | 'browser' = 'desktop') {
    this.pending = kind
    const row = this.row
    if (!row) return
    const counters = kind === 'browser' ? row.browser : row
    const before = counters.executed
    const start = performance.now()
    const wait = row.userWaitMs
    return () => {
      if (counters.executed > before)
        (row.localStepMs ??= []).push(Math.max(0, performance.now() - start - (row.userWaitMs - wait)))
    }
  }
  input(stopped: boolean, kind: 'desktop' | 'browser' = 'desktop', dispatched = performance.now()) {
    const row = this.row
    if (!row) return
    if (stopped) row.inputAfterStop++
    if (this.pending !== kind) return
    const observed = this.observed[kind]
    if (observed != null && dispatched >= observed) (row.observationAgeMs ??= []).push(dispatched - observed)
    this.firstActionMs ??= dispatched - this.start
    if (this.lastAction !== null) this.betweenActionsMs.push(dispatched - this.lastAction)
    this.lastAction = dispatched
    const counters = kind === 'browser' ? row.browser : row
    counters.executed++
    this.pending = null
  }
  skip(reason: Skip) {
    const row = this.row
    if (!row || !this.pending) return
    const counters = this.pending === 'browser' ? row.browser : row
    this.pending = null
    counters.skipped++
    counters.skipReasons[reason] = (counters.skipReasons[reason] ?? 0) + 1
  }
  private closePlan(reason: Skip) {
    const row = this.row
    if (!row) return
    this.userWait(false)
    for (const counters of [row, row.browser]) {
      const rest = counters.proposed - counters.executed - counters.skipped
      if (rest > 0) {
        counters.skipped += rest
        counters.skipReasons[reason] = (counters.skipReasons[reason] ?? 0) + rest
      }
    }
    this.pending = null
  }

  userWait(on: boolean) {
    if (on) {
      this.activity()
      this.waiting ??= performance.now()
    } else if (this.waiting !== null) {
      if (this.row) this.row.userWaitMs += performance.now() - this.waiting
      this.waiting = null
    }
  }
  time(phase: Phase) {
    const row = this.row
    const start = performance.now()
    const wait = row?.userWaitMs ?? 0
    return () => {
      if (row) row[phase] = (row[phase] ?? 0) + Math.max(0, performance.now() - start - (row.userWaitMs - wait))
    }
  }
  // Count native calls only. Stop can still cancel a shot while the overlay is being hidden.
  async capture<T>(shoot: (onEncode: (elapsed: number) => void) => Promise<T>): Promise<T> {
    const row = this.row
    if (row) row.captures++
    const end = this.time('captureMs')
    try {
      return await shoot(elapsed => {
        if (row) row.encodingMs = (row.encodingMs ?? 0) + elapsed
      })
    } finally { end() }
  }
  finish(stopped = false): RunMetrics {
    this.closePlan(stopped ? 'stopped' : 'incomplete')
    return {
      initialRead: this.initialRead, toolWaitMs: this.toolWaitMs, firstActionMs: this.firstActionMs, betweenActionsMs: this.betweenActionsMs,
      firstActivityMs: this.firstActivityMs, firstObservationMs: this.firstObservationMs,
      firstVerifiedMs: this.firstVerifiedMs, totalMs: performance.now() - this.start, responses: this.responses
    }
  }
}

export function liveTrace() {
  const value = process.env.TOMO_COMPUTER_TRACE
  if (!value) return
  const selected = task.safeParse(value)
  if (!selected.success) return
  const trace = new ComputerTrace()
  return {
    trace,
    async save(root: string, stopped: boolean) {
      try {
        const host = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform
        const row = liveRun.parse({ source: 'live', task: selected.data, platform: host, ...trace.finish(stopped) })
        await appendFile(join(root, 'computer-traces.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 })
      } catch {
        // Don't log parser details, paths or errors. Tracing must never fail the worker.
        console.warn('Could not save computer timing metrics.')
      }
    }
  }
}
