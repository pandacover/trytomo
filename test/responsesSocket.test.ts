import { afterEach, describe, expect, test } from 'bun:test'
import { z } from 'zod'
import { createSdkMcpServer, tool, type Options } from '../src/main/agent/runtime'
import { DEFAULT_BASE_URL } from '../src/main/agent/runtime/client'
import { ComputerTrace } from '../src/main/computer/trace'
import { call, fakeApi, httpError, opts, run, text, textEvents, toolResults } from './fakeResponses'

type Body = Record<string, any>
const action = (id: string, name = 'click', args = {}) =>
  ({ type: 'function_call', call_id: id, name: 'mcp__computer__' + name, arguments: JSON.stringify(args) })
const complete = (id: string, ...output: Body[]) => ({ type: 'response.completed', response: { id, output } })
const cleanup: (() => void)[] = []
afterEach(() => { for (const stop of cleanup.splice(0)) stop() })

// Actual upgrade and message boundaries, fake service and computer. Never send
// test credentials or computer input outside the loopback fixture.
const fixture = (responses: (Body | 'close' | (() => void))[][], ...http: Response[]) => {
  const requests: Body[] = []
  const opens: { url: string; headers: Record<string, string> }[] = []
  const sockets: WebSocket[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, server) {
      if (!server.upgrade(req)) return new Response(null, { status: 400 })
    },
    websocket: {
      message(ws, data) {
        const response = responses[requests.length]
        requests.push(JSON.parse(String(data)))
        if (!response) return ws.close()
        for (const event of response) {
          if (event === 'close') ws.close()
          else if (typeof event === 'function') event()
          else ws.send(JSON.stringify(event))
        }
      }
    }
  })
  cleanup.push(() => void server.stop(true))
  const actions: string[] = []
  const computer = createSdkMcpServer({
    name: 'computer',
    tools: [
      tool('click', 'Click', {}, async () => {
        actions.push('clicked')
        return { content: [{ type: 'text', text: 'Clicked' }] }
      }),
      tool('type_text', 'Type', { text: z.string() }, async ({ text }) => {
        actions.push(text)
        return { content: [{ type: 'text', text: 'Typed' }] }
      })
    ]
  })
  const trace = new ComputerTrace()
  const api = fakeApi(...http)
  const execute = (extra: Partial<Options> = {}) => run('test', opts(api.fetch, {
    baseURL: DEFAULT_BASE_URL, mcpServers: { computer }, computerTrace: trace,
    computerWebSocket(url, headers) {
      opens.push({ url, headers })
      const ws = new WebSocket('ws://127.0.0.1:' + server.port)
      sockets.push(ws)
      return ws
    },
    ...extra
  }))
  return { execute, trace, requests, opens, actions, sockets, http: api.requests }
}

describe('Responses WebSocket experiment', () => {
  test('ChatGPT uses one authenticated socket with only new tool outputs on each continuation', async () => {
    const f = fixture([[complete('first', action('a'))], [complete('second', action('b'))], textEvents(['Done'])])
    let models = 0
    const messages = await f.execute({
      credentials: { kind: 'chatgpt', token: async () => 'sample' }, clientApp: 'tomo/test',
      onModelRequest: () => models++
    })
    expect(messages.at(-1)).toMatchObject({ result: 'Done' })
    expect(f.opens).toEqual([{ url: 'wss://api.openai.com/v1/responses', headers: { authorization: 'Bearer sample', 'user-agent': 'tomo/test' } }])
    expect(f.requests[0]).toMatchObject({ type: 'response.create', store: false })
    expect(f.requests[0]?.input[0].role).toBe('user')
    expect(f.requests[0]?.previous_response_id).toBeUndefined()
    for (const request of f.requests) {
      expect(request.truncation).toBeUndefined()
      expect(request.stream).toBeUndefined()
    }
    expect(f.requests.slice(1).map(r => r.previous_response_id)).toEqual(['first', 'second'])
    expect(f.requests.slice(1).map(r => r.input)).toEqual(['a', 'b'].map(call_id => [{ type: 'function_call_output', call_id, output: 'Clicked' }]))
    const steps = f.trace.finish().responses
    expect(steps.map(r => r.transport)).toEqual(['websocket', 'incremental', 'incremental'])
    expect(steps[0]!.upgradeMs).toBeGreaterThanOrEqual(0)
    expect(steps.slice(1).every(r => r.upgradeMs === undefined)).toBe(true)
    for (const step of steps) {
      expect(step.headersMs).toBeUndefined()
      expect(step.sentMs!).toBeGreaterThanOrEqual(step.upgradeMs ?? 0)
      expect(step.firstEventMs!).toBeGreaterThanOrEqual(step.sentMs!)
      expect(step.completedMs!).toBeGreaterThanOrEqual(step.firstEventMs!)
    }
    expect(f.actions).toEqual(['clicked', 'clicked'])
    expect(f.http).toHaveLength(0)
    expect(models).toBe(1)
    expect(f.sockets[0]?.readyState).toBeGreaterThanOrEqual(WebSocket.CLOSING)
  })

  test('disconnect discards an incomplete plan and keeps completed calls and text for HTTP', async () => {
    const f = fixture([
      [complete('first', action('a'))],
      [...textEvents(['Work '], { complete: false }), { type: 'response.output_item.done', item: action('b') }, 'close']
    ], text('Work finished'))
    const messages = await f.execute()
    expect(messages.at(-1)).toMatchObject({ result: 'Work finished' })
    expect(f.actions).toEqual(['clicked'])
    expect(toolResults(messages)).toHaveLength(1)
    expect(f.http).toHaveLength(1)
    const body = f.http[0]!.body
    expect(body.previous_response_id).toBeUndefined()
    expect(body.type).toBeUndefined()
    expect(body.input.map((i: Body) => i.type)).toEqual(['message', 'function_call', 'function_call_output', 'message', 'message'])
    expect(body.input[2]).toMatchObject({ call_id: 'a', output: 'Clicked' })
    expect(body.input[3].content[0].text).toBe('Work ')
    expect(f.trace.finish().responses.map(r => r.transport)).toEqual(['websocket', 'fallback'])
  })

  test('a lost cache falls back once and a reused call ID cannot repeat a completed action', async () => {
    const f = fixture([
      [complete('first', action('a'))],
      [{ type: 'error', status: 400, error: { code: 'previous_response_not_found' } }]
    ], call('mcp__computer__click', {}, 'a'))
    const messages = await f.execute()
    expect(messages.at(-1)).toMatchObject({ is_error: true, result: expect.stringContaining('reused tool call ID') })
    expect(f.http[0]!.body.input).toHaveLength(3)
    expect(f.actions).toEqual(['clicked'])
  })

  test('a redacted journal starts a fresh chain without restoring hidden text', async () => {
    const f = fixture([[complete('first', action('a', 'type_text', { text: 'sensitive' }))], textEvents(['Done'])])
    await f.execute()
    expect(f.actions).toEqual(['sensitive'])
    expect(f.requests[1]?.previous_response_id).toBeUndefined()
    expect(JSON.stringify(f.requests[1]?.input)).toContain('[text hidden]')
    expect(JSON.stringify(f.requests[1]?.input)).not.toContain('sensitive')
  })

  test('a malformed terminal event cannot authorize a partially streamed call', async () => {
    for (const terminal of [{ type: 'response.completed' }, complete('empty')]) {
      const f = fixture([[{ type: 'response.output_item.done', item: action('a') }, terminal]], text('Done'))
      await f.execute()
      expect(f.http).toHaveLength(1)
      expect(f.actions).toEqual([])
    }
  })

  test('a final provider rejection is not retried or counted as an HTTP fallback', async () => {
    const f = fixture([[{ type: 'error', status: 429, error: { code: 'insufficient_quota' } }]])
    const messages = await f.execute()
    expect(messages.at(-1)).toMatchObject({ is_error: true })
    expect(f.http).toHaveLength(0)
    expect(f.trace.finish().responses[0]?.transport).toBe('websocket')
  })

  test('a close between calls leaves no live listener and retries only the next request', async () => {
    const f = fixture([[complete('first', action('a'))]], text('Done'))
    await f.execute({ onToolStart: () => f.sockets[0]!.close() })
    expect(f.requests).toHaveLength(1)
    expect(f.actions).toEqual(['clicked'])
    expect(f.http[0]?.body.input[2]).toMatchObject({ call_id: 'a', output: 'Clicked' })
    expect(f.sockets[0]).toMatchObject({ onopen: null, onmessage: null, onerror: null, onclose: null })
  })

  test('rotating credentials retires the authenticated socket before sending tool output', async () => {
    const f = fixture([[complete('first', action('a'))]], text('Done'))
    let token = 'old'
    await f.execute({
      credentials: { kind: 'chatgpt', token: async () => token },
      onToolStart: () => { token = 'fresh' }
    })
    expect(f.requests).toHaveLength(1)
    expect(f.http[0]?.headers.get('authorization')).toBe('Bearer fresh')
    expect(f.actions).toEqual(['clicked'])
  })

  test('an unsupported upgrade preserves ChatGPT refresh and stays on HTTP', async () => {
    const f = fixture([], httpError(401, { code: null, message: 'Unauthorized', type: 'error' }), call('mcp__computer__click', {}), text('Done'))
    let token = 'old'
    let attempts = 0
    const messages = await f.execute({
      computerWebSocket: () => { attempts++; throw new Error('Upgrade refused') },
      credentials: { kind: 'chatgpt', token: async () => token, refresh: async () => (token = 'fresh') }
    })
    expect(messages.at(-1)).toMatchObject({ result: 'Done' })
    expect(f.http.map(r => r.headers.get('authorization'))).toEqual(['Bearer old', 'Bearer fresh', 'Bearer fresh'])
    expect(attempts).toBe(1)
    expect(f.trace.finish().responses.map(r => r.transport)).toEqual(['fallback', 'http'])
  })

  test('cancellation during an unfinished plan does not start HTTP or input', async () => {
    const abort = new AbortController()
    const f = fixture([[{ type: 'response.output_item.done', item: action('a') }, () => abort.abort()]])
    await expect(f.execute({ abortController: abort })).rejects.toMatchObject({ name: 'AbortError' })
    expect(f.http).toHaveLength(0)
    expect(f.actions).toEqual([])
    expect(f.sockets[0]?.readyState).toBeGreaterThanOrEqual(WebSocket.CLOSING)
    expect(f.sockets[0]).toMatchObject({ onopen: null, onmessage: null, onerror: null, onclose: null })
  })

  test('custom endpoints, no built-in computer tools and no opt-in stay on HTTP', async () => {
    for (const extra of [{ baseURL: 'https://custom.test' }, { mcpServers: {} }, { computerWebSocket: undefined }]) {
      const f = fixture([], text('Done'))
      await f.execute(extra)
      expect(f.http).toHaveLength(1)
      expect(f.opens).toHaveLength(0)
      expect(f.trace.finish().responses[0]?.transport).toBe('http')
    }
  })
})
