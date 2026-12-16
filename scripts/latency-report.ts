// bun scripts/latency-report.ts out-test/latency
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { liveRun, type RunMetrics } from '../src/main/computer/trace'
import { report, summary } from './computer-report'
import { trial } from '../test/browser/study'

type Step = RunMetrics['responses'][number]

// Do not add medians or attribute a retry gap to the wire. The milestones
// below partition a single model call. Headers are a nested diagnostic.
export function splitCall(r: Step) {
  const { sentMs, firstEventMs, firstTokenMs, completedMs, planMs, upgradeMs = 0 } = r
  if (r.retries || r.transport === 'fallback' || sentMs == null || firstEventMs == null ||
      firstTokenMs == null || completedMs == null || planMs == null) return
  const parts = {
    preparation: sentMs - upgradeMs, upgrade: upgradeMs, sendToEvent: firstEventMs - sentMs,
    eventToDelta: firstTokenMs - firstEventMs, streaming: completedMs - firstTokenMs,
    validation: planMs - completedMs
  }
  if (Object.values(parts).some(x => x < 0)) return
  return parts
}

export function firstAction(row: RunMetrics) {
  const end = row.firstActionMs
  const at = row.responses.findIndex(r => r.executed + r.browser.executed > 0)
  if (end == null || at < 0) return
  const before = row.responses.slice(0, at + 1)
  const first = before[0]!, last = before[at]!
  if (first.startMs == null || last.startMs == null || last.planMs == null) return
  const parts = before.map(splitCall)
  if (parts.some(x => !x)) return
  const sum = (key: keyof NonNullable<ReturnType<typeof splitCall>>) =>
    parts.reduce((total, x) => total + x![key], 0)
  const between = last.startMs - first.startMs - before.slice(0, -1).reduce((t, r) => t + r.planMs!, 0)
  const beforeDispatch = end - last.startMs - last.planMs
  if (between < 0 || beforeDispatch < 0) return
  return {
    setup: first.startMs, preparation: sum('preparation'), upgrade: sum('upgrade'),
    sendToEvent: sum('sendToEvent'), eventToDelta: sum('eventToDelta'),
    streaming: sum('streaming'), validation: sum('validation'), between,
    beforeDispatch
  }
}

function connections(rows: Step[]) {
  const calls = rows.flatMap(r => splitCall(r) ?? [])
  return {
    calls: rows.length, timed: calls.length,
    plan: summary(rows.map(x => x.planMs)), firstDelta: summary(rows.map(x => x.firstTokenMs)),
    upgrade: summary(rows.map(r => r.upgradeMs ?? null)),
    headersAfterSend: summary(rows.map(r => r.headersMs != null && r.sentMs != null && !r.retries ? r.headersMs - r.sentMs : null)),
    sendToEvent: summary(calls.map(x => x.sendToEvent)), eventToDelta: summary(calls.map(x => x.eventToDelta))
  }
}

if (import.meta.main) {
  const dir = process.argv[2] ?? 'out-test/latency'
  const files = readdirSync(dir)
  const read = (name: string, pattern: RegExp) => {
    const params = trial(name)
    const rows = files.filter(f => pattern.test(f)).sort().map(f => liveRun.parse(JSON.parse(readFileSync(join(dir, f), 'utf8'))))
    if (!rows.length || rows.some(r => !r.platform || r.task !== (params.long ? 'review' : 'form') ||
        !r.responses.length || r.responses.some((x, i) => x.model !== params.model || !x.transport ||
          (!params.socket && x.transport !== 'http') || ((i === 0 || !params.adaptive) && x.effort !== params.effort))))
      throw Error('Missing or mismatched study rows for ' + name)
    return rows
  }
  const forms = ['terra-low', 'terra-medium', 'astra-low', 'astra-medium', 'final'].map(name =>
    ({ name, rows: read(name, new RegExp('^' + name + '-[0-9]+\\.jsonl$')) }))
  const long = ['http', 'socket'].map(name =>
    ({ name, rows: read('long-' + name, new RegExp('^' + name + '[0-9]+\\.jsonl$')) }))
  if (new Set([...forms, ...long].flatMap(g => g.rows.map(r => r.platform))).size !== 1 ||
      [forms, long].some(groups => groups.some(g => g.rows.length !== groups[0]!.rows.length)))
    throw Error('Use one platform and equal attempt counts for each comparison')
  const visible = files.some(f => /^visible-[0-9]+\.jsonl$/.test(f))
    ? [{ name: 'visible', rows: read('visible', /^visible-[0-9]+\.jsonl$/) }] : []
  if (visible.some(g => g.rows.some(r => r.platform !== forms[0]!.rows[0]!.platform)))
    throw Error('Use the same platform for the visibility check')
  console.log('Median / nearest-rank p95 in ms, including failed attempts')
  console.table([...forms, ...long, ...visible].map(({ name, rows }) => {
    const m = report(rows)
    return { name, runs: rows.length, success: m.success, wrong: m.wrongActions, pauses: m.falsePauses,
      firstAction: m.firstActionMs, between: m.betweenActionsMs, total: m.endToEndMs, tokens: m.tokens.total, fallbacks: m.fallbackRuns }
  }))
  for (const { name, rows } of long) {
    if (rows.some(r => r.responses.length < 20 || r.responses.some(x => x.transport === 'fallback' || x.retries) ||
        (name === 'socket' && (r.responses[0]?.upgradeMs == null || r.responses.some((x, i) =>
          x.transport === 'http' || (i > 0 && x.upgradeMs != null)))))) {
      console.log(name, 'short, retried or mixed transport workflow, no cold/warm attribution')
      continue
    }
    console.table(['cold', 'warm pool'].map((state, i) => ({
      name, state, ...connections(rows.flatMap(r => i ? r.responses.slice(1) : r.responses.slice(0, 1)))
    })))
  }
  console.log('Individual adaptive trials through first dispatch, ms')
  console.table(forms.at(-1)!.rows.map(row => ({ first: row.firstActionMs, ...firstAction(row) })))
}
