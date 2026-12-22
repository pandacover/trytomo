import { expect, test } from 'bun:test'
import type { Options, QueryDiagnostic } from '../src/main/agent/runtime'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask } from '../src/main/computer/run'
import { assistants, fakeApi, opts, run, sse, text, textEvents } from './fakeResponses'
import { useTempDirs } from './kit'
import { withResponsesSocket } from './loopback'

const { tempDir } = useTempDirs('tomo-steering-')
const busy = () => new Response('sensitive error body', { status: 503, headers: { 'retry-after': '60' } })

test('committed guidance wakes HTTP backoff and starts one fresh decision on the same desktop', async () => {
  const task = createComputerTask('first', { planning: true })
  const api = fakeApi(busy(), text('done'))
  const diagnostics = await createDiagnostics('fixture', tempDir())
  const retry = Promise.withResolvers<void>()
  const events: string[] = []
  const result = task.start({
    auth: { kind: 'apiKey', key: 'fixture' }, fetch: api.fetch, sessionsDir: tempDir(),
    diagnostics: { ...diagnostics, record(event) {
      diagnostics.record(event)
      if (event.event === 'model.retry') retry.resolve()
    } },
    permissions: { screenshots: true, input: true }, checkTarget: () => true,
    signal: AbortSignal.timeout(3000),
    open: async () => {
      events.push('open')
      return {
        platform: 'windows',
        async perform(action) {
          events.push(action.kind)
          return { width: 100, height: 100, mimeType: 'image/png', data: 'YQ==' }
        },
        async verify() { throw new Error('Unexpected verification') },
        async close() { events.push('close') }
      }
    }
  })
  await retry.promise
  task.enqueue('second')
  task.enqueue('third')
  expect((await result).status).toBe('returned')
  expect(events).toEqual(['open', 'look_at_screen', 'look_at_screen', 'close'])
  expect(api.requests).toHaveLength(2)
  expect(JSON.stringify(api.requests[1]!.body.input)).toMatch(/second.*third/)
  const log = await Bun.file(diagnostics.directory + '/events.jsonl').text()
  expect(log).not.toMatch(/second|third|sensitive error body/)
  const rows = log.trim().split('\n').map(line => JSON.parse(line))
  expect(rows.filter(r => r.event === 'model.request').map(r => [r.run, r.turn, r.request])).toEqual([[1, 1, 1], [1, 2, 2]])
  expect(rows.filter(r => r.event === 'model.end').map(r => [r.outcome, r.usage?.inputTokens ?? null]))
    .toEqual([['failed', null], ['completed', 1000]])
  expect(rows.filter(r => r.event === 'model.discard')).toHaveLength(1)
  expect(rows.filter(r => r.event === 'model.refresh').map(r => r.version)).toEqual([3])
})

function steering() {
  let version = 1
  let current = 1
  let lifetime = new AbortController()
  const events: QueryDiagnostic[] = []
  const answers: string[] = []
  const options: Partial<Options> = {
    onDiagnostic: event => events.push(event),
    steering: {
      invalidated: () => lifetime.signal, changed: () => version !== current, version: () => current,
      async refresh() {
        current = version
        return [{ type: 'text', text: 'revised-' + current }]
      },
      answer: value => answers.push(value)
    }
  }
  return {
    options, events, answers,
    revise() {
      version++
      const old = lifetime
      lifetime = new AbortController()
      old.abort()
    },
    async prepareSteer(afterVersion: number) {
      const observed = version
      const input = [{ type: 'text' as const, text: `update ${afterVersion} to ${observed}` }]
      return {
        input, snapshot: input, invalidated: lifetime.signal, version: observed,
        commit() { current = observed; return true }
      }
    }
  }
}

for (const race of [false, true]) {
  test('native steering accounts for each response and publishes only current text' +
      (race ? ' when revised at successor completion' : ''), async () => {
    const f = steering()
    const sent: Record<string, any>[] = []
    const obsolete = textEvents(['private obsolete partial'])
    const parent = (obsolete[0]!.response as { id: string }).id
    let completed = 0
    const messages = await withResponsesSocket((send, body) => {
      switch (sent.push(body)) {
        case 1:
          obsolete.slice(0, -1).forEach(send)
          f.revise()
          break
        case 2:
          send({ type: 'response.steer.accepted', steer: { id: 'new', previous_response_id: parent } })
          send(obsolete.at(-1)!)
          textEvents(['successor']).forEach(send)
          break
        default:
          textEvents(['latest']).forEach(send)
      }
    }, () => run('initial', {
      credentials: { kind: 'chatgpt', token: async () => 'fixture' },
      model: 'gpt-6.2-sol', persistSession: false, includePartialMessages: true, websocket: true,
      steering: { ...f.options.steering!, prepareSteer: f.prepareSteer },
      onDiagnostic(event) {
        f.events.push(event)
        if (event.event === 'model.end' && ++completed === 2 && race) f.revise()
      }
    }))
    const requests = race ? 3 : 2
    expect(sent).toHaveLength(requests)
    expect(sent[1]).toMatchObject({ type: 'response.steer', previous_response_id: parent })
    expect(f.events.filter(e => e.event === 'model.steer')).toEqual([
      { event: 'model.steer', phase: 'sent', version: 2 },
      { event: 'model.steer', phase: 'accepted' }
    ])
    if (race) {
      expect(sent[2]).not.toHaveProperty('previous_response_id')
      expect(JSON.stringify(sent[2])).toContain('revised-3')
    }
    expect(f.answers).toEqual([race ? 'latest' : 'successor'])
    expect(assistants(messages)).toHaveLength(1)
    expect(assistants(messages)[0]!.message.usage).toMatchObject({ input_tokens: 800, output_tokens: 50 })
    expect(messages.at(-1)).toMatchObject({
      type: 'result', num_turns: requests, is_error: false,
      usage: { input_tokens: 800 * requests, cache_read_input_tokens: 200 * requests,
        output_tokens: 50 * requests, output_tokens_details: { thinking_tokens: 10 * requests } },
      total_cost_usd: expect.closeTo(0.00212 * requests, 8)
    })
    expect(JSON.stringify([messages, f.events, sent])).not.toContain('private obsolete partial')
    expect(f.events.filter(e => e.event === 'model.request').map(e => e.payloadBytes))
      .toEqual(sent.map(frame => Buffer.byteLength(JSON.stringify(frame))))
  })
}

for (const [kind, response] of [
  ['HTTP overload', busy],
  ['connection failure', () => { throw new Error('offline') }],
  ['context limit', () => new Response(JSON.stringify({ error: { code: 'context_length_exceeded' } }), { status: 400 })],
  ['dropped stream', () => sse(textEvents(['partial'], { complete: false }))],
  ['provider error', () => sse([{ type: 'response.failed', response: { error: { code: 'server_is_overloaded' } } }])]
] as const) {
  test('obsolete ' + kind + ' neither retries nor ends the task', async () => {
    const f = steering()
    const api = fakeApi(() => { f.revise(); return response() }, text('current'))
    await run('start', opts(api.fetch, f.options))
    expect(f.answers).toEqual(['current'])
    expect(api.requests).toHaveLength(2)
    expect(JSON.stringify(api.requests[1]!.body.input)).toContain('revised-2')
    expect(JSON.stringify(api.requests[1]!.body.input)).not.toContain('partial')
    expect(f.events.filter(e => e.event === 'model.retry')).toHaveLength(0)
    expect(f.events.filter(e => e.event === 'model.discard')).toEqual([{ event: 'model.discard', reason: 'superseded-request' }])
  })
}

test('an obsolete malformed pair is discarded before parsing, retaining reported usage without payloads', async () => {
  const f = steering()
  const api = fakeApi(() => {
    f.revise()
    return sse([{ type: 'response.completed', response: { output: [
      { type: 'function_call', name: 'mcp__plan__update_plan', call_id: 'a', arguments: '{"private":"goal"}' },
      { type: 'function_call', name: 'mcp__computer__computer', call_id: 'b', arguments: '{"private":' }
    ], usage: { input_tokens: 8, output_tokens: 3 } } }])
  }, sse([{ type: 'response.completed', response: { output: [] } }]))
  const messages = await run('start', opts(api.fetch, f.options))
  expect(messages.at(-1)).toMatchObject({ type: 'result', is_error: false, usage: { input_tokens: 8, output_tokens: 3 } })
  expect(JSON.stringify([f.events, api.requests[1]!.body.input])).not.toContain('private')
  expect(f.events.filter(e => e.event === 'model.end')).toMatchObject([
    { outcome: 'completed', pairing: 'plan-action', firstOutputMs: null,
      usage: { inputTokens: 8, outputTokens: 3, cachedTokens: null, reasoningTokens: null } },
    { outcome: 'completed', pairing: 'other', usage: null }
  ])
  expect(f.events.find(e => e.event === 'model.response')).toMatchObject({ usage: null })
  expect(f.events.find(e => e.event === 'model.discard')).toMatchObject({ reason: 'superseded-response' })
})

test('steering during token lookup prevents the stale send, and a real 401 still ends the query', async () => {
  const f = steering()
  let tokens = 0
  const api = fakeApi(() => { f.revise(); return new Response(null, { status: 401 }) })
  const messages = await run('start', opts(api.fetch, {
    ...f.options, credentials: { kind: 'chatgpt', token: async () => {
      if (!tokens++) f.revise()
      return 'fixture'
    } }
  }))
  expect(api.requests).toHaveLength(1)
  expect(JSON.stringify(api.requests[0]!.body.input)).toContain('revised-2')
  expect(assistants(messages)[0]!.error).toBe('authentication_failed')
  expect(f.events.filter(e => e.event === 'model.end')).toHaveLength(1)
})

test('a Stop racing a revision during stream backoff wins without sending a second request', async () => {
  const f = steering()
  const abortController = new AbortController()
  const api = fakeApi(sse(textEvents(['old'], { complete: false })))
  const work = run('start', opts(api.fetch, {
    ...f.options, abortController, onDiagnostic(event) {
      if (event.event === 'model.retry') queueMicrotask(() => { f.revise(); abortController.abort() })
    }
  }))
  await expect(work).rejects.toMatchObject({ name: 'AbortError' })
  expect(api.requests).toHaveLength(1)
  expect(f.answers).toEqual([])
})

test('a revision during stream backoff drops the partial continuation and starts on fresh input', async () => {
  const f = steering()
  const api = fakeApi(sse(textEvents(['obsolete'], { complete: false })), text('current'))
  await run('start', opts(api.fetch, {
    ...f.options, onDiagnostic(event) {
      f.events.push(event)
      if (event.event === 'model.retry') queueMicrotask(f.revise)
    }
  }))
  expect(f.answers).toEqual(['current'])
  expect(api.requests).toHaveLength(2)
  expect(JSON.stringify(api.requests[1]!.body.input)).toContain('revised-2')
  expect(JSON.stringify(api.requests[1]!.body.input)).not.toContain('obsolete')
  expect(f.events.filter(e => e.event === 'model.end')).toMatchObject([
    { outcome: 'failed', usage: null, firstOutputMs: expect.any(Number) },
    { outcome: 'completed', usage: { inputTokens: 1000, outputTokens: 50, cachedTokens: 200, reasoningTokens: 10 } }
  ])
})
