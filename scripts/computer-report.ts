import { liveRun, task, type ActionCounts, type RunMetrics } from '../src/main/computer/trace'
import type { z } from 'zod'

type Row = RunMetrics & Pick<z.infer<typeof liveRun>, 'review'>

// Median and nearest-rank p95. Never hide a safety failure in a percentile.
export function summary(values: (number | null)[], digits = 2) {
  const times = values.filter(n => n != null).sort((a, b) => a - b)
  if (!times.length) return 'n/a'
  const mid = (times.length - 1) / 2
  const median = (times[Math.floor(mid)]! + times[Math.ceil(mid)]!) / 2
  return median.toFixed(digits) + ' / ' + times[Math.ceil(times.length * 0.95) - 1]!.toFixed(digits)
}

export function report(rows: Row[], runs = rows.length) {
  const reviews = rows.flatMap(r => r.review ?? [])
  const responses = rows.flatMap(r => r.responses)
  const native = responses.flatMap(r => r.native ?? [])
  const checks = responses.flatMap(r => r.checks ?? [])
  const counts = (values: string[]) => {
    const totals: Record<string, number> = {}
    for (const value of values) totals[value] = (totals[value] ?? 0) + 1
    return totals
  }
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
  const reviewed = (key: 'wrongTargets' | 'staleObservations' | 'inputAfterStop') =>
    reviews.length ? reviews.reduce((n, x) => n + x[key], 0) : 'n/a'
  return {
    runs, recorded: rows.length, reviewed: reviews.length,
    handoffs: reviews.length && reviews.every(r => r.handoffs != null)
      ? reviews.reduce((total, r) => total + r.handoffs!, 0) : 'n/a',
    // Missing prices and interrupted requests are not free calls.
    pricedRuns: rows.filter(r => r.responses.length && r.responses.every(x => x.costUsd != null)).length,
    modelCostUsd: summary(rows.map(r => r.responses.length && r.responses.every(x => x.costUsd != null)
      ? r.responses.reduce((sum, x) => sum + x.costUsd!, 0) : null), 6),
    nativeMs: Object.fromEntries(Array.from(new Set(native.map(s => s.phase)), phase =>
      [phase, summary(native.filter(s => s.phase === phase).map(s => s.elapsedMs))])),
    nativeCauses: counts(native.flatMap(s => s.cause ? [s.phase + '/' + s.cause] : [])),
    checks: counts(checks.map(c => c.reason ?? c.verdict)),
    success: reviews.length ? reviews.filter(r => r.success).length + '/' + reviews.length : 'n/a',
    wrongTargets: reviewed('wrongTargets'), staleObservations: reviewed('staleObservations'), inputAfterStop: reviewed('inputAfterStop'),
    observedDispatchesAfterStop: responses.reduce((n, r) => n + r.inputAfterStop, 0),
    staleGuards: responses.reduce((n, r) => n + r.staleGuards, 0), mismatches: responses.reduce((n, r) => n + r.mismatches, 0),
    firstActivityMs: summary(rows.map(r => r.firstActivityMs)), firstObservationMs: summary(rows.map(r => r.firstObservationMs)),
    firstVerifiedMs: summary(rows.map(r => r.firstVerifiedMs)),
    modelMs: summary(rows.map(r => r.responses.length && r.responses.every(x => x.planMs != null)
      ? r.responses.reduce((n, x) => n + x.planMs!, 0) : null)),
    endToEndMs: summary(rows.map(r => r.totalMs)), activeMs: summary(rows.map(r => r.totalMs - userWait(r))),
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

export function liveReport(file: string) {
  const rows = file.split(/\r?\n/).filter(line => line.trim()).map(line => liveRun.parse(JSON.parse(line)))
  if (!rows.length) throw new Error('No runs')
  return task.options.flatMap(name => {
    const group = rows.filter(r => r.task === name)
    const effort = (r: Row) => {
      const levels = new Set(r.responses.map(x => x.effort ?? 'unknown'))
      return levels.size > 1 ? 'mixed' : r.responses[0]?.effort ?? 'unknown'
    }
    return Array.from(new Set(group.map(effort)), level => ({
      name: level === 'unknown' ? name : name + '/' + level,
      metrics: report(group.filter(r => effort(r) === level))
    }))
  })
}
