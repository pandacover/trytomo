// Offline. Each file is a fresh --live attempt, including unsuccessful ones.
// bun scripts/report-phase2.ts out-test/phase2
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { liveRun } from '../src/main/computer/trace'
import { trial } from '../test/browser/study'
import { report, summary } from './computer-report'

type Row = ReturnType<typeof liveRun.parse>

function summarize(name: string, rows: Row[]) {
  const m = report(rows)
  const attempts = rows.map(r => {
    const first = r.responses.findIndex(x => x.browser.executed > 0)
    return first < 0 ? null : first + 1
  })
  const efforts = new Map<string, number>()
  for (const call of rows.flatMap(r => r.responses)) {
    const level = call.effort!
    efforts.set(level, (efforts.get(level) ?? 0) + 1)
  }
  const reads = rows.flatMap(r => r.initialRead ?? [])
  return {
    outcomes: {
      name, n: m.runs, success: m.success, wrong: m.wrongActions, pauses: m.falsePauses,
      firstMs: m.firstActionMs, totalMs: m.endToEndMs, tokens: m.tokens.total, totalTokens: m.tokens.allTokens
    },
    calls: {
      name, throughFirst: summary(attempts), perTask: m.modelCalls,
      firstSnapshotOnly: rows.filter(r => r.responses[0]!.snapshot && !r.responses[0]!.browser.executed).length,
      firstAction: attempts.filter(n => n === 1).length, noAction: attempts.filter(n => n == null).length,
      effortCounts: [...efforts].map(([level, n]) => level + '=' + n).join(' '),
      retries: rows.reduce((n, r) => n + r.responses.reduce((s, x) => s + x.retries, 0), 0)
    },
    observations: {
      name, included: reads.filter(x => x.result === 'included').length,
      discarded: reads.filter(x => x.result !== 'included').length,
      stale: reads.filter(x => x.result === 'stale').length, timeout: reads.filter(x => x.result === 'timeout').length,
      unavailable: reads.filter(x => x.result === 'unavailable').length, noRead: rows.length - reads.length,
      captureMs: summary(reads.map(x => x.captureMs ?? null)), elapsedMs: summary(reads.map(x => x.elapsedMs)),
      staleGuards: m.staleGuards
    }
  }
}

export function pilotReport(files: Map<string, string>) {
  const platforms = new Set<string>()
  const groups = new Map<string, Map<string, Row>>()
  for (const [file, contents] of files) {
    const match = /^((?:terra-low|final)(?:-text)?-(?:on|off))-([1-9][0-9]*)\.jsonl$/.exec(file)
    if (!match) throw Error('Unexpected Phase 2 filename')
    const name = match[1]!, index = match[2]!
    const cfg = trial(name)
    const row = liveRun.parse(JSON.parse(contents))
    if (!row.platform || !row.review || row.task !== (cfg.nonvisual ? 'nonvisual' : 'form') ||
        !row.responses.length || row.responses.some((x, i) => x.model !== cfg.model || x.transport !== 'http' ||
          x.executed || (!i || !cfg.adaptive ? x.effort !== cfg.effort : !['low', 'high'].includes(x.effort ?? ''))) ||
        (row.initialRead && (!cfg.initial || row.initialRead.source !== 'browser')))
      throw Error('Mismatched or unreviewed trial in ' + file)
    platforms.add(row.platform)
    const group = groups.get(name) ?? new Map<string, Row>()
    group.set(index, row)
    groups.set(name, group)
  }
  if (platforms.size !== 1) throw Error('Use one platform per report')
  const comparisons = []
  for (const task of ['', '-text']) {
    // Nonvisual controls may have a different sample size from the forms.
    const reference = groups.get('terra-low' + task + '-off')
    for (const model of ['terra-low', 'final']) {
      for (const state of ['off', 'on']) {
        const name = model + task + '-' + state
        const group = groups.get(name)
        if (!reference || !group || group.size !== reference.size || [...reference.keys()].some(i => !group.has(i)))
          throw Error('Missing or unmatched attempts for ' + name)
        comparisons.push(summarize(name, [...group.values()]))
      }
    }
  }
  return { platform: [...platforms][0]!, comparisons }
}

if (import.meta.main) {
  const dir = process.argv[2] ?? 'out-test/phase2'
  const files = readdirSync(dir).filter(f => f.endsWith('.jsonl'))
  const { platform, comparisons } = pilotReport(new Map(files.map(f => [f, readFileSync(join(dir, f), 'utf8')])))
  console.log(platform, 'HTTP/SSE, hidden panel, preloaded tools. final = Astra adaptive. text = nonvisual.')
  console.log('Median / nearest-rank p95 per trial. Missing times excluded. Calls count model turns, including the first input turn.')
  for (const key of ['outcomes', 'calls', 'observations'] as const) console.table(comparisons.map(c => c[key]))
}
