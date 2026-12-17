import { afterEach, expect, test } from 'bun:test'
import { createResponseStream, type ClientOptions } from '../src/main/agent/runtime/client'
import { createSdkMcpServer, tool } from '../src/main/agent/runtime'
import { run, text, toolResults } from './fakeResponses'

const cleanup: (() => void)[] = []
afterEach(() => { for (const f of cleanup.splice(0)) f() })

function fixture(reply: (ws: Bun.ServerWebSocket<unknown>, turn: number) => void, allowUpgrade = true) {
  const sockets: Record<string, any>[] = []
  const http: Record<string, any>[] = []
  const upgrades: Headers[] = []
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
    signal: new AbortController().signal, maxRetries: 0
  }
  const session = createResponseStream()
  cleanup.push(() => { session.close(); void server.stop(true) })
  const request = (input: unknown[], extra?: Partial<ClientOptions>) => Array.fromAsync(session.stream({
    model: 'test', input, instructions: 'test', tools: [], reasoning: { effort: 'medium' }
  }, { ...options, ...extra }))
  return { ...session, options, request, sockets, upgrades, http, closed: closed.promise }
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
})

test('a masked argument in the journal supersedes the unmasked response', async () => {
  const f = fixture((ws, turn) => ws.send(completion('r' + turn, [{ ...call, arguments: '{"text":"private"}' }])))
  const [event] = await f.request([prompt])
  const output = (event!.response as { output: (typeof call)[] }).output
  output[0]!.arguments = '{"text":"[text hidden]"}'
  await f.request([prompt, ...output, result])
  expect(f.sockets[1]).not.toHaveProperty('previous_response_id')
  expect(f.sockets[1]!.input).toEqual([prompt, ...output, result])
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
    mcpServers: { test: server }, onDiagnostic: e => { if (e.event === 'model.request') events.push([e.transport, e.incremental]) }
  })
  expect(actions).toBe(1)
  expect(toolResults(messages)).toHaveLength(1)
  expect(events).toEqual([['websocket', false], ['websocket', true], ['http', false]])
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
  await expect(f.request([prompt])).rejects.toMatchObject({ retryable: true })
  expect(f.http).toHaveLength(0)
  await f.request([prompt])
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
