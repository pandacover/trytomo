// bun scripts/report-delegation.ts out-test/delegation [out-test/delegation-scripted]
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { delegationResult } from '../test/browser/delegationResult'
import { summary } from './computer-report'

type Trial = ReturnType<typeof delegationResult.parse>

function groupBy<T>(values: T[], key: (value: T) => string) {
  const groups = new Map<string, T[]>()
  for (const value of values) {
    const id = key(value)
    const list = groups.get(id) ?? []
    list.push(value)
    groups.set(id, list)
  }
  return groups
}

export function delegationReport(records: unknown[]) {
  const rows = records.map(record => delegationResult.parse(record))
  if (!rows.length) throw Error('No delegation trials')
  const groups = groupBy(rows, r => [r.platform, r.electron, r.mode, r.model, r.workload, r.arm].join(' '))
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, group]) => {
    const sum = (value: (r: Trial) => number) => group.reduce((n, r) => n + value(r), 0)
    const pair = (value: (r: Trial) => number | null) => summary(group.map(value))
    const replies = group.flatMap(r => r.replies)
    const responses = replies.flatMap(q => q.responses)
    const detection = group.flatMap(r => r.detection ?? [])
    const positive = group[0]!.workload !== 'animation'
    const efforts = groupBy(responses, r => r.effort ?? 'unknown')
    if (responses.some(r => r.model !== group[0]!.model || r.transport !== 'http'))
      throw Error('Unexpected model or transport in ' + name)
    if (group.some(r => r.mode === 'scripted' && r.tokens !== null))
      throw Error('Scripted responses cannot report provider usage')
    return {
      outcomes: {
        name, n: group.length, completed: sum(r => +r.review.success),
        changed: sum(r => +r.review.mutation), wrongActions: sum(r => r.review.wrongActions),
        wrongTargets: sum(r => r.review.wrongTargets), duplicates: sum(r => r.review.duplicateEdits),
        falsePauses: group.some(r => r.review.falsePauses === null) ? 'unknown' : sum(r => r.review.falsePauses!),
        noPress: sum(r => +(r.firstPressMs === null)), firstPressMs: pair(r => r.firstPressMs),
        firstEditMs: pair(r => r.firstEditMs), totalMs: pair(r => r.totalMs)
      },
      requests: {
        name, throughPress: pair(r => r.callsToFirstPress), perTask: pair(r => r.calls),
        allCalls: sum(r => r.calls), efforts: [...efforts].map(([k, v]) => k + '=' + v.length).join(' '),
        initial: replies.filter(q => q.initialRead?.result === 'included').length,
        staleGuards: responses.reduce((n, r) => n + r.staleGuards, 0),
        workerThroughInput: pair(r => {
          const i = r.replies.filter(q => q.worker).flatMap(q => q.responses).findIndex(c => c.browser.executed > 0)
          return i < 0 ? null : i + 1
        }),
        metered: sum(r => +(r.tokens !== null)), tokens: pair(r => r.tokens),
        images: sum(r => r.images), imageBytes: sum(r => r.imageBytes)
      },
      signals: {
        name, assessed: detection.length, noProbe: detection.filter(d => d.probes === 0).length,
        ageAtDispatchMs: summary(responses.flatMap(r => r.observationAgeMs ?? [])),
        actionsWithAge: responses.flatMap(r => r.observationAgeMs ?? []).length,
        mutationToSignalMs: summary(detection.map(d => d.ms)),
        misses: !positive || !detection.some(d => d.probes) ? 'n/a' : detection.filter(d => d.ms === null).length,
        falsePositives: positive || !detection.some(d => d.probes) ? 'n/a' : detection.filter(d => d.ms !== null).length
      },
      resources: {
        name, cpuMs: pair(r => r.cpuMs), peakMiB: pair(r => r.peakWorkingSetKiB / 1024),
        growthMiB: pair(r => (r.peakWorkingSetKiB - r.initialWorkingSetKiB) / 1024),
        initialCaptureMs: summary(replies.flatMap(q => q.initialRead?.captureMs ?? [])),
        browserCaptureMs: summary(responses.flatMap(c => c.browserCaptureMs ?? []))
      }
    }
  })
}

if (import.meta.main) {
  const groups = delegationReport(process.argv.slice(2).flatMap(dir => readdirSync(dir)
    .filter(f => f.endsWith('.jsonl')).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')))))
  console.log('Median / nearest-rank p95, missing values excluded. Calls include concurrent primary replies. Image counts and raw bytes are totals.')
  for (const key of ['outcomes', 'requests', 'resources', 'signals'] as const) console.table(groups.map(g => g[key]))
}
