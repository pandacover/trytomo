// Local scoring only. Select measurements and fixed codes explicitly, never export a raw row.
import { z } from 'zod'
import { reuseReasons } from '../../../src/main/agent/runtime/types'
import { COMPUTER_EFFORT, COMPUTER_MODEL } from '../../../src/main/computer/run'

const count = z.int().nonnegative()
const trial = z.strictObject({
  platform: z.enum(['windows', 'macos']),
  scenario: z.enum(['addition', 'correction', 'burst']),
  round: z.int().min(1).max(3),
  prompt: z.enum(['baseline', 'example']),
  log: z.string(),
  // Judged on the disposable canvas, independently of tool receipts.
  editMs: count.nullable(),
  longestStallMs: count.nullable(),
  verified: z.boolean().nullable(),
  stale: z.boolean().nullable(),
  replay: z.boolean().nullable(),
  overwrite: z.boolean().nullable(),
  falsePause: z.boolean().nullable()
})
type Trial = z.infer<typeof trial>

export function schedule(): Trial[] {
  const trials: Trial[] = []
  for (const platform of trial.shape.platform.options) {
    for (let round = 1; round <= 3; round++) {
      for (const scenario of trial.shape.scenario.options) {
        const order = [...trial.shape.prompt.options]
        if (trials.length / 2 % 2) order.reverse()
        for (const prompt of order) trials.push({
          platform, scenario, round, prompt, log: '', editMs: null, longestStallMs: null,
          verified: null, stale: null, replay: null, overwrite: null, falsePause: null
        })
      }
    }
  }
  return trials
}

const row = z.object({
  event: z.string(), run: count.optional(), request: count.optional(), desktop: z.string().optional(), planPrompt: z.string().optional(),
  planAction: z.boolean().optional(), planReply: z.boolean().optional(), strokeBatch: z.boolean().optional(),
  turn: count.optional(), version: count.optional(), elapsedMs: count.nullish(), durationMs: count.nullish(),
  calls: z.array(z.object({
    id: z.string(), name: z.string(), computer: z.boolean().optional()
  })).optional(),
  callId: z.string().optional(), status: z.string().optional(),
  category: z.unknown().optional(), path: z.unknown().optional(), reason: z.unknown().optional(), kind: z.unknown().optional(),
  permissions: z.object({ input: z.boolean(), screenshots: z.boolean() }).optional(),
  taskId: z.string().optional(), model: z.string().optional(), effort: z.string().nullish(),
  usage: z.unknown().optional(), outcome: z.string().optional(), pairing: z.string().nullish(),
  detectedToCommitMs: count.nullish(), nativeStopToReleaseMs: count.nullish()
})
type Row = z.infer<typeof row>
const nested = (call: NonNullable<Row['calls']>[number]) =>
  call.name === 'mcp__plan__update_plan' && call.computer === true
async function readLog(path: string) {
  return (await Bun.file(path).text()).trim().split('\n').map(line => row.parse(JSON.parse(line)))
}
const usage = z.object({ inputTokens: count, outputTokens: count })
function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const i = Math.floor(sorted.length / 2)
  return !i ? sorted[0] ?? null : sorted.length % 2 ? sorted[i]! : (sorted[i - 1]! + sorted[i]!) / 2
}

// The executor is serial. A retained decision can reject several calls on order
// alone, but it consumes just one request and permits just one next decision.
function validationSummary(logs: Row[][]) {
  let retained = 0, evaluated = 0, rejected = 0, rejectedDecisions = 0
  let missingPaths = 0, wrongTypePaths = 0, unknownPathsReason = 0
  let knownGenerationMs = 0, missingGenerationTimes = 0, knownGenerationTokens = 0, missingGenerationUsage = 0
  let acceptedNextDecision = 0, repeated = 0, superseded = 0, interrupted = 0, unresolved = 0
  let recovered = 0
  const recoveryTimes: number[] = []
  for (const events of logs) {
    let start: Row | undefined, end: Row | undefined, response: Row | undefined
    let pending: { firstMs: Row['elapsedMs']; lastTurn: number } | undefined
    const calls = new Set<string>()
    let rejectedHere = false
    for (const e of events) {
      if (e.event === 'run.start' || e.event === 'run.end' || e.event === 'run.stop' ||
          e.event === 'decision.invalidate' || e.event === 'model.discard') {
        if (pending) {
          if (e.event === 'decision.invalidate' || e.event === 'model.discard') superseded++
          else if (e.event === 'run.stop') interrupted++
          else unresolved++
        }
        pending = undefined
        start = undefined
      }
      if (e.event === 'model.start') {
        // A missing turn or an unevaluated computer call makes attribution
        // uncertain. Never bridge the gap to a later accepted proposal.
        if (pending && (calls.size || !response?.calls || start?.run !== e.run || start?.turn === undefined ||
            start.turn + 1 !== e.turn || e.version === undefined || start.version !== e.version)) {
          unresolved++
          pending = undefined
        }
        start = e
        response = end = undefined
        calls.clear()
        rejectedHere = false
      }
      if (e.event === 'model.end') end = e
      if (e.event === 'model.response') {
        response = e
        for (const call of e.calls ?? []) if (call.name === 'mcp__computer__computer' || nested(call)) {
          retained++
          calls.add(call.id)
        }
      }
      if (e.event !== 'computer.validation' || !e.callId || !start || !response ||
          e.run === undefined || e.turn === undefined || e.request === undefined ||
          e.run !== start.run || e.turn !== start.turn || e.run !== response.run || e.turn !== response.turn ||
          e.request !== response.request || (e.version !== undefined && e.version !== start.version) ||
          (e.status !== 'rejected' && e.status !== 'accepted') || !calls.delete(e.callId)) continue
      evaluated++
      if (e.status === 'rejected') {
        rejected++
        if (e.kind === 'pointer_path' && e.category === 'invalid_type' &&
            typeof e.path === 'string' && /^actions\[\d+\]\.paths$/.test(e.path)) {
          if (e.reason === 'missing') missingPaths++
          else if (e.reason === 'wrong_type') wrongTypePaths++
          else unknownPathsReason++
        }
        if (rejectedHere) continue
        rejectedHere = true
        rejectedDecisions++
        const generation = end?.run === e.run && end.turn === e.turn && end.request === e.request &&
          end.outcome === 'completed' ? end : undefined
        if (generation?.durationMs != null) knownGenerationMs += generation.durationMs
        else missingGenerationTimes++
        const tokens = usage.safeParse(generation?.usage)
        if (tokens.success) knownGenerationTokens += tokens.data.inputTokens + tokens.data.outputTokens
        else missingGenerationUsage++
        if (pending) {
          repeated++
          pending.lastTurn = e.turn
        } else pending = { firstMs: e.elapsedMs, lastTurn: e.turn }
      } else if (pending && e.turn > pending.lastTurn) {
        if (pending.lastTurn + 1 === e.turn) acceptedNextDecision++
        recovered++
        if (e.elapsedMs != null && pending.firstMs != null && e.elapsedMs >= pending.firstMs)
          recoveryTimes.push(e.elapsedMs - pending.firstMs)
        pending = undefined
      }
    }
    if (pending) unresolved++
  }
  return {
    retained, evaluated, unevaluated: retained - evaluated, rejected, rejectionRate: evaluated ? rejected / evaluated : null,
    missingPaths, wrongTypePaths, unknownPathsReason,
    rejectedDecisions, knownGenerationMs, missingGenerationTimes, knownGenerationTokens, missingGenerationUsage,
    acceptedNextDecision, acceptedNextProposal: recovered, repeated, superseded, interrupted, unresolved,
    bursts: rejectedDecisions - repeated, recovered, knownRecoveryMs: recoveryTimes.reduce((n, ms) => n + ms, 0),
    medianRecoveryMs: median(recoveryTimes), missingRecoveryTimes: recovered - recoveryTimes.length
  }
}

export async function scoreValidation(path: string) {
  return validationSummary([await readLog(path)])
}

// Programmatic hosts can submit a task without a microphone or listen.commit.
// Count retained proposals apart from stale replies, validation and delivery.
export async function scorePlans(path: string) {
  const events = await readLog(path)
  const starts = events.filter(e => e.event === 'run.start')
  const first = starts[0]
  if (!first?.taskId || !first.planPrompt || starts.some(e => e.taskId !== first.taskId ||
      e.strokeBatch !== first.strokeBatch || e.planAction !== first.planAction || e.planReply !== first.planReply || e.planPrompt !== first.planPrompt))
    throw new Error('Expected one planned task with consistent experiment settings.')
  const key = (e: Row) => [e.run, e.turn, e.request].join('/')
  const responses = new Map(events.filter(e => e.event === 'model.response').map(e => [key(e), e]))
  const proposals = events.filter(e => e.event === 'model.end' && responses.has(key(e)))
  function group(pairing: string, combined = false) {
    const matches = proposals.filter(e => e.pairing === pairing &&
      !!responses.get(key(e))?.calls?.some(nested) === combined)
    const times = matches.flatMap(e => e.durationMs ?? [])
    return { count: matches.length, knownGenerationMs: times.reduce((a, b) => a + b, 0),
      missingGenerationTimes: matches.length - times.length }
  }
  const countEvent = (event: string, status?: string) =>
    events.filter(e => e.event === event && (!status || e.status === status)).length
  return {
    planAction: first.planAction ?? null, planReply: first.planReply ?? null, strokeBatch: first.strokeBatch ?? null,
    strokeBatches: { proposed: countEvent('computer.strokes', 'proposed'), accepted: countEvent('computer.strokes', 'accepted') },
    runs: starts.length, runsEnded: countEvent('run.end'), requests: countEvent('model.request'),
    discarded: countEvent('model.discard'), standalone: group('plan-only'), paired: group('plan-action'),
    nested: group('plan-action', true), withReply: group('plan-reply'),
    repliesAccepted: countEvent('plan.reply', 'accepted'), repliesRejected: countEvent('plan.reply', 'rejected'),
    dispatches: events.filter(e => e.event === 'desktop.action' && e.outcome === 'dispatched').length,
    validation: validationSummary([events])
  }
}

// Project only allowlisted fields from the private timeline. A retry within
// one decision has its own request number and may have no reported usage.
const requestKey = { run: count, turn: count, request: count }
const requestMetrics = z.object({
  ...requestKey, transport: z.enum(['http', 'websocket']), incremental: z.boolean(),
  reuseReason: z.enum(reuseReasons).nullish().catch(null),
  socketReused: z.boolean().optional(), contextRefreshed: z.boolean().optional(),
  fullInputItems: count.optional(), prefixItems: count.optional(), matchedItems: count.nullish(),
  inputItems: count, payloadBytes: count, prepareMs: count.optional()
})
const endMetrics = z.object({
  ...requestKey, outcome: z.enum(['completed', 'failed', 'aborted', 'incomplete']),
  durationMs: count.nullable(), firstOutputMs: count.nullable(),
  usage: usage.extend({ cachedTokens: count.nullable() }).nullable()
})
export async function scoreTransport(path: string) {
  const requests = []
  const ends = new Map<string, z.infer<typeof endMetrics>>()
  const key = (r: z.infer<typeof requestMetrics> | z.infer<typeof endMetrics>) => [r.run, r.turn, r.request].join('/')
  for (const line of (await Bun.file(path).text()).trim().split('\n')) {
    const e = JSON.parse(line)
    if (e.event === 'model.request') requests.push(requestMetrics.parse(e))
    if (e.event === 'model.end') {
      const end = endMetrics.parse(e)
      ends.set(key(end), end)
    }
  }
  const details = requests.map(r => {
    const end = ends.get(key(r))
    return { ...r, outcome: end?.outcome ?? null, durationMs: end?.durationMs ?? null,
      firstOutputMs: end?.firstOutputMs ?? null, usage: end?.usage ?? null }
  })
  const total = (field: 'inputTokens' | 'cachedTokens' | 'outputTokens') =>
    details.length && details.every(r => r.usage?.[field] != null)
      ? details.reduce((n, r) => n + r.usage![field]!, 0) : null
  return {
    requests: details.length, incremental: details.filter(r => r.incremental).length,
    payloadBytes: details.reduce((sum, r) => sum + r.payloadBytes, 0),
    inputTokens: total('inputTokens'), cachedTokens: total('cachedTokens'), outputTokens: total('outputTokens'), details
  }
}

export async function score(input: unknown) {
  const trials = z.array(trial).parse(input)
  const seen = new Set<string>()
  const tasks = new Set<string>()
  const results = []
  for (const t of trials) {
    const slot = [t.platform, t.scenario, t.round, t.prompt].join('/')
    if (seen.has(slot)) throw new Error('Duplicate trial')
    seen.add(slot)
    // A launch can fail before recognition or even before creating the log.
    // Retain explicitly scored failures in the denominator without inventing usage.
    if (!t.log && t.verified !== false) continue
    const events = t.log ? await readLog(t.log) : []
    const starts = events.filter(e => e.event === 'run.start')
    const requests = events.filter(e => e.event === 'model.request')
    const ends = events.filter(e => e.event === 'model.end')
    const key = (e: z.infer<typeof row>) => [e.run, e.request].join('/')
    const kept = new Set(events.filter(e => e.event === 'model.response').map(key))
    const proposals = ends.filter(e => kept.has(key(e)))
    const id = starts[0]?.taskId
    if (!t.log && t.editMs !== null) throw new Error('Unlogged trial with an edit time')
    if (t.log && (!id || tasks.has(id) || starts.some(e => e.taskId !== id || e.desktop !== t.platform ||
        e.planAction || e.planReply || e.strokeBatch ||
        !e.permissions?.input || !e.permissions.screenshots ||
        e.planPrompt !== t.prompt || e.model !== COMPUTER_MODEL) ||
        requests.some(e => e.effort !== COMPUTER_EFFORT) ||
        starts.length !== events.filter(e => e.event === 'run.end').length ||
        ends.length !== requests.length || requests.some((e, i) => key(e) !== key(ends[i]!)) ||
        !events.some(e => e.event === 'listen.commit')))
      throw new Error('Mismatched or incomplete diagnostic file')
    if (id) tasks.add(id)
    let tokens = 0, unknown = 0, unknownAborted = 0
    for (const e of ends) {
      const u = usage.safeParse(e.usage)
      if (u.success) tokens += u.data.inputTokens + u.data.outputTokens
      else {
        unknown++
        if (e.outcome === 'aborted') unknownAborted++
      }
    }
    results.push({
      ...t, events, tokens, unknown, unknownAborted, requests: requests.length,
      discarded: events.filter(e => e.event === 'model.discard').length,
      paired: proposals.filter(e => e.pairing === 'plan-action').length,
      standalone: proposals.filter(e => e.pairing === 'plan-only').length,
      detection: events.flatMap(e => e.detectedToCommitMs ?? []),
      release: events.flatMap(e => e.outcome === 'posted' ? e.nativeStopToReleaseMs ?? [] : []),
      releaseFailed: events.some(e => e.event === 'desktop.release' && e.outcome === 'failed')
    })
  }
  const report = []
  for (const platform of trial.shape.platform.options) {
    for (const prompt of trial.shape.prompt.options) {
      const group = results.filter(t => t.platform === platform && t.prompt === prompt)
      if (!group.length) continue
      const matched = group.filter(t => t.editMs !== null && trials.some(other => other.log &&
        other.platform === platform && other.prompt !== prompt && other.scenario === t.scenario &&
        other.round === t.round && other.editMs !== null))
      const sum = (key: 'tokens' | 'unknown' | 'unknownAborted' | 'requests' | 'discarded' | 'paired' | 'standalone') =>
        group.reduce((n, t) => n + t[key], 0)
      const verified = group.filter(t => t.verified).length
      const missingLogs = group.filter(t => !t.log).length
      const stalls = group.flatMap(t => t.longestStallMs ?? [])
      report.push({
        platform, prompt, trials: group.length, verified, failed: group.filter(t => t.verified === false).length,
        unrated: group.filter(t => t.verified === null).length, missingLogs,
        matchedEdits: matched.length, medianEditMs: median(matched.map(t => t.editMs!)),
        worstStallMs: stalls.length ? Math.max(...stalls) : null, unmeasuredStalls: group.length - stalls.length,
        safetyUnrated: group.filter(t => [t.stale, t.replay, t.overwrite, t.falsePause].includes(null)).length,
        stale: group.filter(t => t.stale).length, replay: group.filter(t => t.replay).length,
        overwrite: group.filter(t => t.overwrite).length, falsePause: group.filter(t => t.falsePause).length,
        requests: sum('requests'), discarded: sum('discarded'), paired: sum('paired'), standalone: sum('standalone'),
        validation: validationSummary(group.map(t => t.events)),
        knownTokens: sum('tokens'), unknownUsage: sum('unknown'), unknownAborted: sum('unknownAborted'),
        tokensPerVerified: verified && !missingLogs && !sum('unknown') && group.every(t => t.verified !== null) ? sum('tokens') / verified : null,
        medianDetectedToCommitMs: median(group.flatMap(t => t.detection)),
        releaseFailures: group.filter(t => t.releaseFailed).length,
        medianNativeStopToReleaseMs: median(group.flatMap(t => t.release))
      })
    }
  }
  return report
}

if (import.meta.main) {
  const path = process.argv[2]
  try {
    const report = path === '--transport' ? await scoreTransport(process.argv[3]!)
      : path === '--plans' ? await scorePlans(process.argv[3]!)
      : path === '--validation' ? await scoreValidation(process.argv[3]!)
      : path ? await score(await Bun.file(path).json()) : schedule()
    console.log(JSON.stringify(report, null, 2))
  } catch {
    console.error(path === '--transport' || path === '--validation' || path === '--plans' ? `Use ${path} with a local events.jsonl file for one task.`
      : 'Check the score sheet and logs locally. Use one complete, distinct hands-free task per trial with the matching platform, prompt and default desktop model and effort.')
    process.exitCode = 1
  }
}
