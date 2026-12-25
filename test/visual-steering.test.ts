import { expect, test } from 'bun:test'
import type { Action, Frame } from '../src/main/computer/desktop'
import type { Diagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask, type ComputerTaskOptions, type ComputerTaskRequest } from '../src/main/computer/run'
import { call, fakeApi, hanging, text, textEvents } from './fakeResponses'
import { withResponsesSocket } from './loopback'

type Event = Parameters<Diagnostics['record']>[0]
const frame = (name: string): Frame => ({
  width: 400, height: 200, mimeType: 'image/png', data: Buffer.from('fixture-' + name).toString('base64')
})
const created = (id: string) => ({ type: 'response.created', response: { id, output: [], status: 'in_progress' } })
const computer = 'mcp__computer__computer'
const click = { kind: 'click', x: 300, y: 30, button: null, count: null, expect: null }
function fixture(options: ComputerTaskOptions, read: (passive: boolean, signal: AbortSignal) => Frame | Promise<Frame>) {
  const task = createComputerTask('Select the new target', {
    desktopMode: 'minimal', continuousObservation: true, concurrent: false, ...options
  })
  let takeover: () => void
  let busy = false
  let overlapped = false
  const inputs: Action[] = []
  const answers: string[] = []
  const events: Event[] = []
  const request: ComputerTaskRequest = {
    auth: { kind: 'login', account: { token: async () => 'fixture', refresh: async () => 'fixture', invalidate() {} } },
    sessionsDir: '', permissions: { screenshots: true, input: true }, signal: AbortSignal.timeout(3500),
    checkTarget: () => true, onText: value => answers.push(value),
    diagnostics: {
      desktop: 'synthetic', directory: '', async flush() {}, recordInteraction() {}, recordVerification() {},
      record(event) { events.push(event) }
    },
    open: async take => {
      takeover = take
      return {
        platform: 'macos', async close() {},
        async perform(action, signal) {
          if (busy) overlapped = true
          busy = true
          try {
            if (action.kind === 'look_at_screen') return await read(!!action.passive, signal)
            inputs.push(action)
          } finally { busy = false }
        }
      }
    }
  }
  return { task, request, inputs, answers, events, takeover: () => takeover(), overlapped: () => overlapped }
}

for (const desktopMode of ['minimal', 'planned'] as const) {
  test(desktopMode + ' steers a quiet WebSocket on stable visual change without manufacturing user guidance', async () => {
    let sampled = 0
    const f = fixture({ desktopMode }, passive => {
      if (passive) { sampled++; return frame('local-only') }
      return sampled ? frame('fresh') : frame('initial')
    })
    const sent: Record<string, any>[] = []
    const state = await withResponsesSocket((send, body) => {
      if (sent.push(body) === 1) return send(created('old'))
      send({ type: 'response.steer.accepted', steer: { id: 'scene', previous_response_id: 'old' } })
      send({ type: 'response.incomplete', response: { id: 'old', incomplete_details: { reason: 'steered' }, output: [] } })
      textEvents(['Current view']).forEach(send)
    }, () => f.task.start(f.request))
    expect(state.status).toBe('returned')
    expect(state.instructions.map(i => i.text)).toEqual(['Select the new target'])
    expect(state.progress).toBeEmpty()
    expect(sent.map(b => b.type)).toEqual(['response.create', 'response.steer'])
    expect(sent[1]!.previous_response_id).toBe('old')
    const delta = JSON.stringify(sent[1]!.input)
    expect(delta).toContain('No new user instruction')
    expect(delta).toContain(frame('fresh').data)
    expect(JSON.stringify([sent, f.events])).not.toContain(frame('local-only').data)
    expect(f.events.filter(e => e.event === 'decision.invalidate')).toEqual([
      { event: 'decision.invalidate', previous: 1, version: 2, source: 'visual' }
    ])
    expect(f.answers).toEqual(['Current view'])
    expect(f.overlapped()).toBe(false)
  })

  test(desktopMode + ' folds speech during a visual refresh into one replacement and executes only the current decision', async () => {
    const batch = { actions: [click] }
    let reads = 0
    const f = fixture({ desktopMode, concurrent: true }, passive => {
      if (passive) return frame('local')
      if (++reads === 2) f.task.enqueue('And report its size')
      return frame(String(reads))
    })
    const api = fakeApi(hanging([created('old')]), ...(desktopMode === 'planned' ? [
      call('mcp__plan__update_plan', { version: 0, steps: [{ id: 'select', goal: 'select target', status: 'pending', dependsOn: null }] })
    ] : []), call(computer, desktopMode === 'minimal' ? { batch } : batch), text('Current result'))
    const state = await f.task.start({ ...f.request, fetch: api.fetch })
    expect(state.status).toBe('returned')
    expect(api.requests[0]!.signal?.aborted).toBe(true)
    const current = JSON.stringify(api.requests[1]!.body.input)
    expect(current).toContain('And report its size')
    expect(current).toContain(frame('3').data)
    expect(current).not.toContain(frame('2').data)
    expect(state.instructions.map(i => i.version)).toEqual([0, 3])
    expect(f.inputs).toEqual([{ kind: 'click', x: 300, y: 30, count: 1, button: 'left' }])
    expect(state.progress).toMatchObject([{ kind: 'click', outcome: 'sent', version: 3 }])
    expect(f.answers).toEqual(['Current result'])
    expect(f.overlapped()).toBe(false)
  })
}

for (const interrupt of ['stop', 'takeover', 'withdraw'] as const) {
  test(interrupt + ' during passive observation prevents refresh and input', async () => {
    let samples = 0
    const f = fixture({}, (passive, signal) => {
      if (!passive) return frame('initial')
      samples++
      if (interrupt === 'withdraw') f.request.permissions.screenshots = false
      else {
        if (interrupt === 'stop') f.task.stop()
        else f.takeover()
        expect(signal.aborted).toBe(true)
        return new Promise<Frame>(() => {})
      }
      return frame('private')
    })
    const api = fakeApi(hanging([created('active')]))
    const state = await f.task.start({ ...f.request, fetch: api.fetch })
    expect(state.status).toBe(interrupt === 'withdraw' ? 'paused' : interrupt === 'stop' ? 'stopped' : 'takeover')
    expect(samples).toBe(1)
    expect(api.requests).toHaveLength(1)
    expect(f.inputs).toBeEmpty()
    expect(JSON.stringify(f.events)).not.toContain(frame('private').data)
  })
}

test('a voice correction during a passive read waits for the helper, then gets its own fresh image', async () => {
  const f = fixture({ concurrent: true }, async passive => {
    if (!passive) return frame('current')
    f.task.enqueue('Use the second one')
    await Bun.sleep(30)
    return frame('obsolete')
  })
  const api = fakeApi(hanging([created('active')]), text('Revised'))
  const state = await f.task.start({ ...f.request, fetch: api.fetch })
  expect(state.status).toBe('returned')
  expect(state.instructions.at(-1)?.text).toBe('Use the second one')
  expect(f.overlapped()).toBe(false)
  expect(JSON.stringify(api.requests[1]!.body.input)).not.toContain(frame('obsolete').data)
  expect(f.events.filter(e => e.event === 'decision.invalidate')).toHaveLength(1)
})

test('a tool waits for the last read and its returned screenshot becomes the next decision baseline', async () => {
  let samples = 0
  const first = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  const f = fixture({}, async passive => {
    if (!passive) return frame(f.inputs.length ? 'after' : 'before')
    if (++samples === 1) {
      first.resolve()
      await Bun.sleep(40)
      // The first read still precedes dispatch. A persistent change here
      // would now correctly require another decision.
      return frame('before')
    } else if (samples === 4) done.resolve()
    return frame('after')
  })
  const api = fakeApi(async () => {
    await first.promise
    return call(computer, { batch: { actions: [click] } })
  }, async () => {
    await done.promise
    return text('Result observed')
  })
  const state = await f.task.start({ ...f.request, fetch: api.fetch })
  expect(state.status).toBe('returned')
  expect(f.inputs).toHaveLength(1)
  expect(f.overlapped()).toBe(false)
  expect(f.events.filter(e => e.event === 'decision.invalidate')).toBeEmpty()
  expect(f.answers).toEqual(['Result observed'])
})

test('screen sampling and replacement default on, allow opt-out and stay inert outside live steering', async () => {
  const flags = ['TOMO_CONTINUOUS_OBSERVATION', 'TOMO_CONCURRENT', 'TOMO_WS_RECONNECT_IDLE'] as const
  const original = flags.map(key => process.env[key])
  try {
    for (const key of flags) delete process.env[key]
    for (const desktopMode of ['planned', 'minimal'] as const) {
      const f = fixture({ desktopMode, concurrent: undefined, continuousObservation: undefined }, () => frame('same'))
      await f.task.start({ ...f.request, fetch: fakeApi(text('Ready')).fetch })
      expect(f.events[0]).toMatchObject({ event: 'run.start', continuousObservation: true, concurrent: true, reconnectIdle: true })
    }
    for (const options of [{ desktopMode: undefined }, { continuousObservation: false, concurrent: false }]) {
      let passiveReads = 0
      const f = fixture(options, passive => {
        if (passive) passiveReads++
        return frame('same')
      })
      const api = fakeApi(async () => { await Bun.sleep(300); return text('Ready') })
      expect((await f.task.start({ ...f.request, fetch: api.fetch })).status).toBe('returned')
      expect(passiveReads).toBe(0)
    }
    for (const key of flags) process.env[key] = '0'
    const disabled = fixture({ concurrent: undefined, continuousObservation: undefined }, () => frame('same'))
    await disabled.task.start({ ...disabled.request, fetch: fakeApi(text('Ready')).fetch })
    expect(disabled.events[0]).toMatchObject({ event: 'run.start', continuousObservation: false, concurrent: false, reconnectIdle: false })
    const forced = fixture({ reconnectIdle: true, concurrent: true, continuousObservation: true }, () => frame('same'))
    await forced.task.start({ ...forced.request, fetch: fakeApi(text('Ready')).fetch })
    expect(forced.events[0]).toMatchObject({ event: 'run.start', continuousObservation: true, concurrent: true, reconnectIdle: true })
  } finally {
    flags.forEach((key, i) => {
      if (original[i] === undefined) delete process.env[key]
      else process.env[key] = original[i]
    })
  }
})

test('a visual revision discards stale HTTP input and preserves the prior execution receipt', async () => {
  const invalidated = Promise.withResolvers<void>()
  let views = 0
  const f = fixture({}, passive => {
    if (passive) return frame('moved')
    return frame('view-' + ++views)
  })
  const diagnostics = f.request.diagnostics!
  const api = fakeApi(call(computer, { batch: { actions: [click] } }), async () => {
    await invalidated.promise
    return call(computer, { batch: { actions: [{ ...click, x: 100 }] } })
  }, text('Reviewed'))
  const state = await f.task.start({ ...f.request, fetch: api.fetch, diagnostics: {
    ...diagnostics,
    record(event) {
      diagnostics.record(event)
      if (event.event === 'decision.invalidate') invalidated.resolve()
    }
  } })
  expect(state.status).toBe('returned')
  expect(f.inputs).toMatchObject([{ kind: 'click', x: 300 }])
  expect(state.progress).toMatchObject([{ version: 1, kind: 'click', outcome: 'sent' }])
  expect(state.instructions).toHaveLength(1)
  const revised = JSON.stringify(api.requests[2]!.body.input)
  expect(revised).toContain(frame('view-3').data)
  expect(revised).toContain('sent')
  expect(JSON.stringify(f.events)).not.toContain(frame('view-3').data)
  expect(f.answers).toEqual(['Reviewed'])
})

test('a stuck passive read yields control before a queued tool can use the same helper', async () => {
  const started = Promise.withResolvers<void>()
  const read = Promise.withResolvers<Frame>()
  const f = fixture({}, passive => {
    if (!passive) return frame('initial')
    started.resolve()
    return read.promise
  })
  const api = fakeApi(async () => {
    await started.promise
    return call(computer, { batch: { actions: [click] } })
  })
  try {
    const state = await f.task.start({ ...f.request, fetch: api.fetch })
    expect(state.status).toBe('paused')
    expect(state.progress).toBeEmpty()
    expect(f.inputs).toBeEmpty()
    expect(f.overlapped()).toBe(false)
  } finally { read.resolve(frame('late')) }
})
