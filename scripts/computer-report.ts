import { liveRun, type ActionCounts, type RunMetrics } from '../src/main/computer/trace'
import type { z } from 'zod'

type Live = z.infer<typeof liveRun>
type Row = RunMetrics & Pick<Live, 'review'>

// Median and nearest-rank p95. Never hide a safety failure in a percentile.
export function summary(values: (number | null)[]) {
  const times = values.filter(n => n != null).sort((a, b) => a - b)
  if (!times.length) return 'n/a'
  const mid = (times.length - 1) / 2
  const median = (times[Math.floor(mid)]! + times[Math.ceil(mid)]!) / 2
  return median.toFixed(2) + ' / ' + times[Math.ceil(times.length * 0.95) - 1]!.toFixed(2)
}

function timings(rows: Row[]) {
  const responses = rows.flatMap(r => r.responses)
  return {
    firstActionMs: summary(rows.map(r => r.firstActionMs ?? null)),
    betweenActionsMs: summary(rows.flatMap(r => r.betweenActionsMs ?? [])),
    localStepMs: summary(responses.flatMap(r => r.localStepMs ?? [])),
    modelStepMs: summary(responses.map(r => r.planMs)),
    endToEndMs: summary(rows.map(r => r.totalMs))
  }
}

// Sum response usage within each reply before taking percentiles. Never turn
// missing usage into a zero or add cached/reasoning detail to its parent.
function tokenReport(rows: Row[]) {
  const complete = rows.filter(r => r.responses.length && r.responses.every(x => x.tokens))
  const sums = (key: 'input' | 'output' | 'cached' | 'reasoning' | 'total') =>
    complete.map(row => {
      let n = 0
      for (const { tokens } of row.responses) {
        const value = key === 'total' ? tokens!.input + tokens!.output : tokens![key]
        if (value == null) return null
        n += value
      }
      return n
    })
  const totals = sums('total')
  return {
    meteredRuns: complete.length, input: summary(sums('input')), cached: summary(sums('cached')),
    output: summary(sums('output')), reasoning: summary(sums('reasoning')), total: summary(totals),
    allTokens: complete.length && complete.length === rows.length ? totals.reduce<number>((a, b) => a + b!, 0) : 'n/a'
  }
}

export function report(rows: Row[], runs = rows.length) {
  const reviews = rows.flatMap(r => r.review ?? [])
  const responses = rows.flatMap(r => r.responses)
  const actionSummary = (counts: ActionCounts[]) => {
    const actions = counts.filter(r => r.proposed > 0)
    const skipReasons: Record<string, number> = {}
    for (const r of actions)
      for (const [reason, n] of Object.entries(r.skipReasons)) skipReasons[reason] = (skipReasons[reason] ?? 0) + n
    return {
      perActionResponse: {
        proposed: summary(actions.map(r => r.proposed)), executed: summary(actions.map(r => r.executed)),
        verified: summary(actions.map(r => r.verified)), skipped: summary(actions.map(r => r.skipped))
      },
      skipReasons
    }
  }
  const userWait = (r: Row) => r.responses.reduce((n, x) => n + x.userWaitMs, 0)
  const perRun = (key: 'executionMs' | 'permissionMs' | 'verificationMs' | 'settleMs' | 'captureMs' | 'captures' | 'retries') =>
    summary(rows.map(r => r.responses.reduce((n, x) => n + x[key], 0)))
  // An older review doesn't attest to the absence of wrong actions or false pauses.
  const reviewed = (key: Exclude<keyof NonNullable<Live['review']>, 'success'>) =>
    reviews.length && reviews.every(x => x[key] != null) ? reviews.reduce((n, x) => n + x[key]!, 0) : 'n/a'
  const transports: Record<string, number> = {}
  for (const { transport } of responses) if (transport) transports[transport] = (transports[transport] ?? 0) + 1
  return {
    runs, recorded: rows.length, reviewed: reviews.length,
    success: reviews.length ? reviews.filter(r => r.success).length + '/' + reviews.length : 'n/a',
    completionPercent: reviews.length ? 100 * reviews.filter(r => r.success).length / reviews.length : 'n/a',
    tokens: tokenReport(rows),
    fallbackRuns: rows.filter(r => r.responses.some(x => x.transport === 'fallback')).length,
    wrongActions: reviewed('wrongActions'), falsePauses: reviewed('falsePauses'),
    wrongTargets: reviewed('wrongTargets'), staleObservations: reviewed('staleObservations'), inputAfterStop: reviewed('inputAfterStop'),
    observedDispatchesAfterStop: responses.reduce((n, r) => n + r.inputAfterStop, 0),
    staleGuards: responses.reduce((n, r) => n + r.staleGuards, 0), mismatches: responses.reduce((n, r) => n + r.mismatches, 0),
    firstActivityMs: summary(rows.map(r => r.firstActivityMs)), firstObservationMs: summary(rows.map(r => r.firstObservationMs)),
    firstVerifiedMs: summary(rows.map(r => r.firstVerifiedMs)),
    ...timings(rows), successful: timings(rows.filter(r => r.review?.success)), transports,
    modelMs: summary(rows.map(r => r.responses.length && r.responses.every(x => x.planMs != null)
      ? r.responses.reduce((n, x) => n + x.planMs!, 0) : null)),
    activeMs: summary(rows.map(r => r.totalMs - userWait(r))),
    userWaitMs: summary(rows.map(userWait)), permissionMs: perRun('permissionMs'), executionMs: perRun('executionMs'),
    verificationMs: perRun('verificationMs'), settleMs: perRun('settleMs'), captureMs: perRun('captureMs'),
    encodingWithinCaptureMs: summary(rows.map(r => {
      const shots = r.responses.filter(x => x.captures)
      return shots.length && shots.every(x => x.encodingMs != null) ? shots.reduce((n, x) => n + x.encodingMs!, 0) : null
    })),
    modelCalls: summary(rows.map(r => r.responses.length)), captures: perRun('captures'), retries: perRun('retries'),
    perModelResponse: { firstTokenMs: summary(responses.map(r => r.firstTokenMs)), planMs: summary(responses.map(r => r.planMs)) },
    desktop: actionSummary(responses),
    browser: actionSummary(responses.map(r => r.browser))
  }
}

function parseRuns(file: string) {
  const rows = file.split(/\r?\n/).filter(line => line.trim()).map(line => liveRun.parse(JSON.parse(line)))
  if (!rows.length) throw new Error('No runs')
  return rows
}

function workloads(rows: Live[], byTransport = false) {
  const groups = new Map<string, Live[]>()
  for (const row of rows) {
    const host = row.platform ? row.platform + '/' : ''
    // Count fallbacks with the WebSocket experiment that incurred the delay.
    const socket = row.responses.some(r => r.transport && r.transport !== 'http')
    const key = host + row.task + (byTransport ? socket ? '/websocket' : '/http' : '')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(row)
  }
  return groups
}

export function liveReport(file: string) {
  return Array.from(workloads(parseRuns(file)), ([name, rows]) => ({ name, metrics: report(rows) }))
}

// Preserve failures and unreviewed attempts, even when a model sent no input.
export function compareRuns(file: string, baseline?: string) {
  const rows = parseRuns(file)
  const groups = workloads(rows, baseline == null)
  const prior = baseline == null ? undefined : workloads(parseRuns(baseline))
  if (prior && prior.size !== groups.size) throw Error('Different workloads')
  return Array.from(groups, ([name, candidates]) => {
    if (!candidates[0]!.platform) throw Error('Missing platform')
    const arms = prior
      ? [{ arm: 'baseline', runs: prior.get(name) ?? [] }, { arm: 'candidate', runs: candidates }]
      : ['low', 'medium', 'high'].map(arm => ({
          arm, runs: candidates.filter(row => row.responses.length &&
            row.responses.every(r => r.model === 'gpt-6.3-astra' && r.effort === arm && r.transport))
        }))
    if (!prior && arms.reduce((n, a) => n + a.runs.length, 0) !== candidates.length)
      throw Error('Expected one supported Astra 6.3 effort per reply')
    if (arms.some(a => a.runs.length !== arms[0]!.runs.length))
      throw Error('Unequal sample counts for ' + name)
    return { name, results: arms.map(({ arm, runs }) => ({ arm, metrics: report(runs) })) }
  })
}

// An attempted upgrade belongs in the socket arm even if it fell back
// before the first response. Only compare fixed High with fixed High.
export function compareTransports(file: string) {
  return Array.from(workloads(parseRuns(file)), ([name, rows]) => {
    if (rows.some(row => !row.platform || !row.responses.length || row.responses.some(r =>
      !r.transport || r.model !== 'gpt-6.3-astra' || r.effort !== 'high')))
      throw Error('Expected Astra 6.3 High with platform and transport')
    const http = rows.filter(r => r.responses.every(x => x.transport === 'http'))
    const socket = rows.filter(r => r.responses.some(x => x.transport !== 'http'))
    if (http.length !== socket.length) throw Error('Unequal transport sample counts for ' + name)
    return { name, results: [{ arm: 'http', metrics: report(http) }, { arm: 'websocket', metrics: report(socket) }] }
  })
}
