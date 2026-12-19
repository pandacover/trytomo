import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { scorePlans, scoreTransport } from '../scripts/desktop-bench/hands-free/pilot'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask } from '../src/main/computer/run'
import { call, calls, fakeApi, text, type Responder } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-plan-pilot-')
const plan = 'mcp__plan__update_plan'
const computer = 'mcp__computer__computer'
const answer = 'I see all three bars.'
const rows = [4, 9, 14]
const stroke = (y: number) => ({ kind: 'pointer_path', mode: 'drag', paths: [{ points: [[3, y], [15, y]] }] })
const revision = (version: number) => ({
  version, steps: rows.slice(0, version ? 3 : 2).map((y, i) => ({
    id: 'bar' + i, goal: 'Draw bar at row ' + y, status: i < version ? 'done' : 'pending'
  }))
})

// Script the choices, including an obsolete proposal during the addition. The
// executor draws onto a synthetic pixel grid. No native desktop or provider.
async function draw(strategy: 'separate' | 'pair' | 'nested', planReply: boolean, rejectPaths = false) {
  const planAction = strategy === 'nested'
  const task = createComputerTask('Draw bars at rows 4 and 9 from x=3 to x=15.', { planning: true, planAction, planReply })
  const responses: Responder[] = []
  for (const [version, y] of rows.entries()) {
    const args = revision(version)
    const batch = { actions: [stroke(y)] }
    if (version === 1) responses.push(() => {
      task.enqueue('Add a third bar at row 14.')
      return call(plan, { ...args, ...(planAction && { computer: { actions: [stroke(19)] } }) }, 'stale')
    })
    if (rejectPaths && version === 1) {
      const invalid = { kind: 'pointer_path', mode: 'drag' }
      responses.push(call(plan, { ...args, computer: { actions: [invalid] } }),
        call(computer, { actions: [{ ...invalid, paths: 'private-value' }] }), call(computer, batch))
    } else if (planAction) responses.push(call(plan, { ...args, computer: batch }))
    else if (strategy === 'pair') responses.push(calls([
      { id: 'p' + version, name: plan, args }, { id: 'c' + version, name: computer, args: batch }
    ]))
    else responses.push(call(plan, args), call(computer, batch))
  }
  responses.push(call(plan, { ...revision(3), ...(planReply && { reply: answer }) }))
  if (!planReply) responses.push(text(answer))
  const api = fakeApi(...responses)
  const diagnostics = await createDiagnostics('windows', tempDir())
  const replies: string[] = []
  const pixels = Buffer.alloc(20 * 20)
  const result = await task.start({
    sessionsDir: tempDir(), diagnostics, auth: { kind: 'apiKey', key: 'fake' }, fetch: api.fetch,
    signal: new AbortController().signal, permissions: { screenshots: true, input: true },
    checkTarget: () => true, onText: delta => replies.push(delta),
    open: async () => ({
      platform: 'windows', async close() {},
      async perform(action) {
        if (action.kind === 'look_at_screen')
          return { width: 20, height: 20, mimeType: 'image/png', data: pixels.toString('base64') }
        if (action.kind !== 'pointer_path' || action.mode !== 'drag') throw new Error('Expected one stroke.')
        for (const path of action.paths) {
          const first = path.points[0]!
          const last = path.points.at(-1)!
          if (first.y !== last.y) throw new Error('Expected a horizontal bar.')
          for (let x = first.x; x <= last.x; x++) pixels[first.y * 20 + x] = 1
        }
      }
    })
  })
  const expected = Buffer.alloc(400)
  for (const y of rows) expected.fill(1, y * 20 + 3, y * 20 + 16)
  expect(pixels).toEqual(expected)
  expect(result).toMatchObject({ status: 'returned', plan: { version: 4, steps: revision(3).steps } })
  expect(result.progress.map(p => [p.stepId, p.planVersion, p.outcome])).toEqual([
    ['bar0', 1, 'sent'], ['bar1', 2, 'sent'], ['bar2', 3, 'sent']
  ])
  expect(replies).toEqual([answer])
  const final = api.requests[api.requests.length - (planReply ? 1 : 2)]!
  expect(JSON.stringify(final.body.input)).toContain(expected.toString('base64'))
  const file = join(diagnostics.directory, 'events.jsonl')
  const report = await scorePlans(file)
  const transport = await scoreTransport(file)
  expect(transport.requests).toBe(responses.length)
  expect(transport.payloadBytes).toBe(api.requests.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r.body)), 0))
  if (process.env.TOMO_PLAN_BENCH === '1') console.log({
    strategy, planReply, rejectPaths, requests: transport.requests, payloadBytes: transport.payloadBytes
  })
  expect(report).toMatchObject({
    planAction, planReply, runs: 1, runsEnded: 1, requests: responses.length, discarded: 1, dispatches: 3,
    withReply: { count: Number(planReply) }, repliesAccepted: Number(planReply), repliesRejected: 0
  })
  expect(JSON.stringify(report)).not.toMatch(/private-value|bars|stale|call_|windows/)
  return report
}

test('matched three-bar scripts compare separate calls, a legacy pair and both independent experiments', async () => {
  for (const [strategy, reply, requests, standalone, paired, nested] of [
    ['separate', false, 9, 4, 0, 0],
    ['pair', false, 6, 1, 3, 0],
    ['nested', false, 6, 1, 0, 3],
    ['separate', true, 8, 3, 0, 0],
    ['nested', true, 5, 0, 0, 3]
  ] as const) {
    expect(await draw(strategy, reply)).toMatchObject({
      requests, standalone: { count: standalone }, paired: { count: paired }, nested: { count: nested },
      validation: { retained: 3, evaluated: 3, rejected: 0 }
    })
  }
})

test('nested missing paths and an ordinary wrong-type correction cost two decisions before recovery', async () => {
  expect(await draw('nested', true, true)).toMatchObject({
    requests: 7, nested: { count: 3, missingGenerationTimes: 0 },
    validation: { retained: 5, evaluated: 5, rejected: 2, missingPaths: 1, wrongTypePaths: 1, unknownPathsReason: 0,
      repeated: 1, recovered: 1, acceptedNextDecision: 1, knownGenerationTokens: 2100 }
  })
})

test('score only retained proposals, keep rejected replies separate and reject mixed trial settings', async () => {
  const file = join(tempDir(), 'events.jsonl')
  const start = { event: 'run.start', taskId: 'private', planPrompt: 'example', planAction: true, planReply: true }
  const key = { run: 1, turn: 2, request: 2 }
  const events = [
    start,
    { event: 'model.end', run: 1, turn: 1, request: 1, pairing: 'plan-action', durationMs: 123 },
    { event: 'model.discard' },
    { event: 'model.end', ...key, pairing: 'plan-reply' },
    { event: 'model.response', ...key, calls: [{ id: 'private', name: plan, reply: true }] },
    { event: 'plan.reply', ...key, status: 'rejected', callId: 'private' }
  ]
  const write = () => Bun.write(file, events.map(e => JSON.stringify(e)).join('\n'))
  await write()
  const report = await scorePlans(file)
  expect(report).toMatchObject({
    paired: { count: 0 }, nested: { count: 0 }, withReply: { count: 1, missingGenerationTimes: 1 },
    repliesRejected: 1, repliesAccepted: 0, validation: { retained: 0 }
  })
  expect(JSON.stringify(report)).not.toContain('private')
  events.push({ ...start, planReply: false })
  await write()
  await expect(scorePlans(file)).rejects.toThrow('consistent')
})

test('legacy path rejections cannot establish omission or wrong type without a recorded reason', async () => {
  const file = join(tempDir(), 'events.jsonl')
  const key = { run: 1, turn: 1, request: 1 }
  await Bun.write(file, [
    { event: 'run.start', taskId: 'private', planPrompt: 'example' },
    { event: 'model.start', ...key },
    { event: 'model.response', ...key, calls: [{ id: 'private', name: computer }] },
    { event: 'computer.validation', ...key, callId: 'private', status: 'rejected',
      kind: 'pointer_path', category: 'invalid_type', path: 'actions[0].paths' }
  ].map(e => JSON.stringify(e)).join('\n'))
  expect(await scorePlans(file)).toMatchObject({
    planAction: null, planReply: null,
    validation: { rejected: 1, missingPaths: 0, wrongTypePaths: 0, unknownPathsReason: 1 }
  })
})
