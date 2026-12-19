import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { schedule, score, scoreTransport, scoreValidation } from '../scripts/desktop-bench/hands-free/pilot'
import { COMPUTER_EFFORT, COMPUTER_MODEL } from '../src/main/computer/run'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-validation-')
const computer = 'mcp__computer__computer'
const privateText = 'secret-model-content'
async function log(rows: object[]) {
  const file = join(tempDir(), 'events.jsonl')
  await Bun.write(file, rows.map(row => JSON.stringify(row)).join('\n'))
  return file
}

// One call per verdict. Missing means a retained call without validation,
// as with a skipped call, permission denial or an older diagnostic format.
function decision(turn: number, elapsedMs: number | null, durationMs: number | null,
  verdicts: ('accepted' | 'rejected' | 'missing')[], version = 1, run = 1) {
  const key = { run, turn, request: turn }
  const calls = verdicts.map((_, i) => ({ name: computer, id: privateText + turn + '-' + i, input: privateText }))
  return [
    { event: 'model.start', run, turn, version },
    { event: 'model.request', ...key, effort: COMPUTER_EFFORT },
    { event: 'model.end', ...key, durationMs, outcome: 'completed', pairing: 'other',
      usage: { inputTokens: 100, cachedTokens: 60, outputTokens: 25 } },
    { event: 'model.response', ...key, calls, text: privateText },
    ...verdicts.flatMap((status, i) => status === 'missing' ? [] : [{
      event: 'computer.validation', ...key, version, callId: calls[i]!.id, status, elapsedMs, category: privateText
    }])
  ]
}

test('score rejected requests once and measure nonoverlapping time to validation across retries', async () => {
  const trial = schedule()[0]!
  trial.log = await log([
    { event: 'listen.commit' },
    { event: 'run.start', run: 1, taskId: privateText, planPrompt: trial.prompt, model: COMPUTER_MODEL,
      desktop: trial.platform, permissions: { input: true, screenshots: true } },
    ...decision(1, 1000, 900, ['rejected', 'rejected']),
    ...decision(2, 1500, 410, ['rejected']),
    ...decision(3, 1800, 290, ['accepted']),
    { event: 'tool.result', status: 'error', content: privateText }, // possible partial dispatch
    ...decision(4, 2200, 300, ['rejected']),
    ...decision(5, 2500, 200, []), // observation or plan alone
    ...decision(6, 2700, 110, ['accepted']),
    { event: 'run.end', outcome: 'returned' }
  ])
  const result = await scoreValidation(trial.log)
  expect(result).toMatchObject({
    retained: 6, evaluated: 6, rejected: 4, rejectionRate: 4 / 6,
    rejectedDecisions: 3, knownGenerationMs: 1610, missingGenerationTimes: 0, knownGenerationTokens: 375,
    acceptedNextDecision: 1, acceptedNextProposal: 2, repeated: 1, bursts: 2,
    recovered: 2, knownRecoveryMs: 1300, medianRecoveryMs: 650, missingRecoveryTimes: 0
  })
  const report = await score([trial])
  expect(report).toMatchObject([{ validation: result, verified: 0, unrated: 1 }])
  expect(JSON.stringify(report)).not.toContain(privateText)
})

test('recovery cannot cross a superseded decision, a pause, a log gap or the end of a task', async () => {
  const result = await scoreValidation(await log([
    ...decision(1, 100, 80, ['rejected']),
    { event: 'decision.invalidate', version: 2 },
    { event: 'model.discard' },
    ...decision(3, 400, 200, ['accepted'], 2),
    ...decision(4, 500, 90, ['rejected'], 2),
    { event: 'run.stop', source: 'pause' },
    { event: 'run.end', outcome: 'paused' },
    ...decision(1, 600, 90, ['accepted'], 4, 2),
    ...decision(2, 800, 100, ['rejected'], 4, 2),
    ...decision(3, 850, 30, ['missing'], 4, 2),
    { event: 'tool.result', status: 'denied' },
    ...decision(4, 1000, 90, ['accepted'], 4, 2),
    ...decision(5, 1300, null, ['rejected'], 4, 2)
  ]))
  expect(result).toMatchObject({
    retained: 8, evaluated: 7, unevaluated: 1, rejected: 4, rejectionRate: 4 / 7,
    superseded: 1, interrupted: 1, unresolved: 2, repeated: 0, bursts: 4, recovered: 0,
    missingGenerationTimes: 1, knownGenerationMs: 270, acceptedNextDecision: 0, medianRecoveryMs: null
  })
})

test('missing timings stay unknown and a denial without a validation event is never a rejection', async () => {
  expect(await scoreValidation(await log([
    ...decision(1, null, null, ['rejected']).filter(row => row.event !== 'model.end'),
    ...decision(2, 200, 10, ['accepted'])
  ]))).toMatchObject({
    acceptedNextDecision: 1, recovered: 1, missingGenerationTimes: 1, missingGenerationUsage: 1,
    missingRecoveryTimes: 1, medianRecoveryMs: null
  })
  expect(await scoreValidation(await log([
    ...decision(1, 100, 80, ['missing']),
    { event: 'tool.result', status: 'denied' }
  ]))).toMatchObject({ retained: 1, unevaluated: 1, rejected: 0, rejectionRate: null })
})

test('transport report separates prompt caching from reuse and omits arbitrary content, including IDs', async () => {
  const start = {
    event: 'model.request', run: 1, turn: 1, request: 1, transport: 'websocket', socketReused: true,
    incremental: false, reuseReason: 'arguments-changed', prepareMs: 2, inputItems: 4, payloadBytes: 999,
    model: privateText, imageCallIds: [privateText]
  }
  const end = {
    event: 'model.end', run: 1, turn: 1, request: 1, durationMs: 12, firstOutputMs: 7, outcome: 'completed',
    usage: { inputTokens: 200, cachedTokens: 180, outputTokens: 10, extra: privateText }
  }
  const report = await scoreTransport(await log([
    start, end, { ...start, request: 2, incremental: true, reuseReason: 'matched', payloadBytes: 333 },
    { ...end, request: 2, usage: { inputTokens: 100, cachedTokens: 0, outputTokens: 4 } }
  ]))
  expect(report).toMatchObject({
    requests: 2, incremental: 1, payloadBytes: 1332, inputTokens: 300, cachedTokens: 180, outputTokens: 14,
    details: [{ reuseReason: 'arguments-changed', prepareMs: 2, durationMs: 12 }, { reuseReason: 'matched' }]
  })
  expect(JSON.stringify(report)).not.toContain(privateText)
  const gap = await scoreTransport(await log([{ ...start, reuseReason: privateText }, { ...end, run: 2 }]))
  expect(gap).toMatchObject({ inputTokens: null, cachedTokens: null, details: [{ reuseReason: null, usage: null }] })
  expect(JSON.stringify(gap)).not.toContain(privateText)
})
