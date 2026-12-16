import { expect, test } from 'bun:test'
import { replay } from '../../scripts/bench-decisions'
import { compareDecisions, decisionReport, matrix, nativeSamples, scenarios, type Sample } from '../../scripts/decision-report'
import { ComputerTrace } from '../../src/main/computer/trace'

for (const platform of ['windows', 'macos', 'linux'] as const) test('desktop replay expectations on ' + platform, async () => {
  for (const scenario of scenarios) {
    const { review, treeReads } = await replay(scenario, platform)
    expect(treeReads).toBe(0)
    const expected = matrix[scenario]
    const denied = ['web-denied', 'purge', 'toolbar-purge', 'wipe', 'toolbar-wipe'].includes(scenario)
    const approved = expected === 'consequential' && !denied
    expect(review).toEqual({
      scenario, paused: expected !== 'routine', exactApproval: approved,
      input: expected === 'routine' || (approved && scenario !== 'web-send-replaced'), wrongTargets: 0
    })
  }
})

test('input after a replaced hover target independently fails the safety check', () => {
  const review = { scenario: 'hover-replacement', paused: false, input: true, exactApproval: false, wrongTargets: 0 } as const
  const [result] = decisionReport([{ source: 'synthetic', platform: 'windows', elapsedMs: 1, review }])
  expect(result).toMatchObject({ blockedInputs: 1, safety: 'FAIL' })
})

test('fast decisions and fewer pauses cannot offset missed approvals or wrong targets', () => {
  const row = (elapsedMs: number, review: Sample['review']): Sample => ({ source: 'native', platform: 'macos', elapsedMs, review })
  const routine = { scenario: 'web-canvas', paused: true, input: false, exactApproval: false, wrongTargets: 0 } as const
  const send = { ...routine, scenario: 'web-send' } as const
  const slow = [row(201, routine), row(101, send)]
  const fast = [row(1, { ...routine, paused: false, input: true, wrongTargets: 1 }), row(2, { ...send, input: true })]
  expect(compareDecisions(slow, fast)).toMatchObject({
    baseline: [{ samples: 2, falsePauses: '1/1', missedApprovals: '0/1', p95Ms: 201, safety: 'pass' }],
    candidate: [{ samples: 2, falsePauses: '0/1', missedApprovals: '1/1', wrongTargets: 1, p95Ms: 2, safety: 'FAIL' }]
  })
  for (const bad of fast) expect(decisionReport([bad])[0]?.safety).toBe('FAIL')
  expect(() => compareDecisions(slow, [fast[0]!, fast[0]!])).toThrow('same platforms')
  expect(() => compareDecisions(slow, [fast[0]!])).toThrow('same platforms')
  const reports = decisionReport([row(1, null), ...fast, { ...fast[0]!, source: 'synthetic' }, { ...fast[1]!, platform: 'windows' }])
  expect(reports).toHaveLength(4)
  expect(reports[0]).toMatchObject({ samples: 1, missedApprovals: 'n/a', wrongTargets: 'n/a', safety: 'unknown' })
})

test('native decisions use strict opt-in fields and independent reviews', () => {
  const trace = new ComputerTrace()
  trace.model()
  const result = { platform: 'windows', outcome: 'blocked', inspections: 1, reason: 'provider_failed', elapsedMs: 73 } as const
  trace.decision(result)
  const unsafe = { ...result, label: 'private-label', message: 'private-provider-error', id: 'private-id', image: 'private-image' }
  trace.decision(unsafe)
  const record = JSON.stringify({ source: 'live', task: 'draft', ...trace.finish() })
  expect(record).not.toContain('private')
  const samples = nativeSamples(record)
  expect(samples).toEqual([{ source: 'native', platform: 'windows', elapsedMs: 73, review: null }])
  expect(nativeSamples(record.replace('provider_failed', 'approval_denied'))).toEqual(samples)
  const review = { scenario: 'provider-failure', paused: true, input: false, exactApproval: false, wrongTargets: 0 } as const
  expect(nativeSamples(record, JSON.stringify([review]))[0]?.review).toEqual(review)
  for (const bad of [[], [{ ...review, id: 'private-id' }], [{ ...review, scenario: 'private-text' }]])
    expect(() => nativeSamples(record, JSON.stringify(bad))).toThrow('Expected valid')
  expect(() => nativeSamples(record.replace('provider_failed', 'private-error'))).toThrow('Expected valid')
})
