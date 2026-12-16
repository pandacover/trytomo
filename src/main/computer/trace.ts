// Per reply. Only fixed categories, elapsed times and counters cross the file boundary.
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { EFFORTS, type Effort } from '@shared/models'
import { decisionReasons, type Decision } from './decision'
import { nativeCauses, nativePhases, type NativeStep } from './platform/types'
import type { VerificationResult } from './verification'

export const task = z.enum(['draft', 'form', 'switch', 'search', 'document', 'editor'])
const skip = z.enum(['pixels', 'unverified', 'failed', 'replan', 'permission', 'steering', 'unavailable', 'guard', 'alreadySet', 'stopped', 'incomplete'])
type Skip = z.infer<typeof skip>
const ms = z.number().nonnegative()
const count = z.int().nonnegative()
const nativeStep = z.strictObject({
  phase: z.enum(nativePhases), path: z.enum(['ax', 'pixel']).optional(),
  cause: z.enum(nativeCauses).optional(), ordinal: z.int().min(1).max(3).optional(), elapsedMs: ms
})
const verification = z.strictObject({
  verdict: z.enum(['verified', 'mismatch', 'unknown']),
  reason: z.enum(['timeout', 'stale_reference', 'state_unavailable', 'observed_mismatch']).optional()
})
const actions = z.strictObject({
  proposed: count, executed: count, verified: count, skipped: count,
  skipReasons: z.partialRecord(skip, count)
})
export type ActionCounts = z.infer<typeof actions>
const emptyActions = () => ({ proposed: 0, executed: 0, verified: 0, skipped: 0, skipReasons: {} })
export const desktopDecision = z.strictObject({
  reason: z.enum(decisionReasons),
  platform: z.enum(['windows', 'macos', 'linux']),
  outcome: z.enum(['allowed', 'approved', 'blocked', 'uncertain']),
  inspections: z.union([z.literal(0), z.literal(1)]),
  elapsedMs: ms
})
const response = z.strictObject({
  effort: z.enum(EFFORTS).optional(),
  costUsd: z.number().nonnegative().optional(),
  native: z.array(nativeStep).optional(),
  checks: z.array(verification).optional(),
  decisions: z.array(desktopDecision).optional(),
  firstTokenMs: ms.nullable(), planMs: ms.nullable(),
  permissionMs: ms, userWaitMs: ms, executionMs: ms, verificationMs: ms, settleMs: ms,
  captureMs: ms, encodingMs: ms.nullable(),
  // Existing files store desktop counters directly on the response.
  ...actions.shape, browser: actions.default(emptyActions),
  retries: count, captures: count, mismatches: count, staleGuards: count, inputAfterStop: count
})
type Response = z.infer<typeof response>
type Phase = 'permissionMs' | 'executionMs' | 'verificationMs' | 'settleMs' | 'captureMs'

export const liveRun = z.strictObject({
  source: z.literal('live'), task,
  firstActivityMs: ms.nullable(), firstObservationMs: ms.nullable(), firstVerifiedMs: ms.nullable(), totalMs: ms,
  responses: z.array(response),
  // Optional ground truth from an independent observer, never inferred from a model reply.
  review: z.strictObject({ success: z.boolean(), wrongTargets: count, staleObservations: count, inputAfterStop: count, handoffs: count.optional() }).optional()
})
export type RunMetrics = Omit<z.infer<typeof liveRun>, 'source' | 'task' | 'review'>

export class ComputerTrace {
  private readonly start = performance.now()
  private modelStart = 0
  private waiting: number | null = null
  private firstActivityMs: number | null = null
  private firstObservationMs: number | null = null
  private firstVerifiedMs: number | null = null
  private readonly responses: Response[] = []
  private pending: 'desktop' | 'browser' | null = null
  private get row() { return this.responses.at(-1) }

  activity() { this.firstActivityMs ??= performance.now() - this.start }
  observation() { this.firstObservationMs ??= performance.now() - this.start }

  model(effort?: Effort) {
    this.closePlan('incomplete')
    this.responses.push({
      ...(effort && { effort }),
      firstTokenMs: null, planMs: null, permissionMs: 0, userWaitMs: 0,
      executionMs: 0, verificationMs: 0, settleMs: 0, captureMs: 0, encodingMs: null,
      ...emptyActions(), browser: emptyActions(),
      retries: 0, captures: 0, mismatches: 0, staleGuards: 0, inputAfterStop: 0
    })
    this.modelStart = performance.now()
  }
  pricedCall(costUsd: number) {
    if (this.row && Number.isFinite(costUsd) && costUsd >= 0) this.row.costUsd = costUsd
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
  // Bind the callback to this response. A late helper must not write into the next one.
  nativeRecorder() {
    const row = this.row
    if (!row) return
    return (value: NativeStep) => {
      const parsed = nativeStep.safeParse(value)
      if (parsed.success) (row.native ??= []).push(parsed.data)
    }
  }
  verification(value: VerificationResult) {
    const row = this.row
    if (!row) return
    const parsed = verification.safeParse(value)
    if (parsed.success) (row.checks ??= []).push(parsed.data)
  }
  retry() { if (this.row) this.row.retries++ }
  stale() { if (this.row) this.row.staleGuards++ }
  verdict(result: 'verified' | 'mismatch' | 'unknown') {
    if (!this.row) return
    if (result === 'verified') {
      this.firstVerifiedMs ??= performance.now() - this.start
      this.row.verified++
    }
    if (result === 'mismatch') this.row.mismatches++
    if (result !== 'unknown') this.observation()
  }

  // Inputs run serially. Multiple native calls or Chromium events can belong
  // to one action. A blocked preflight or idempotent no-op sent no input.
  beginAction(kind: 'desktop' | 'browser' = 'desktop') { this.pending = kind }
  input(stopped: boolean, kind: 'desktop' | 'browser' = 'desktop') {
    const row = this.row
    if (!row) return
    if (stopped) row.inputAfterStop++
    if (this.pending !== kind) return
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
      if (row) row[phase] += Math.max(0, performance.now() - start - (row.userWaitMs - wait))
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
        const row = liveRun.parse({ source: 'live', task: selected.data, ...trace.finish(stopped) })
        await appendFile(join(root, 'computer-traces.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 })
      } catch {
        // Don't log parser details, paths or errors. Tracing must never fail the worker.
        console.warn('Could not save computer timing metrics.')
      }
    }
  }
}
