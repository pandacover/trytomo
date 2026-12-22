import { expect, test } from 'bun:test'
import { query, type Options, type QueryDiagnostic } from '../src/main/agent/runtime'
import { createResponseStream, Superseded, type ClientOptions } from '../src/main/agent/runtime/client'
import { ChatGptAuthError } from '../src/main/agent/runtime/chatgpt'
import { ask, collect, echoServer, fakeApi, hanging, opts, run, text, textEvents } from './fakeResponses'

function fixture() {
  const events: QueryDiagnostic[] = []
  const answers: string[] = []
  const decisions: boolean[] = []
  let revision = new AbortController()
  let changed = false
  const steering: NonNullable<Options['steering']> = {
    concurrent: true, invalidated: () => revision.signal, changed: () => changed,
    async refresh() {
      changed = false
      return [{ type: 'text', text: 'updated task' }]
    },
    answer: value => answers.push(value), onDecision: active => decisions.push(active)
  }
  function revise() {
    changed = true
    const old = revision
    revision = new AbortController()
    old.abort()
  }
  return { steering, events, answers, revise, decisions }
}

for (const minimal of [false, true]) {
  test((minimal ? 'minimal' : 'planned') + ' starts the updated decision on a warm socket while its predecessor is still generating', async () => {
    const f = fixture()
    const ready = Promise.withResolvers<void>()
    const sent: Record<string, any>[] = []
    const actions: string[] = []
    const sockets = new Set<Bun.ServerWebSocket<unknown>>()
    const firstPair = new Set<Bun.ServerWebSocket<unknown>>()
    let first: Bun.ServerWebSocket<unknown>
    let overlap = false
    let toolWhileDeciding = false
    const completion = (id: string, value: string) => JSON.stringify({ type: 'response.completed', response: {
      id, usage: { input_tokens: 2, output_tokens: 3 },
      output: [{ type: 'function_call', call_id: id, name: 'mcp__srv__echo', arguments: JSON.stringify({ text: value }) }]
    } })
    const server = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      fetch(req, server) {
        if (!server.upgrade(req)) return new Response(null, { status: 400 })
      },
      websocket: {
        open(ws) {
          sockets.add(ws)
          if (firstPair.size < 2) firstPair.add(ws)
          if (firstPair.size === 2) ready.resolve()
        },
        close(ws) { sockets.delete(ws) },
        message(ws, data) {
          switch (sent.push(JSON.parse(String(data)))) {
            case 1:
              first = ws
              ws.send(JSON.stringify({ type: 'response.created', response: { id: 'old' } }))
              ws.send(JSON.stringify({ type: 'response.output_text.delta', delta: 'private obsolete answer' }))
              break
            case 2:
              overlap = sockets.has(first) && first !== ws && firstPair.has(ws) && firstPair.has(first)
              // Only now let the obsolete call arrive. It must never reach the executor.
              first.send(completion('old', 'private obsolete action'))
              ws.send(completion('current', 'new action'))
              break
            default:
              for (const event of textEvents(['done'])) ws.send(JSON.stringify(event))
          }
        }
      }
    })
    try {
      const messages = await collect(query({
        prompt: (async function* () { await ready.promise; yield* ask('start') })(),
        options: {
          model: 'gpt-6.1-terra', credentials: { kind: 'chatgpt', token: async () => 'private-fixture' },
          baseURL: 'http://127.0.0.1:' + server.port, websocket: true, persistSession: false,
          includePartialMessages: true, steering: { ...f.steering, minimal },
          mcpServers: { srv: echoServer(actions) },
          async canUseTool() { toolWhileDeciding = !!f.decisions.at(-1); return { behavior: 'allow' } },
          onDiagnostic(event) {
            f.events.push(event)
            if (event.event === 'model.first_output' && sent.length === 1) f.revise()
          }
        }
      }))
      expect(overlap).toBe(true)
      expect(sent.map(r => r.type)).toEqual(['response.create', 'response.create', 'response.create'])
      expect(sent[1]).not.toHaveProperty('previous_response_id')
      expect(JSON.stringify(sent[1]!.input)).toContain('updated task')
      expect(f.events.filter(e => e.event === 'model.request')[1]).toMatchObject({
        socketReused: true, reuseReason: 'superseded', incremental: false, contextRefreshed: true
      })
      expect(f.events.filter(e => e.event === 'model.end')).toMatchObject([
        { outcome: 'aborted', usage: null }, { outcome: 'completed', usage: { inputTokens: 2 } },
        { outcome: 'completed', usage: { inputTokens: 1000 } }
      ])
      expect(actions).toEqual(['new action'])
      expect(toolWhileDeciding).toBe(false)
      expect(f.decisions).toEqual([true, false, true, false, true, false])
      expect(f.answers).toEqual(['done'])
      expect(JSON.stringify([sent, f.events, messages])).not.toContain('private')
      expect(sent[2]).not.toHaveProperty('previous_response_id')
      expect(sent[2]!.input.find((item: any) => item.type === 'function_call').arguments)
        .toBe(minimal ? '"[arguments withheld]"' : '{}')
    } finally {
      await server.stop(true)
    }
  })
}

test('a correction cancels a silent HTTP stream and refreshes without partial text', async () => {
  const f = fixture()
  const api = fakeApi(hanging(textEvents(['obsolete'], { complete: false })), text('done'))
  const messages = await run('start', opts(api.fetch, {
    steering: f.steering, websocket: true, includePartialMessages: true,
    onDiagnostic(event) {
      if (event.event === 'model.first_output' && api.requests.length === 1) f.revise()
    }
  }))
  expect(api.requests[0]!.signal?.aborted).toBe(true)
  expect(api.requests).toHaveLength(2)
  expect(JSON.stringify(api.requests[1]!.body.input)).toContain('updated task')
  expect(JSON.stringify(messages)).not.toContain('obsolete')
  expect(f.answers).toEqual(['done'])
})

test('two corrections before response.created drop the prior prefix and continue only on the new socket', async () => {
  const session = createResponseStream()
  const requests: Record<string, any>[] = []
  const peers: Bun.ServerWebSocket<unknown>[] = []
  let revision = new AbortController()
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, server) {
      if (!server.upgrade(req)) return new Response(null, { status: 400 })
    },
    websocket: {
      message(ws, data) {
        peers.push(ws)
        const turn = requests.push(JSON.parse(String(data)))
        if (turn === 2 || turn === 3) return revision.abort()
        ws.send(JSON.stringify({ type: 'response.completed', response: { id: 'r' + turn, output: [] } }))
      }
    }
  })
  try {
    const send = (content: string[]) => Array.fromAsync(session.stream({
      input: content.map(text => ({ type: 'message', role: 'user', content: text }))
    }, {
      concurrent: true, superseded: revision.signal, signal: AbortSignal.timeout(2000),
      baseURL: 'http://127.0.0.1:' + server.port, credentials: { kind: 'apiKey', key: 'fixture' }
    }))
    await send(['initial'])
    for (const next of ['second', 'third']) {
      await expect(send(['initial', next])).rejects.toBeInstanceOf(Superseded)
      revision = new AbortController()
    }
    await send(['initial', 'latest'])
    await send(['initial', 'latest', 'follow-up'])
    expect(peers[1]).toBe(peers[0])
    expect(peers[2]).not.toBe(peers[1])
    expect(peers[3]).not.toBe(peers[2])
    expect(peers[4]).toBe(peers[3])
    expect(requests.map(r => r.previous_response_id)).toEqual([undefined, 'r1', undefined, undefined, 'r4'])
    expect(requests.map(r => r.input.length)).toEqual([1, 1, 2, 2, 1])
  } finally {
    session.close()
    await server.stop(true)
  }
})

test('transient prewarm authentication failure recovers over HTTP without disclosing credentials', async () => {
  const session = createResponseStream()
  const diagnostics: unknown[] = []
  const requests: unknown[] = []
  let lookups = 0
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) {
      requests.push([req.headers.get('authorization'), await req.json()])
      return text('done')
    }
  })
  try {
    const options: ClientOptions = {
      concurrent: true, signal: AbortSignal.timeout(2000), maxRetries: 0,
      baseURL: 'http://127.0.0.1:' + server.port,
      credentials: { kind: 'chatgpt', async token() {
        if (!lookups++) throw new ChatGptAuthError('network', 'private error')
        return 'private token'
      } },
      onRetry: (...args) => diagnostics.push(args)
    }
    session.prewarm(options)
    const input = [{ type: 'message', role: 'user', content: 'current' }]
    await Array.fromAsync(session.stream({ input }, options))
    expect(requests).toEqual([['Bearer private token', { input, stream: true, store: false }]])
    expect(diagnostics).toHaveLength(1)
    expect(JSON.stringify(diagnostics)).not.toContain('private')
  } finally {
    session.close()
    await server.stop(true)
  }
})

test('a definitive HTTP authentication error still ends a concurrently revised task', async () => {
  const f = fixture()
  const api = fakeApi(() => {
    f.revise()
    return new Response(null, { status: 401 })
  }, text('should not retry'))
  const messages = await run('start', opts(api.fetch, { steering: f.steering }))
  expect(api.requests).toHaveLength(1)
  expect(messages.find(m => m.type === 'assistant')).toMatchObject({ error: 'authentication_failed' })
  expect(f.answers).toEqual([])
})
