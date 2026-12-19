import { expect, test } from 'bun:test'
import { call, calls, fakeApi, text, type Responder } from '../../../test/fakeResponses'
import type { Desktop } from '../../../src/main/computer/desktop'
import { createArmTask, type Arm } from './arms'

const computer = 'mcp__computer__computer'
const plan = 'mcp__plan__update_plan'
const steps = [{ id: 'ink', goal: 'Two lines', status: 'pending' }]
const strokes = [[[11, 11], [20, 11]], [[21, 21], [30, 21]]]
const batch = { independent_strokes: true, actions: strokes.map((points, i) => ({
  kind: 'pointer_path', mode: 'drag', paths: [{ points }], ...(!i && { expect: { mode: 'same', focused: true } })
})) }
const decide = (arm: Arm) => arm === 'C' ? call(computer, { strokes })
  : call(plan, { version: 0, steps, computer: arm === 'A' ? batch : { strokes } })

async function setup(arm: Arm, ...script: Responder[]) {
  const api = fakeApi(...script)
  const task = await createArmTask(arm, 'Draw lines.')
  const events: string[] = []
  const control = { before: () => {}, scope: true, authority: true, verified: true }
  const desktop: Desktop = {
    platform: 'windows',
    async perform(action, _signal, baseline, position) {
      if (action.kind === 'look_at_screen') {
        events.push('view')
        return { width: 100, height: 100, data: 'AA==', mimeType: 'image/png' }
      }
      events.push([action.kind, baseline, position].join('/'))
    },
    async preflightStrokes(paths) {
      events.push('preflight/' + paths.length)
      control.before()
    },
    async verify(check) {
      events.push('check/' + check.mode + '/' + check.focused)
      return control.verified
        ? { outcome: 'confirmed', verified: true, reason: 'matched', sameWindow: true, enabled: true, password: false, hasKeyboardFocus: true }
        : { outcome: 'unknown', verified: false, reason: 'unavailable' }
    },
    async close() {}
  }
  return { task, control, events, requests: api.requests, run: () => task.start({
    auth: { kind: 'apiKey', key: 'fake' }, fetch: api.fetch, sessionsDir: '', signal: new AbortController().signal,
    permissions: { screenshots: true, input: control.authority }, checkTarget: () => control.scope, open: async () => desktop
  }) }
}

for (const arm of ['A', 'B', 'C'] as const) {
  test(arm + ' binds both strokes to the same executor checks and replays paired evidence', async () => {
    const f = await setup(arm, decide(arm), text('Complete'))
    const snapshot = await f.run()
    expect(snapshot.status).toBe('returned')
    expect(f.events).toEqual(['view', 'preflight/2', 'pointer_path/same/first', 'check/same/true', 'pointer_path//last', 'view'])
    expect(snapshot.progress.map(p => p.outcome)).toEqual(['confirmed', 'sent'])
    expect(!!snapshot.plan).toBe(arm !== 'C')
    const { input, tools } = f.requests[1]!.body
    expect(tools.some((t: { name: string }) => t.name === plan)).toBe(arm !== 'C')
    expect(JSON.stringify(tools).includes('"strokes"')).toBe(arm !== 'A')
    expect(JSON.stringify(tools).includes('"pointer_path"')).toBe(arm === 'A')
    const proposal = input.find((i: { type: string }) => i.type === 'function_call')
    const receipt = input.find((i: { type: string }) => i.type === 'function_call_output')
    expect(proposal.call_id).toBe(receipt.call_id)
    if (arm !== 'A') {
      expect(proposal.arguments).toBe('{}')
      expect(JSON.stringify(receipt.output)).toContain('Arguments withheld')
      expect(JSON.stringify(receipt.output)).toContain('Executor recorded v1 pointer_path confirmed matched, v1 pointer_path sent.')
    }
  })
  test(arm + ' blocks denied input, access loss, stale proposals and unknown intermediate checks', async () => {
    for (const failure of ['denied', 'access', 'guide', 'unknown']) {
      const f = await setup(arm, decide(arm), text('Stopped'))
      if (failure === 'denied') f.control.authority = false
      if (failure === 'access') f.control.before = () => { f.control.scope = false }
      if (failure === 'guide') f.control.before = () => f.task.enqueue('Change of direction')
      if (failure === 'unknown') f.control.verified = false
      const snapshot = await f.run()
      expect(f.events.filter(e => e.startsWith('pointer_path'))).toHaveLength(failure === 'unknown' ? 1 : 0)
      if (failure === 'access') {
        expect(snapshot.status).toBe('paused')
        expect(f.events).toEqual(['view', 'preflight/2'])
      }
      if (failure === 'guide') {
        expect(f.events.at(-1)).toBe('view')
        expect(JSON.stringify(f.requests[1]!.body.input)).toContain('Change of direction')
      }
    }
  })
}
test('B requires a plan and rejects malformed nested strokes before allowing a validated standalone correction', async () => {
  const f = await setup('B',
    call(computer, { strokes }),
    call(plan, { version: 0, steps, computer: { strokes, hidden: 'private' } }),
    call(computer, { strokes }),
    call(plan, { version: 1, steps: [{ ...steps[0], status: 'done' }], reply: 'Done.' }))
  const snapshot = await f.run()
  expect(snapshot.plan?.version).toBe(2)
  expect(snapshot.status).toBe('returned')
  expect(f.events.filter(e => e.startsWith('pointer_path'))).toHaveLength(2)
  const history = JSON.stringify(f.requests.at(-1)!.body.input)
  expect(history).toContain('Call update_plan')
  expect(history).toContain('Tool denied.')
  expect(history).not.toContain('private')
})
test('C rejects extra constraints, mixed or out-of-bounds strokes and multiple calls. No private input leaks into replay', async () => {
  const f = await setup('C',
    call(computer, { strokes, hidden: 'sensitive' }),
    call(computer, { strokes, actions: [{ kind: 'type_text', text: 'sensitive' }] }),
    call(computer, { strokes: [...strokes, [[1, 1], [100, 2]]] }),
    calls([{ name: computer, args: { strokes }, id: 'first' }, { name: computer, args: { strokes }, id: 'last' }]),
    text('Stopped'))
  await f.run()
  expect(f.events).toEqual(['view'])
  expect(JSON.stringify(f.requests.at(-1)!.body.input)).not.toContain('sensitive')
})
