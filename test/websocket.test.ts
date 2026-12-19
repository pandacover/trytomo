import { afterEach, expect, test } from 'bun:test'
import { createResponseStream, Superseded, type ClientOptions } from '../src/main/agent/runtime/client'
import type { RequestReuse } from '../src/main/agent/runtime/types'
import { createSdkMcpServer, tool } from '../src/main/agent/runtime'
import { run, sse, text, toolResults } from './fakeResponses'

const cleanup: (() => void)[] = []
afterEach(() => { for (const f of cleanup.splice(0)) f() })

function fixture(reply: (ws: Bun.ServerWebSocket<unknown>, turn: number) => void, allowUpgrade = true, httpReply = (_turn: number) => text('done')) {
  const sockets: Record<string, any>[] = []
  const http: Record<string, any>[] = []
  const upgrades: Headers[] = []
  const requests: (RequestReuse & { payloadBytes: number })[] = []
  const closed = Promise.withResolvers<void>()
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req, server) {
      if (new URL(req.url).pathname !== '/v1/responses') return new Response(null, { status: 404 })
      if (req.headers.has('upgrade')) {
        upgrades.push(req.headers)
        if (allowUpgrade && server.upgrade(req)) return
        return new Response(null, { status: 403 })
      }
      http.push(await req.json() as Record<string, any>)
      return httpReply(http.length)
    },
    websocket: {
      message(ws, data) {
        sockets.push(JSON.parse(String(data)))
        reply(ws, sockets.length)
      },
      close() { closed.resolve() }
    }
  })
  const options: ClientOptions = {
    credentials: { kind: 'chatgpt', token: async () => 'fixture' },
    baseURL: `http://127.0.0.1:${server.port}/v1/`, clientApp: 'tomo/computer',
    signal: new AbortController().signal, maxRetries: 0,
    onRequest: (_transport, _input, _previous, payloadBytes, reuse) => { requests.push({ ...reuse, payloadBytes }) }
  }
  const session = createResponseStream()
  cleanup.push(() => { session.close(); void server.stop(true) })
  const request = (input: unknown[], extra?: Partial<ClientOptions>) => Array.fromAsync(session.stream({
    model: 'test', input, instructions: 'test', tools: [], reasoning: { effort: 'medium' }
  }, { ...options, ...extra }))
  return { ...session, options, request, requests, sockets, upgrades, http, closed: closed.promise }
}

const prompt = { type: 'message', role: 'user', content: 'go' }
const call = { type: 'function_call', call_id: 'a', name: 'mcp__test__act', arguments: '{ }' }
const result = { type: 'function_call_output', call_id: 'a', output: 'done' }
const completion = (id: string, output: unknown[] = []) => JSON.stringify({ type: 'response.completed', response: { id, output } })

test('reuses one authenticated socket, sends only new input and resets after a history change', async () => {
  const f = fixture((ws, turn) => ws.send(completion('r' + turn, turn === 1 ? [call] : [])))
  await f.request([prompt])
  await f.request([prompt, { ...call, arguments: '{}' }, result])
  await f.request([prompt, call, { ...result, output: 'omitted' }, prompt])
  f.close()
  await f.closed
  expect(f.upgrades).toHaveLength(1)
  expect(f.upgrades[0]!.get('authorization')).toBe('Bearer fixture')
  expect(f.upgrades[0]!.get('user-agent')).toBe('tomo/computer')
  expect(f.sockets[0]).toMatchObject({ type: 'response.create', input: [prompt], store: false })
  expect(f.sockets[1]).toMatchObject({ previous_response_id: 'r1', input: [result], instructions: 'test', reasoning: { effort: 'medium' } })
  expect(f.sockets[1]).not.toHaveProperty('stream')
  expect(f.sockets[2]).not.toHaveProperty('previous_response_id')
  expect(f.sockets[2]!.input).toHaveLength(4)
  expect(f.http).toHaveLength(0)
  expect(f.requests).toMatchObject([
    { reuseReason: 'initial', socketReused: false, prefixItems: 0, matchedItems: null, fullInputItems: 1 },
    { reuseReason: 'matched', socketReused: true, prefixItems: 2, matchedItems: 2, fullInputItems: 3 },
    { reuseReason: 'history-changed', socketReused: true, prefixItems: 3, matchedItems: 2, fullInputItems: 4 }
  ])
  expect(f.requests.map(r => r.payloadBytes)).toEqual(f.sockets.map(body => Buffer.byteLength(JSON.stringify(body))))
  expect(f.requests.every(r => r.prepareMs >= 0)).toBe(true)
})

test('a masked argument in the journal supersedes the unmasked response', async () => {
  const f = fixture((ws, turn) => ws.send(completion('r' + turn, [{ ...call, arguments: '{"text":"private"}' }])))
  const [event] = await f.request([prompt])
  const output = (event!.response as { output: (typeof call)[] }).output
  output[0]!.arguments = '{"text":"[text hidden]"}'
  await f.request([prompt, ...output, result])
  expect(f.sockets[1]).not.toHaveProperty('previous_response_id')
  expect(f.sockets[1]!.input).toEqual([prompt, ...output, result])
  expect(f.requests[1]).toMatchObject({ reuseReason: 'arguments-changed', socketReused: true, matchedItems: 1 })
  expect(JSON.stringify(f.requests)).not.toMatch(/private|hidden|fixture|mcp__test|r1/)
})

test('never inherit omitted keys, rounded numbers, changed string contents or coerced arguments', async () => {
  for (const [raw, journal] of [
    ['{"x":"private","x":1}', '{"x":1}'],
    ['{"x":9007199254740993}', '{"x":9007199254740992}'],
    ['{"x":"a b"}', '{"x":"ab"}'],
    [null, 'null']
  ]) {
    const f = fixture(ws => ws.send(completion('first', [{ ...call, arguments: raw }])))
    await f.request([prompt])
    await f.request([prompt, { ...call, arguments: journal }, result])
    expect(f.sockets[1]).not.toHaveProperty('previous_response_id')
    expect(f.requests[1]!.reuseReason).toBe('arguments-changed')
  }
})

test('an empty terminal output cannot authorize inheritance of an earlier streamed call', async () => {
  const f = fixture((ws, turn) => {
    if (turn === 1) ws.send(JSON.stringify({ type: 'response.output_item.done', item: { ...call, arguments: '{"text":"private"}' } }))
    ws.send(completion('r' + turn))
  })
  await f.request([prompt])
  // The query uses item events as a fallback when terminal output is empty.
  await f.request([prompt, { ...call, arguments: '{"text":"[hidden]"}' }, result])
  expect(f.sockets[1]).not.toHaveProperty('previous_response_id')
  expect(f.requests[1]!.reuseReason).toBe('missing-response')
})

test('diagnose unusable completions, short inputs and changed messages without disclosing content', async () => {
  const f = fixture((ws, n) => ws.send(n === 1
    ? JSON.stringify({ type: 'response.incomplete', response: { id: 'unused', output: [] } })
    : completion(n === 2 ? '' : 'usable')))
  for (let n = 0; n < 4; n++) await f.request([prompt])
  await f.request([{ ...prompt, content: 'private' }, prompt])
  expect(f.requests.map(r => r.reuseReason)).toEqual(['initial', 'incomplete', 'missing-response', 'no-new-input', 'message-changed'])
  expect(f.sockets.every(body => !body.previous_response_id)).toBe(true)
  expect(JSON.stringify(f.requests)).not.toContain('private')
})

test('idle reconnect opts in to fresh authentication and full replay before reusing the new prefix', async () => {
  for (const reconnectIdle of [false, true]) {
    let tokens = 0
    const f = fixture((ws, n) => {
      ws.send(completion('r' + n))
      if (n === 1) ws.close()
    })
    const options: Partial<ClientOptions> = {
      reconnectIdle,
      credentials: { kind: 'chatgpt', token: async () => 'fixture-' + ++tokens }
    }
    await f.request([prompt], options)
    await f.closed
    // Bun resolves the server-side close before the client handles that frame.
    await Bun.sleep(25)
    await f.request([prompt, prompt], options)
    await f.request([prompt, prompt, prompt], options)
    expect(f.requests.map(r => r.reuseReason)).toEqual(reconnectIdle
      ? ['initial', 'idle-reconnect', 'matched'] : ['initial', 'idle-fallback', 'http-fallback'])
    expect(f.upgrades).toHaveLength(reconnectIdle ? 2 : 1)
    if (reconnectIdle) {
      expect(f.upgrades[1]!.get('authorization')).toBe('Bearer fixture-2')
      expect(f.sockets[1]).not.toHaveProperty('previous_response_id')
      expect(f.sockets[1]!.input).toEqual([prompt, prompt])
      expect(f.sockets[2]).toMatchObject({ previous_response_id: 'r2', input: [prompt] })
      expect(f.requests[1]).toMatchObject({ socketReused: false, prefixItems: 0 })
      expect(f.http).toHaveLength(0)
    } else expect(f.http).toHaveLength(2)
  }
})

test('query recovers a missing continuation over HTTP without repeating an action', async () => {
  const f = fixture((ws, turn) => ws.send(turn === 1 ? completion('r1', [call]) :
    JSON.stringify({ type: 'error', status: 400, error: { code: 'previous_response_not_found' } })))
  let actions = 0
  const server = createSdkMcpServer({ name: 'test', tools: [
    tool('act', 'Act', {}, async () => { actions++; return { content: [{ type: 'text', text: 'done' }] } })
  ] })
  const events: unknown[] = []
  const messages = await run('go', {
    credentials: f.options.credentials, baseURL: f.options.baseURL, websocket: true, persistSession: false,
    mcpServers: { test: server }, reconnectIdle: true,
    onDiagnostic: e => { if (e.event === 'model.request') events.push([e.transport, e.incremental, e.reuseReason]) }
  })
  expect(actions).toBe(1)
  expect(toolResults(messages)).toHaveLength(1)
  expect(events).toEqual([['websocket', false, 'initial'], ['websocket', true, 'matched'], ['http', false, 'previous-not-found']])
  expect(f.sockets[1]!.input).toEqual([result])
  expect(f.http).toHaveLength(1)
  expect(f.http[0]!.input.map((item: any) => item.type)).toEqual(['message', 'function_call', 'function_call_output'])
  expect(f.http[0]).not.toHaveProperty('previous_response_id')
})

test('a rejected upgrade falls back once, then stays on HTTP', async () => {
  const f = fixture(() => {}, false)
  await f.request([prompt])
  await f.request([prompt, prompt])
  expect(f.upgrades).toHaveLength(1)
  expect(f.http.map(req => req.input)).toEqual([[prompt], [prompt, prompt]])
})

test('a partial stream is surfaced to the query for continuation, never silently replayed', async () => {
  const f = fixture(ws => {
    ws.send(JSON.stringify({ type: 'response.output_text.delta', delta: 'Hello' }))
    ws.close()
  })
  await expect(f.request([prompt], { reconnectIdle: true })).rejects.toMatchObject({ retryable: true })
  expect(f.http).toHaveLength(0)
  await f.request([prompt], { reconnectIdle: true })
  expect(f.http).toHaveLength(1)
})

test('abort during a silent request closes the socket without a retry', async () => {
  const controller = new AbortController()
  const f = fixture(() => controller.abort())
  await expect(f.request([prompt], { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  await f.closed
  expect(f.http).toHaveLength(0)
})

test('idle timeout on a silent socket triggers HTTP fallback', async () => {
  const f = fixture(() => {})
  await f.request([prompt], { idleTimeoutMs: 80 })
  expect(f.http).toHaveLength(1)
})

test('a disconnected ChatGPT account is invalidated without a fallback request', async () => {
  const f = fixture(ws => ws.send(JSON.stringify({
    type: 'error', status: 401, error: { code: 'subscription_sharing_invalid_user' }
  })))
  let invalidated = false
  await expect(f.request([prompt], {
    credentials: { kind: 'chatgpt', token: async () => 'fixture', invalidate: () => { invalidated = true } }
  })).rejects.toMatchObject({ kind: 'authentication_failed', retryable: false })
  expect(invalidated).toBe(true)
  expect(f.http).toHaveLength(0)
})

test('a superseded socket failure skips fallback for the obsolete decision only', async () => {
  const revoked = new AbortController()
  const f = fixture(ws => { revoked.abort(); ws.close() })
  const retries: number[] = []
  await expect(f.request([prompt], { superseded: revoked.signal, onRetry: n => retries.push(n) })).rejects.toBeInstanceOf(Superseded)
  expect(retries).toHaveLength(0)
  expect(f.http).toHaveLength(0)
  await f.request([prompt, prompt])
  expect(f.http.map(req => req.input)).toEqual([[prompt, prompt]])
})

// Matched transport-only experiment. The advisory signal is the shipping policy.
// A request signal models the alternative without enabling it in the decision loop.
test('compare discarded completion and request cancellation over three matched exchanges', async () => {
  const revised = { ...prompt, content: 'revised' }
  const reply = (id: string, output: unknown[]) => ({
    type: 'response.completed', response: { id, output, usage: { input_tokens: 100, output_tokens: 20 } }
  })
  const corrected = reply('corrected', [call])
  const verified = reply('verified', [{ type: 'message', role: 'assistant', content: 'done' }])
  const trial = async (cancel: boolean) => {
    const stale = new AbortController()
    const f = fixture((ws, turn) => {
      if (turn === 1) {
        stale.abort()
        if (!cancel) setTimeout(() => ws.send(JSON.stringify(reply('old', [{ ...call, call_id: 'obsolete' }]))), 25)
      } else ws.send(JSON.stringify(turn === 2 ? corrected : verified))
    }, true, turn => sse([turn === 1 ? corrected : verified]))
    const exchanges: string[] = []
    let bytes = 0
    const onRequest: NonNullable<ClientOptions['onRequest']> = (transport, input, previous, size) => {
      exchanges.push([transport, previous ? 'incremental' : 'full', (input as unknown[]).length].join('/'))
      bytes += size
    }
    const start = performance.now()
    const pending = f.request([prompt], { onRequest, ...(cancel ? { signal: stale.signal } : { superseded: stale.signal }) })
    const responses = []
    if (cancel) await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    else responses.push(...await pending)
    const current = await f.request([prompt, revised], { onRequest })
    expect(current[0]).toEqual(corrected)
    const final = await f.request([prompt, revised, call, result], { onRequest })
    expect(final[0]).toEqual(verified)
    responses.push(...current, ...final)
    const knownTokens = responses.reduce((sum, e) => {
      const { usage } = e.response as typeof corrected.response
      return sum + usage.input_tokens + usage.output_tokens
    }, 0)
    return {
      policy: cancel ? 'cancel' : 'discard', exchanges: exchanges.join(', '), bytes, knownTokens,
      unknownRequests: exchanges.length - responses.length, elapsedMs: Math.round(performance.now() - start)
    }
  }
  const discard = await trial(false)
  const cancel = await trial(true)
  expect(discard).toMatchObject({
    exchanges: 'websocket/full/1, websocket/full/2, websocket/incremental/1', knownTokens: 360, unknownRequests: 0
  })
  expect(cancel).toMatchObject({
    exchanges: 'websocket/full/1, http/full/2, http/full/4', knownTokens: 240, unknownRequests: 1
  })
  if (process.env.TOMO_TRANSPORT_BENCH === '1') console.table([discard, cancel])
})

test('a revision while authenticating sends nothing and leaves the next request eligible for WebSocket', async () => {
  const revoked = new AbortController()
  const f = fixture(ws => ws.send(completion('new')))
  await expect(f.request([prompt], {
    superseded: revoked.signal,
    credentials: { kind: 'chatgpt', token: async () => { revoked.abort(); return 'fixture' } }
  })).rejects.toBeInstanceOf(Superseded)
  expect(f.upgrades).toHaveLength(0)
  await f.request([prompt, prompt])
  expect(f.sockets.map(req => req.input)).toEqual([[prompt, prompt]])
  expect(f.http).toHaveLength(0)
})
