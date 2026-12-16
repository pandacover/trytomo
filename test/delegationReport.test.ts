import { expect, test } from 'bun:test'
import { delegationReport } from '../scripts/report-delegation'
import { ComputerTrace } from '../src/main/computer/trace'
import { lastPage, scriptedPlanner } from './browser/delegationPage'

const trial = () => {
  const model = 'gpt-6.1-terra'
  const trace = new ComputerTrace()
  trace.model(model, 'low')
  trace.transport('http')
  trace.plan(0, 1)
  trace.beginAction('browser')
  trace.input(false, 'browser')
  return {
    mode: 'scripted', platform: 'win32', electron: '44.7.2', arm: 'on', model, workload: 'form',
    status: 'complete', totalMs: 1000, firstPressMs: 500, firstEditMs: 510, callsToFirstPress: 3,
    cpuMs: 300, peakWorkingSetKiB: 4096, initialWorkingSetKiB: 2048,
    calls: 4, tokens: null, images: 0, imageBytes: 0,
    review: { success: true, wrongActions: 0, wrongTargets: 0, duplicateEdits: 0, presses: 1, edits: 1, falsePauses: 0, mutation: false },
    replies: [{ worker: true, responses: trace.finish().responses }]
  }
}

test('delegation report separates evidence types and preserves failures and unknown outcomes', () => {
  const one = trial()
  const failed = { ...one, status: 'timeout', firstPressMs: null, firstEditMs: null, callsToFirstPress: null,
    replies: [], review: { ...one.review, success: false, falsePauses: null } }
  const groups = delegationReport([one, failed, { ...one, mode: 'live' }, { ...one, arm: 'phase1' }])
  expect(groups).toHaveLength(3)
  expect(groups.find(g => g.outcomes.n === 2)).toMatchObject({
    outcomes: { completed: 1, noPress: 1, falsePauses: 'unknown', firstPressMs: '500.00 / 500.00' },
    requests: { throughPress: '3.00 / 3.00', workerThroughInput: '1.00 / 1.00', metered: 0, tokens: 'n/a' },
    resources: { growthMiB: '2.00 / 2.00' }
  })
  for (const change of [{ tokens: 10 }, { model: 'gpt-6.3-astra' }, { page: 'never log this' }])
    expect(() => delegationReport([{ ...one, ...change }])).toThrow()
})

test('scripted replan uses the last observation and skips a completed import', async () => {
  const page = '[eabc-1] input:text "Subject" value="Spring"\n[eabc-2] input:text "City"'
  const plan = scriptedPlanner('task')
  const old = { content: [{ text: page }] }
  const fresh = lastPage({ input: [old, { output: page }] })
  const next = await plan(true, fresh, []).text()
  expect(next).toContain('eabc-2')
  expect(next).not.toContain('eabc-1')
  const stale = lastPage({ input: [old, { output: 'The page changed.' }] })
  expect(await plan(true, stale, []).text()).toContain('mcp__browser__snapshot')
})

test('change report counts missed signals and excludes unobserved noise from false positives', () => {
  const row = { ...trial(), workload: 'move', detection: { probes: 2, ms: 73 } }
  const missing = { ...row, detection: { probes: 0, ms: null } }
  expect(delegationReport([row, missing])[0]!.signals).toMatchObject({
    assessed: 2, noProbe: 1, mutationToSignalMs: '73.00 / 73.00', misses: 1, falsePositives: 'n/a'
  })
  expect(delegationReport([{ ...missing, workload: 'animation' }])[0]!.signals.falsePositives).toBe('n/a')
  expect(delegationReport([{ ...row, workload: 'animation' }])[0]!.signals.falsePositives).toBe(1)
})
