import { expect, test } from 'bun:test'
import { pilotReport } from '../scripts/report-phase2'
import { ComputerTrace } from '../src/main/computer/trace'

// Two matched form attempts and one nonvisual control per configuration.
// The second enabled attempt falls back to a snapshot and fails before input.
function trials() {
  const files = new Map<string, string>()
  for (const model of ['terra-low', 'final']) for (const state of ['off', 'on']) {
    for (const i of [0, 1, 2]) {
      const trace = new ComputerTrace()
      const call = (answer = false) => {
        trace.model(model === 'final' ? 'gpt-6.3-astra' : 'gpt-6.1-terra', model === 'final' && !answer ? 'high' : 'low')
        trace.transport('http')
        trace.usage({ input_tokens: 9, output_tokens: 1 })
      }
      const failed = i === 2 && state === 'on'
      if (i && state === 'on') trace.initial('browser', failed ? 'stale' : 'included', 5, 12)
      call()
      if (i && (state === 'off' || failed)) {
        trace.tool('mcp__browser__snapshot')
        call()
      }
      if (failed) {
        trace.retry()
        trace.stale()
      } else if (i) {
        trace.plan(0, 2)
        for (let j = 0; j < 2; j++) {
          trace.beginAction('browser')
          trace.input(false, 'browser')
        }
        call(true)
      }
      files.set(model + (i ? '-' : '-text-') + state + '-' + (i || 1) + '.jsonl', JSON.stringify({
        source: 'live', platform: 'windows', task: i ? 'form' : 'nonvisual', ...trace.finish(),
        review: { success: !failed, wrongTargets: 0, wrongActions: 0, falsePauses: failed ? 1 : 0 }
      }))
    }
  }
  return files
}

test('Phase 2 counts model turns through input, retaining failed attempts and stale fallbacks', () => {
  const { comparisons } = pilotReport(trials())
  expect(comparisons).toHaveLength(8)
  const group = (name: string) => comparisons.find(x => x.calls.name === name)!
  expect(group('terra-low-off').calls).toMatchObject({
    throughFirst: '2.00 / 2.00', perTask: '3.00 / 3.00', firstSnapshotOnly: 2, firstAction: 0
  })
  expect(group('final-on')).toMatchObject({
    outcomes: { success: '1/2', pauses: 1, totalTokens: 40 },
    calls: { firstAction: 1, firstSnapshotOnly: 1, noAction: 1, retries: 1,
      throughFirst: '1.00 / 1.00', perTask: '2.00 / 2.00', effortCounts: 'high=3 low=1' },
    observations: { included: 1, stale: 1, discarded: 1, staleGuards: 1, captureMs: '5.00 / 5.00' }
  })
  expect(group('terra-low-text-on')).toMatchObject({
    outcomes: { n: 1, success: '1/1', firstMs: 'n/a' },
    calls: { noAction: 1, throughFirst: 'n/a' }, observations: { noRead: 1 }
  })
})

test('Phase 2 requires matching attempt indices even with equal group sizes', () => {
  const files = trials()
  files.set('final-text-on-2.jsonl', files.get('final-text-on-1.jsonl')!)
  files.delete('final-text-on-1.jsonl')
  expect(() => pilotReport(files)).toThrow('unmatched attempts')
})

test('Phase 2 rejects unreviewed, mixed or mislabeled comparisons', () => {
  const files = trials()
  const name = 'terra-low-off-1.jsonl'
  const row = JSON.parse(files.get(name)!)
  const response = row.responses[0]
  for (const change of [
    { review: undefined }, { platform: 'macos' }, { task: 'nonvisual' },
    { initialRead: { source: 'browser', result: 'included', elapsedMs: 10 } },
    ...[{ effort: 'medium' }, { transport: 'fallback' }, { model: 'gpt-6.3-astra' }, { executed: 1 }]
      .map(fields => ({ responses: [{ ...response, ...fields }] }))
  ]) {
    files.set(name, JSON.stringify({ ...row, ...change }))
    expect(() => pilotReport(files)).toThrow()
  }
})
