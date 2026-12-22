import { afterEach, expect, test } from 'bun:test'
import { within } from '../src/main/bounded'
import { createResponseStream, Superseded, type ClientOptions } from '../src/main/agent/runtime/client'
import type { RequestReuse } from '../src/main/agent/runtime/types'
import { createSdkMcpServer, tool } from '../src/main/agent/runtime'
import { computerTools } from '../src/main/computer/tools'
import { IMAGE_OMITTED, KEEP_IMAGES } from '../src/main/agent/runtime/sessions'
import { run, text, toolResults } from './fakeResponses'

const cleanup: (() => void)[] = []
afterEach(() => { for (const f of cleanup.splice(0)) f() })

function fixture(reply: (ws: Bun.ServerWebSocket<unknown>, turn: number) => void, allowUpgrade = true) {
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
      return text('done')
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

test('strict desktop clicks reuse their wire nulls until image eviction or masking changes history', async () => {
  const click = { kind: 'click', x: 5, y: 6, button: null, count: null, expect: null }
  const args = (action: object) => JSON.stringify({ actions: [action] })
  const count = 2 * KEEP_IMAGES
  const proposals = [
    ...Array<string>(count).fill(args(click)),
    args({ kind: 'type_text', text: 'private-text', expect: { mode: 'same', window: 'private-window' } }),
    args({ ...click, extra: 'private-extra' }),
    args(click).replace('"x":5', '"x":"private-duplicate","x":5'),
    args(click).replace('"x":5', '"x":5.0000000000000001')
  ]
  const f = fixture((ws, turn) => {
    const next = proposals[turn - 1]
    ws.send(completion('r' + turn, next
      ? [{ ...call, call_id: 'c' + turn, name: 'mcp__computer__computer', arguments: next }]
      : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }]))
  })
  const actions: object[] = []
  const computer = computerTools({
    platform: 'macos', async close() {},
    async perform(action) {
      if (action.kind === 'look_at_screen')
        return { width: 100, height: 100, mimeType: 'image/png', data: Buffer.alloc(12288, actions.length).toString('base64') }
      actions.push(action)
    }
  }, { input: true, screenshots: true }, () => {}, undefined, {
    initialFrame: { width: 100, height: 100 }, checkAccess() {}, record() {}
  })({ signal: f.options.signal, sessionId: 's', messageId: 'm', async step() {}, async attach() {} })
  const reasons: string[] = []
  const messages = await run('click', {
    credentials: f.options.credentials, baseURL: f.options.baseURL, websocket: true, persistSession: false,
    mcpServers: { computer: computer.server }, systemPrompt: { type: 'custom', prompt: computer.instructions },
    async canUseTool(name, input, { signal, toolUseID }) { return (await computer.canUseTool!(name, input, signal, toolUseID))! },
    onDiagnostic(event) { if (event.event === 'model.request') reasons.push(event.reuseReason) }
  })
  expect(messages.at(-1)).toMatchObject({ subtype: 'success', result: 'done' })
  expect(actions.slice(0, count)).toEqual(Array(count).fill({ kind: 'click', x: 5, y: 6, button: 'left', count: 1 }))
  expect(reasons).toEqual(['initial', ...Array(count - 1).fill('matched'), 'observation-changed',
    ...Array(proposals.length - count).fill('arguments-changed')])
  for (let i = 1; i < count; i++) {
    expect(f.sockets[i]!.previous_response_id).toBe('r' + i)
    expect(f.sockets[i]!.input).toMatchObject([{ type: 'function_call_output', call_id: 'c' + i }])
  }
  expect(f.sockets.slice(count).every(body => !body.previous_response_id)).toBe(true)
  expect(JSON.stringify(f.sockets[count]!.input)).toContain(IMAGE_OMITTED)
  expect(JSON.stringify(f.sockets)).not.toContain('private-')
  expect(f.http).toHaveLength(0)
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
  await f.request([prompt, prompt])
  expect(f.http.map(req => req.input)).toEqual([[prompt, prompt]])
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

test('a superseded response cannot supply context to the revised request', async () => {
  const stale = new AbortController()
  const revised = { ...prompt, content: 'revised' }
  const f = fixture((ws, turn) => {
    if (turn === 1) stale.abort()
    ws.send(completion('r' + turn, turn === 1 ? [{ ...call, call_id: 'obsolete' }] : [call]))
  })
  await f.request([prompt], { superseded: stale.signal })
  await f.request([prompt, revised])
  await f.request([prompt, revised, call, result])
  expect(f.sockets[1]).not.toHaveProperty('previous_response_id')
  expect(f.sockets[1]!.input).toEqual([prompt, revised])
  expect(f.sockets[2]).toMatchObject({ previous_response_id: 'r2', input: [result] })
  expect(f.http).toHaveLength(0)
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

const created = (id: string, previous_response_id?: string) =>
  JSON.stringify({ type: 'response.created', response: { id, previous_response_id } })
const ack = (previous_response_id: string, id: string) =>
  JSON.stringify({ type: 'response.steer.accepted', steer: { previous_response_id, id } })

function steeringFixture(reply: Parameters<typeof fixture>[0]) {
  const f = fixture(reply)
  let revision = new AbortController()
  const phases: string[] = []
  const discarded: unknown[] = []
  const continuations: unknown[] = []
  let cursor = 0
  const revise = () => {
    const old = revision
    revision = new AbortController()
    old.abort()
  }
  const run = (extra?: Partial<ClientOptions>, model = 'gpt-6.1-terra') => Array.fromAsync(f.stream({
    model, input: [prompt], instructions: 'test', tools: [{ type: 'function', name: 'act' }], reasoning: { effort: 'medium' }
  }, {
    ...f.options, superseded: revision.signal,
    async steer() {
      return {
        input: [{ ...prompt, content: 'delta ' + (cursor + 1) }],
        superseded: revision.signal, beforeSend() {}, sent() { cursor++ }
      }
    },
    onSteer(phase) { phases.push(phase) },
    onSuperseded(e) { discarded.push(e.response) },
    onContinuation(...args) { continuations.push(args) },
    ...extra
  }))
  return { ...f, run, revise, phases, discarded, continuations }
}

test('two updates to one parent return each skipped result once and steer the successor by its own ID', async () => {
  const f = steeringFixture((ws, turn) => {
    if (turn === 1) {
      f.revise()
      ws.send(created('a'))
    } else if (turn === 2) {
      ws.send(ack('a', 's1'))
      f.revise()
    } else if (turn === 3) {
      ws.send(ack('a', 's2'))
      ws.send(completion('a', [call, { ...call, call_id: 'b' }]))
      for (const id of ['s1', 's2']) ws.send(JSON.stringify({
        type: 'response.steer.pending', reason: 'waiting_for_required_input', steer: { previous_response_id: 'a', id },
        required_input: ['a', 'b'].map(call_id => ({ type: 'function_call_output', call_id, name: call.name }))
      }))
    } else if (turn === 4) {
      f.revise()
      ws.send(JSON.stringify({ type: 'codex.response.metadata' }))
      ws.send(created('b', 'a'))
    } else if (turn === 5) {
      ws.send(ack('b', 's3'))
      ws.send(JSON.stringify({
        type: 'response.incomplete', response: { id: 'b', incomplete_details: { reason: 'steered' }, usage: { input_tokens: 7 } }
      }))
      ws.send(created('c', 'b'))
      ws.send(completion('c', [call]))
    } else ws.send(completion('d'))
  })
  const events = await f.run()
  expect(events.map(e => e.type)).toEqual(['response.created', 'response.created', 'response.created', 'response.completed'])
  expect(events.at(-1)?.response).toEqual({ id: 'c', output: [call] })
  expect(f.discarded).toMatchObject([{ id: 'a' }, { id: 'b', usage: { input_tokens: 7 } }])
  expect(f.phases.slice(0, 4).sort()).toEqual(['accepted', 'accepted', 'sent', 'sent'])
  expect(f.phases.slice(4)).toEqual(['pending', 'sent', 'accepted'])
  expect(f.sockets.filter(s => s.type === 'response.steer')).toEqual(['a', 'a', 'b'].map((previous_response_id, i) => ({
    type: 'response.steer', previous_response_id, input: [{ ...prompt, content: 'delta ' + (i + 1) }]
  })))
  expect(f.sockets[3]).toEqual({
    ...f.sockets[0], previous_response_id: 'a',
    input: ['a', 'b'].map(call_id => ({ type: 'function_call_output', call_id, output: expect.stringContaining('Skipped') }))
  })
  const size = (i: number) => Buffer.byteLength(JSON.stringify(f.sockets[i]))
  expect(f.continuations).toEqual([[size(1) + size(2) + size(3), 4, true], [size(4), 1, false]])
  await f.request([prompt, call, result])
  expect(f.sockets[5]).not.toHaveProperty('previous_response_id')
  expect(f.requests[1]?.reuseReason).toBe('superseded')
  expect(f.upgrades).toHaveLength(1)
})

test('skip known calls without waiting for pending, or fill pending stubs if terminal output was omitted', async () => {
  for (const known of [true, false]) {
    const f = steeringFixture((ws, n) => {
      if (n === 1) {
        f.revise()
        ws.send(created('a'))
      } else if (n === 2) {
        ws.send(ack('a', 's'))
        ws.send(JSON.stringify({ type: 'response.completed', response: { id: 'a', output: known ? [call] : undefined } }))
        if (!known) ws.send(JSON.stringify({
          type: 'response.steer.pending', steer: { previous_response_id: 'a', id: 's' }, reason: 'waiting_for_required_input',
          required_input: [{ type: 'function_call_output', call_id: 'a' }]
        }))
      } else {
        ws.send(created('b', 'a'))
        ws.send(completion('b'))
      }
    })
    await f.run()
    expect(f.phases.includes('pending')).toBe(!known)
    expect(f.sockets[2]?.input).toEqual([{ type: 'function_call_output', call_id: 'a', output: expect.stringContaining('Skipped') }])
  }
})

test('a failed or ambiguous steer closes the socket without executing or replaying stale context', async () => {
  for (const failure of ['rejected', 'wrong-parent', 'wrong-successor', 'late-failure', 'wrong-call', 'disconnect', 'incomplete']) {
    const f = steeringFixture((ws, n) => {
      if (n === 1) {
        ws.send(created('a'))
        f.revise()
        return
      }
      if (n > 2) return
      const steer = { previous_response_id: 'a', id: 's' }
      if (failure === 'rejected') return void ws.send(JSON.stringify({
        type: 'response.steer.failed', steer: { previous_response_id: 'a', input: 'private' }, error: { code: 'steering_not_supported' }
      }))
      ws.send(ack(failure === 'wrong-parent' ? 'wrong' : 'a', 's'))
      if (failure === 'incomplete') return void ws.send(JSON.stringify({
        type: 'response.incomplete', response: { id: 'a', incomplete_details: { reason: 'max_output_tokens' } }
      }))
      ws.send(completion('a', failure === 'wrong-call' ? [call] : []))
      if (failure === 'disconnect') return ws.close()
      if (failure === 'late-failure') ws.send(JSON.stringify({ type: 'response.steer.failed', steer, error: { code: 'response_not_found' } }))
      if (failure === 'wrong-call') ws.send(JSON.stringify({
        type: 'response.steer.pending', steer, reason: 'waiting_for_required_input',
        required_input: [{ type: 'function_call_output', call_id: 'different' }]
      }))
      ws.send(created('b', failure === 'wrong-successor' ? 'wrong' : 'a'))
      ws.send(completion('b', [call]))
    })
    await expect(f.run()).rejects.toBeInstanceOf(Superseded)
    expect(f.phases.at(-1)).toBe('failed')
    expect(f.sockets.filter(s => s.type === 'response.steer')).toHaveLength(1)
    expect(JSON.stringify(f.sockets)).not.toContain('different')
    expect(f.http).toHaveLength(0)
    const revised = { ...prompt, content: 'current' }
    await f.request([revised])
    expect(f.http.map(body => body.input)).toEqual([[revised]])
    expect(f.discarded).toHaveLength(['rejected', 'wrong-parent'].includes(failure) ? 0 : 1)
  }
})

test('an unsupported model never asks for a steering capture', async () => {
  const f = steeringFixture(ws => {
    f.revise()
    ws.send(created('a'))
    ws.send(completion('a'))
  })
  let captures = 0
  await f.run({ async steer() { captures++; return undefined } }, 'gpt-5.6')
  expect(captures).toBe(0)
  expect(f.sockets).toHaveLength(1)
})

test('a failed scope check interrupts silent reasoning before any steer is sent', async () => {
  const f = steeringFixture(ws => {
    f.revise()
    ws.send(created('a'))
  })
  await expect(f.run({ async steer() {
    return { input: [prompt], superseded: new AbortController().signal, beforeSend() { throw new Error('lost scope') }, sent() {} }
  } })).rejects.toBeInstanceOf(Superseded)
  expect(f.sockets).toHaveLength(1)
  expect(f.http).toHaveLength(0)
})

test('a parent terminal during capture suppresses the late steer and drains capture before refresh', async () => {
  const release = Promise.withResolvers<void>()
  const stale = new AbortController()
  let server!: Bun.ServerWebSocket<unknown>
  const f = fixture((ws, n) => {
    if (n !== 1) return void ws.send(completion('new'))
    server = ws
    stale.abort()
    ws.send(created('old'))
  })
  let drained = false
  const stream = f.stream({ model: 'gpt-6-astra', input: [prompt] }, {
    ...f.options, superseded: stale.signal,
    async steer() {
      server.send(completion('old', [call]))
      await release.promise
      drained = true
      return { input: [prompt], superseded: new AbortController().signal, beforeSend() {}, sent() {} }
    }
  })
  expect((await stream.next()).value).toMatchObject({ type: 'response.created' })
  expect((await stream.next()).value).toMatchObject({ type: 'response.completed' })
  const finished = stream.next().then(() => drained)
  release.resolve()
  expect(await finished).toBeTrue()
  await f.request([prompt, prompt])
  expect(f.sockets.map(body => body.type)).toEqual(['response.create', 'response.create'])
  expect(f.sockets[1]).not.toHaveProperty('previous_response_id')
})

for (const blocked of [1, 2]) {
  test(`stop during capture ${blocked} at the parent terminal retires the socket before capture returns`, async () => {
    const stop = new AbortController()
    const first = new AbortController()
    const second = new AbortController()
    const release = Promise.withResolvers<void>()
    const terminal = Promise.withResolvers<void>()
    let captures = 0
    const f = fixture((ws, n) => {
      if (n === 1) {
        first.abort()
        ws.send(created('a'))
      } else {
        second.abort()
        ws.send(ack('a', 's'))
      }
      if (n === blocked) ws.send(completion('a'))
    })
    const stream = f.stream({ model: 'gpt-6.1-terra', input: [prompt] }, {
      ...f.options, signal: stop.signal, superseded: first.signal,
      async steer() {
        if (++captures === blocked) await release.promise
        return { input: [prompt], superseded: second.signal, beforeSend() {}, sent() {} }
      },
      onSuperseded() { terminal.resolve() }
    })
    const result = Array.fromAsync(stream, event => {
      if (event.type === 'response.completed') terminal.resolve()
    })
    await terminal.promise
    // Let the terminal handler start draining the capture before cancelling.
    await Bun.sleep(1)
    expect(captures).toBe(blocked)
    stop.abort()
    try {
      await within(Promise.all([
        expect(result).rejects.toMatchObject({ name: 'AbortError' }), f.closed
      ]), 1000, 'Stopping the socket during capture')
      expect(f.sockets.map(req => req.type)).toEqual(['response.create', 'response.steer'].slice(0, blocked))
      expect(f.http).toHaveLength(0)
    } finally {
      release.resolve()
    }
  })
}
