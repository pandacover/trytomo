import { expect, test } from 'bun:test'
import type { Diagnostics } from '../src/main/computer/diagnostics'
import type { Frame } from '../src/main/computer/desktop'
import { createComputerTask, type ComputerTaskRequest } from '../src/main/computer/run'
import { call, fakeApi, hanging, text, textEvents, type Req, type Responder } from './fakeResponses'
import { withResponsesSocket } from './loopback'

const computer = 'mcp__computer__computer'
const update = 'mcp__plan__update_plan'
const goal = 'Select the next item twice'
const guidance = 'Yes, continue'
const first = { kind: 'press_keys', combo: 'Tab', expect: { mode: 'same', focused: true } }
const next = { kind: 'press_keys', combo: 'Tab' }
const initial = () => call(computer, { batch: { actions: [first, next] } })
const corrected = () => call(computer, { batch: { actions: [{ ...next, combo: 'Enter' }] } })
const luna = (req: Req) => req.body.model === 'gpt-6-luna'
const stalled = () => hanging(textEvents(['never publish this'], { complete: false }))
const screen = (n: number): Frame => ({
  width: 320, height: 200, mimeType: 'image/png', data: Buffer.from('screen-' + n).toString('base64')
})

function fixture(planned = false, continuousObservation = false) {
  const task = createComputerTask(goal, { desktopMode: planned ? 'planned' : 'minimal', continuousObservation })
  const events: Parameters<Diagnostics['record']>[0][] = []
  const inputs: string[] = []
  const reads: boolean[] = []
  let takeover!: () => void
  const controls = {
    allowed: true,
    interrupt() { task.enqueue(guidance) },
    async read(_passive: boolean) { return screen(inputs.length) },
    take() { takeover() }
  }
  const request: ComputerTaskRequest = {
    sessionsDir: '', signal: AbortSignal.timeout(3500), permissions: { input: true, screenshots: true },
    checkTarget: () => controls.allowed,
    auth: { kind: 'login', account: { token: async () => 'fixture', refresh: async () => 'fixture', invalidate() {} } },
    diagnostics: {
      desktop: 'synthetic', directory: '', async flush() {}, recordInteraction() {}, recordVerification() {},
      record(event) { events.push(event) }
    },
    open: async take => {
      takeover = take
      return {
        platform: 'windows', async close() {},
        async perform(action) {
          if (action.kind === 'look_at_screen') {
            reads.push(!!action.passive)
            return controls.read(!!action.passive)
          }
          if (action.kind !== 'press_keys') throw Error('Unexpected input')
          inputs.push(action.keys.join('+'))
          if (inputs.length === 1) controls.interrupt()
        },
        async verify() {
          return { outcome: 'confirmed', verified: true, reason: 'matched', sameWindow: true,
            enabled: true, password: false, hasKeyboardFocus: true }
        }
      }
    }
  }
  async function run(...responses: Responder[]) {
    const api = fakeApi(...responses)
    const state = await task.start({ ...request, fetch: api.fetch })
    return { state, requests: api.requests, races: events.filter(event => event.event === 'guidance.race') }
  }
  return { inputs, reads, task, request, controls, events, run }
}

for (const route of ['R', 'H', 'X', 'C and A', 'failure']) {
  test('replacement remains live after Luna returns ' + route, async () => {
    const f = fixture()
    f.request.model = 'gpt-6.2-sol'
    const pending = Promise.withResolvers<Response>()
    const pair = (req: Req) => {
      if (!luna(req)) return pending.promise
      setImmediate(() => pending.resolve(corrected()))
      return route === 'failure' ? new Response('hidden error', { status: 401 }) : text(route)
    }
    const result = await f.run(initial(), pair, pair, text('finished'))
    expect(f.inputs).toEqual(['tab', 'enter'])
    expect(result.state.status).toBe('returned')
    expect(result.races[0]).toMatchObject({ outcome: 'replacement', pending: 1 })
    expect(result.requests.filter(luna)).toHaveLength(1)
    expect(result.requests.filter(r => !luna(r)).every(r => r.body.model === 'gpt-6.2-sol')).toBeTrue()
    expect(JSON.stringify(result.races)).not.toContain(goal)
  })
}

test('a ready correction wins during final pixel revalidation', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<Response>()
  const pair = (req: Req) => luna(req) ? text('C') : pending.promise
  f.controls.read = async passive => {
    if (passive && f.reads.length === 3) {
      pending.resolve(corrected())
      await Bun.sleep(10)
    }
    return screen(f.inputs.length)
  }
  const result = await f.run(initial(), pair, pair, text('returned'))
  expect(f.inputs).toEqual(['tab', 'enter'])
  expect(f.reads).toEqual([false, true, true, false, false])
  expect(result.races[0]?.outcome).toBe('replacement')
})

test('replacement cancels a silent classifier and ignores its late allow', async () => {
  const f = fixture()
  const late = Promise.withResolvers<Response>()
  const pair = (req: Req) => luna(req) ? late.promise : corrected()
  const result = await f.run(initial(), pair, pair, text('returned'))
  expect(result.requests.find(luna)?.signal?.aborted).toBeTrue()
  late.resolve(text('A'))
  await Bun.sleep(1)
  expect(f.inputs).toEqual(['tab', 'enter'])
  expect(result.races).toHaveLength(1)
})

test('changing pixels withhold a compatible queue and cost at most one fresh replacement', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<Response>()
  const pair = (req: Req) => luna(req) ? text('C') : pending.promise
  f.controls.read = async () => {
    if (f.reads.length === 3) setImmediate(() => pending.resolve(initial()))
    return screen(f.reads.length)
  }
  const result = await f.run(initial(), pair, pair, corrected(), text('done'))
  expect(result.requests).toHaveLength(5)
  expect(result.requests.filter(luna)).toHaveLength(1)
  expect(JSON.stringify(result.requests[3]!.body.input)).toContain(screen(5).data)
  expect(f.inputs).toEqual(['tab', 'enter'])
  expect(result.state.status).toBe('returned')
})

for (const intervention of ['guidance', 'takeover', 'pause', 'stop', 'target', 'permission']) {
  test(intervention + ' during revalidation cannot release stale input', async () => {
    const f = fixture()
    const pending = Promise.withResolvers<Response>()
    const pair = (req: Req) => luna(req) ? text('A') : pending.promise
    f.controls.read = async passive => {
      if (passive && f.reads.length === 3) {
        if (intervention === 'guidance') f.task.enqueue('Actually, do nothing')
        if (intervention === 'takeover') f.controls.take()
        if (intervention === 'pause') f.task.pause()
        if (intervention === 'stop') f.task.stop()
        if (intervention === 'target') f.controls.allowed = false
        if (intervention === 'permission') f.request.permissions.input = false
        setImmediate(() => pending.resolve(text('unchanged')))
      }
      return screen(f.inputs.length)
    }
    const result = await f.run(initial(), pair, pair, text('updated'))
    expect(f.inputs).toEqual(['tab'])
    expect(result.state.status).toBe(({ pause: 'paused', target: 'paused', stop: 'stopped', takeover: 'takeover' } as Record<string, typeof result.state.status>)[intervention] ?? 'returned')
    if (intervention === 'guidance') {
      expect(JSON.stringify(result.requests.at(-1)?.body)).toContain('Actually, do nothing')
      expect(result.requests.filter(luna)).toHaveLength(1)
    }
  })
}

test('a superseded revision cannot use even an immediate allow or duplicate an older request', async () => {
  const f = fixture()
  const pair = (req: Req) => {
    if (!luna(req)) return stalled()
    f.task.enqueue('Ignore that. Press Enter instead')
    return text('C')
  }
  const result = await f.run(initial(), pair, pair, corrected(), text('done'))
  expect(result.state.instructions.map(i => i.text)).toEqual([goal, guidance, 'Ignore that. Press Enter instead'])
  expect(f.inputs).toEqual(['tab', 'enter'])
  expect(result.requests.filter(luna)).toHaveLength(1)
})

test('a passive capture failure falls back once without sending Luna anything', async () => {
  const f = fixture()
  f.controls.read = async passive => {
    if (passive) throw Error('unavailable')
    return screen(1)
  }
  const result = await f.run(initial(), text('fresh'))
  expect(result.requests.filter(luna)).toBeEmpty()
  expect(f.reads).toEqual([false, true, false])
  expect(result.state.status).toBe('returned')
})

test('concurrent opt-out, single actions and uninterrupted batches make no auxiliary request', async () => {
  const old = process.env.TOMO_CONCURRENT
  try {
    process.env.TOMO_CONCURRENT = '0'
    const disabled = fixture()
    delete process.env.TOMO_CONCURRENT
    const single = fixture()
    const uninterrupted = fixture()
    uninterrupted.controls.interrupt = () => {}
    for (const f of [disabled, single, uninterrupted]) {
      const result = await f.run(f === single ? corrected() : initial(), text('done'))
      expect(result.state.status).toBe('returned')
      expect(result.requests.filter(luna)).toBeEmpty()
      expect(result.races).toBeEmpty()
    }
    expect(disabled.inputs).toEqual(['tab'])
    expect(uninterrupted.inputs).toEqual(['tab', 'tab'])
  } finally {
    if (old === undefined) delete process.env.TOMO_CONCURRENT
    else process.env.TOMO_CONCURRENT = old
  }
})

test('a planned WebSocket race resumes only the bound step, retires Terra and refreshes context', async () => {
  const f = fixture(true)
  const steps = [{ id: 'move', goal, status: 'pending' }]
  const sent: Record<string, any>[] = []
  const proposal = (id: string, name: string, args: object) => ({ type: 'response.completed', response: {
    id, status: 'completed', output: [{ type: 'function_call', status: 'completed', call_id: id, name, arguments: JSON.stringify(args) }]
  } })
  let allow: (() => void) | undefined
  const state = await withResponsesSocket((send, body) => {
    sent.push(body)
    if (body.model === 'gpt-6-luna') allow = () => send(textEvents(['C']).at(-1)!)
    if (sent.length === 1) send(proposal('plan', update, { version: 0, steps, computer: { actions: [first, next] } }))
    if (sent.length === 3) allow!()
    // This new proposal still needs its own updated plan.
    if (sent.length === 4) send(proposal('old-plan', computer, { actions: [next] }))
    if (sent.length === 5) textEvents(['done']).forEach(send)
  }, () => f.task.start(f.request))
  expect(state.status).toBe('returned')
  expect(f.inputs).toEqual(['tab', 'tab'])
  expect(state.progress).toMatchObject([
    { version: 1, outcome: 'confirmed', stepId: 'move', planVersion: 1 },
    { version: 2, outcome: 'sent', stepId: 'move', planVersion: 1 }
  ])
  expect(state.plan?.instructionVersion).toBe(0)
  expect(sent[3]).not.toHaveProperty('previous_response_id')
  const refreshed = JSON.stringify(sent[3]!.input)
  for (const value of [guidance, 'Attempted 1 of 1', screen(2).data, 'Working plan']) expect(refreshed).toContain(value)
  expect(JSON.stringify(sent[4]!.input)).toContain('current pending step')
  expect(f.events.filter(event => event.event === 'guidance.race')).toMatchObject([{ outcome: 'resumed', attempted: 1 }])
})

test('another instruction replaces an unresponsive executor after Luna has already declined', async () => {
  const f = fixture()
  const late = Promise.withResolvers<Response>()
  const pair = (req: Req) => {
    if (!luna(req)) return late.promise
    setImmediate(() => f.task.enqueue('Press Enter instead'))
    return text('H')
  }
  const result = await f.run(initial(), pair, pair, corrected(), text('done'))
  late.resolve(initial())
  await Bun.sleep(5)
  expect(result.state.status).toBe('returned')
  expect(f.inputs).toEqual(['tab', 'enter'])
  expect(result.requests.filter(luna)).toHaveLength(1)
  expect(result.requests.find((req, i) => i > 0 && !luna(req))?.signal?.aborted).toBeTrue()
  expect(f.events.at(-1)?.event).toBe('run.end')
})

test('a stable visual change revokes both requests without inventing additional guidance', async () => {
  const f = fixture(false, true)
  f.controls.read = async () => screen(f.reads.length > 2 ? 2 : 1)
  const result = await f.run(initial(), stalled, stalled, text('updated'))
  expect(result.state.status).toBe('returned')
  expect(f.inputs).toEqual(['tab'])
  expect(result.requests.slice(1, 3).every(req => req.signal?.aborted)).toBeTrue()
  expect(result.requests.filter(luna)).toHaveLength(1)
  expect(JSON.stringify(result.requests.at(-1)?.body.input)).toContain(screen(2).data)
  expect(result.state.instructions.map(item => item.text)).toEqual([goal, guidance])
})

test('coalesced revisions cannot release the queue using just the last confirmation', async () => {
  const f = fixture()
  f.controls.interrupt = () => {
    f.task.enqueue('Use Enter instead')
    f.task.enqueue('Yes, go ahead')
  }
  const result = await f.run(initial(), corrected(), text('updated'))
  expect(f.inputs).toEqual(['tab', 'enter'])
  expect(result.requests.filter(luna)).toBeEmpty()
  expect(result.state.instructions.map(item => item.text)).toEqual([goal, 'Use Enter instead', 'Yes, go ahead'])
})
