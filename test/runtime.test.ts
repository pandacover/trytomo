import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import {
  createSdkMcpServer,
  query,
  sessionFile,
  tool,
  type CanUseTool,
  type HookCallback,
  type Options,
  type SDKMessage
} from '../src/main/agent/runtime'
import { useTempDirs } from './kit'
import { allow, ask, assistants, call, calls, echoServer, fakeApi, hanging, httpError, opts, run, sse, text, textEvents, toolResults, type Req, type Responder } from './fakeResponses'

const resultOf = (msgs: SDKMessage[]) => {
  const r = msgs.filter(m => m.type === 'result')
  expect(r).toHaveLength(1)
  return r[0]!
}
const outputText = (o: unknown) => (typeof o === 'string' ? o : JSON.stringify(o))
const outputsIn = (req: Req) => (req.body.input as Array<Record<string, unknown>>).filter((i) => i.type === 'function_call_output')
const toolNames = (req: Req) => ((req.body.tools ?? []) as Array<{ name: string }>).map((t) => t.name)

const { tempDir } = useTempDirs('tomo-runtime-')

async function runEcho(value: string, id: string, options: Pick<Options, 'canUseTool' | 'hooks' | 'maxTurns'>, ...responses: Response[]) {
  const ran: string[] = []
  const api = fakeApi(call('mcp__srv__echo', { text: value }, id), ...responses)
  const msgs = await run(`echo ${value}`, opts(api.fetch, { mcpServers: { srv: echoServer(ran) }, canUseTool: allow, ...options }))
  return { ran, api, msgs }
}

describe('streaming', () => {
  test('text streams as deltas, then an assistant message and a priced success result; the request is well formed', async () => {
    const api = fakeApi(text('Hel', 'lo'))
    const msgs = await run('hi', opts(api.fetch, { includePartialMessages: true, systemPrompt: { type: 'custom', prompt: 'Be brief.' }, sessionId: 'sess-1' }))

    expect(msgs[0]).toMatchObject({ type: 'system', subtype: 'init', model: 'gpt-6.2-sol', session_id: 'sess-1' })
    const events = msgs.flatMap((m) => (m.type === 'stream_event' ? [m.event] : []))
    expect(events).toEqual([
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } }
    ])
    const [a] = assistants(msgs)
    expect(a!.message.content).toEqual([{ type: 'text', text: 'Hello' }])
    expect(a!.error).toBeUndefined()
    // The assistant message comes after the deltas and before the result.
    expect(msgs.findIndex((m) => m.type === 'assistant')).toBeGreaterThan(msgs.findLastIndex((m) => m.type === 'stream_event'))

    const r = resultOf(msgs)
    expect(msgs.at(-1)).toBe(r)
    expect(r).toMatchObject({ subtype: 'success', is_error: false, result: 'Hello', num_turns: 1, session_id: 'sess-1' })
    expect(r.usage).toMatchObject({ input_tokens: 800, cache_read_input_tokens: 200, output_tokens: 50, output_tokens_details: { thinking_tokens: 10 } })
    expect(r.total_cost_usd).toBeGreaterThan(0)
    expect(r.total_cost_usd).toBeCloseTo((800 * 2 + 200 * 0.1 + 50 * 10) / 1_000_000, 12)

    expect(api.requests).toHaveLength(1)
    const req = api.requests[0]!
    expect(req.url).toBe('http://fake.test/v1/responses')
    expect(req.headers.get('authorization')).toBe('Bearer sk-test')
    expect(req.body).toMatchObject({ model: 'gpt-6.2-sol', instructions: 'Be brief.', stream: true, store: false, prompt_cache_key: 'sess-1' })
    expect(req.body.input).toEqual([{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }])
  })
})

describe('tools', () => {
  test('duplicated tool events are dispatched and journaled once, distinct IDs still run', async () => {
    const ran: string[] = []
    const action = { name: 'mcp__srv__echo', args: { text: 'next' }, id: 'first' }
    const api = fakeApi(calls([action, action, { ...action, id: 'second' }], true), text('Done'))
    const messages = await run('move twice', opts(api.fetch, { mcpServers: { srv: echoServer(ran) } }))
    expect(ran).toEqual(['next', 'next'])
    expect(toolResults(messages).map((r) => r.tool_use_id)).toEqual(['first', 'second'])
    expect(outputsIn(api.requests[1]!)).toHaveLength(2)
  })

  test('a conflicting or malformed call blocks the entire batch before any permission prompt', async () => {
    const first = { type: 'function_call', call_id: 'a', name: 'mcp__srv__echo', arguments: '{"text":"first"}' }
    for (const other of [
      { ...first, arguments: '{"text":"other"}' }, { ...first, name: 'something_else' },
      { ...first, call_id: 'b', name: [first.name] }, { ...first, call_id: 'b', name: '' },
      { ...first, call_id: '' }, { ...first, call_id: 'b', arguments: '{' }, { ...first, call_id: 'b', arguments: '[]' }
    ]) {
      const ran: string[] = []
      let asks = 0
      const api = fakeApi(sse([{ type: 'response.completed', response: { output: [first, other] } }]))
      const msgs = await run('test', opts(api.fetch, {
        mcpServers: { srv: echoServer(ran) }, canUseTool: async () => { asks++; return { behavior: 'allow' } }
      }))
      expect(resultOf(msgs).is_error).toBe(true)
      expect(resultOf(msgs).result).toContain('No actions from this batch were run')
      expect(asks).toBe(0)
      expect(ran).toEqual([])
    }
  })

  test('a replay after resuming cannot execute an earlier call ID again', async () => {
    const ran: string[] = []
    const execute = () => call('mcp__srv__echo', { text: 'add once' }, 'saved')
    const api = fakeApi(execute(), text('Done'), execute())
    const options = opts(api.fetch, { sessionsDir: tempDir(), persistSession: true, mcpServers: { srv: echoServer(ran) } })
    await run('start', { ...options, sessionId: 'prior' })
    const messages = await run('continue', { ...options, resume: 'prior', mcpServers: { srv: echoServer(ran) } })
    expect(ran).toEqual(['add once'])
    expect(resultOf(messages).result).toContain('reused tool call ID')
  })

  test('an in-process MCP tool runs after canUseTool, and its output goes back as function_call_output', async () => {
    const asked: Array<{ name: string; input: Record<string, unknown>; id: string }> = []
    const { ran, api, msgs } = await runEcho('ping', 'call_a', {
      canUseTool: async (name, input, { toolUseID }) => {
        asked.push({ name, input, id: toolUseID })
        return { behavior: 'allow' }
      }
    }, text('Done.'))

    expect(asked).toEqual([{ name: 'mcp__srv__echo', input: { text: 'ping' }, id: 'call_a' }])
    expect(ran).toEqual(['ping'])
    expect(api.requests[0]!.body.tools).toContainEqual(expect.objectContaining({ name: 'mcp__srv__echo', strict: false }))

    const [first, last] = assistants(msgs)
    expect(first!.message.content).toEqual([{ type: 'tool_use', id: 'call_a', name: 'mcp__srv__echo', input: { text: 'ping' } }])
    expect(last!.message.content).toEqual([{ type: 'text', text: 'Done.' }])
    expect(toolResults(msgs)).toEqual([{ type: 'tool_result', tool_use_id: 'call_a', content: [{ type: 'text', text: 'echo: ping' }] }])

    expect(api.requests).toHaveLength(2)
    const input = api.requests[1]!.body.input as Array<Record<string, unknown>>
    expect(input.map((i) => i.type)).toEqual(['message', 'function_call', 'function_call_output'])
    expect(input[1]).toMatchObject({ type: 'function_call', call_id: 'call_a', name: 'mcp__srv__echo' })
    expect(input[2]).toEqual({ type: 'function_call_output', call_id: 'call_a', output: 'echo: ping' })

    expect(resultOf(msgs)).toMatchObject({ subtype: 'success', is_error: false, result: 'Done.', num_turns: 2 })
  })

  test('ToolSearch discovers deferred tools by camelCase name and MCP search hint', async () => {
    const api = fakeApi(call('ToolSearch', { query: 'projects invoices' }), text('Loaded.'))
    const empty = async () => ({ content: [] })
    const srv = createSdkMcpServer({ name: 'srv', tools: [
      tool('listProjects', 'Enumerate workspaces', {}, empty),
      tool('billing', 'View payments', {}, empty, { searchHint: 'invoices' }),
      tool('calendar', 'View meetings', {}, empty)
    ] })
    await run('find tools', opts(api.fetch, { tools: ['ToolSearch'], mcpServers: { srv } }))
    expect(toolNames(api.requests[1]!).sort()).toEqual(['ToolSearch', 'mcp__srv__billing', 'mcp__srv__listProjects'])
  })

  test('ToolSearch defers MCP tools until select: loads them for the next call', async () => {
    const api = fakeApi(call('ToolSearch', { query: 'select:mcp__srv__echo' }), text('Loaded.'))
    const asked: string[] = []
    const msgs = await run(
      'find echo',
      opts(api.fetch, {
        tools: ['ToolSearch'],
        mcpServers: { srv: echoServer() },
        canUseTool: async (name) => (asked.push(name), { behavior: 'allow' })
      })
    )

    const first = api.requests[0]!
    expect(toolNames(first)).toEqual(['ToolSearch'])
    const search = (first.body.tools as Array<{ name: string; description: string }>)[0]!
    expect(search).toMatchObject({ strict: false })
    expect(search.description).toContain('Deferred tools: mcp__srv__echo')

    expect(toolNames(api.requests[1]!)).toEqual(['ToolSearch', 'mcp__srv__echo'])
    const [out] = outputsIn(api.requests[1]!)
    expect(outputText(out!.output)).toContain('mcp__srv__echo: Echoes the text back')
    // ToolSearch itself needs no permission.
    expect(asked).toEqual([])
    expect(resultOf(msgs)).toMatchObject({ subtype: 'success', result: 'Loaded.' })
  })
})

describe('canUseTool', () => {
  test('calls that run side by side ask one at a time, so one approval card never replaces another', async () => {
    const parallel = calls(['a', 'b', 'c'].map((what) => ({ id: `call_p${what}`, name: 'mcp__ro__look', args: { what } })), true)
    const api = fakeApi(parallel, text('Looked.'))
    const ran: string[] = []
    const ro = createSdkMcpServer({
      name: 'ro',
      tools: [
        tool('look', 'Reads something', { what: z.string() }, async ({ what }) => (ran.push(what), { content: [{ type: 'text', text: `saw ${what}` }] }), {
          annotations: { readOnlyHint: true }
        })
      ]
    })
    let asking = 0
    let most = 0
    const canUseTool: CanUseTool = async () => {
      most = Math.max(most, ++asking)
      // The user takes a moment to answer each card.
      await new Promise((r) => setTimeout(r, 20))
      asking--
      return { behavior: 'allow' }
    }
    const msgs = await run('look at three things', opts(api.fetch, { mcpServers: { ro }, canUseTool }))
    // Before the fix all three asked at once: computer use's single approval slot denied the first two.
    expect(most).toBe(1)
    expect(ran.sort()).toEqual(['a', 'b', 'c'])
    expect(resultOf(msgs)).toMatchObject({ subtype: 'success', result: 'Looked.' })
  })

  test('a denial is an error tool_result, and the model is told why', async () => {
    const { ran, api, msgs } = await runEcho('x', 'call_d', {
      canUseTool: async () => ({ behavior: 'deny', message: 'Not allowed here.' })
    }, text('OK, I will not.'))

    expect(ran).toEqual([])
    expect(toolResults(msgs)).toEqual([{ type: 'tool_result', tool_use_id: 'call_d', content: [{ type: 'text', text: 'Not allowed here.' }], is_error: true }])
    expect(outputsIn(api.requests[1]!)).toEqual([{ type: 'function_call_output', call_id: 'call_d', output: 'Not allowed here.' }])
    expect(resultOf(msgs)).toMatchObject({ subtype: 'success', is_error: false, result: 'OK, I will not.' })
  })

  test('a denial with interrupt ends the query after the tool result', async () => {
    const { ran, api, msgs } = await runEcho('x', 'call_i', {
      canUseTool: async () => ({ behavior: 'deny', message: 'Stopped.', interrupt: true })
    })

    expect(ran).toEqual([])
    expect(api.requests).toHaveLength(1)
    expect(toolResults(msgs)).toEqual([{ type: 'tool_result', tool_use_id: 'call_i', content: [{ type: 'text', text: 'Stopped.' }], is_error: true }])
    expect(resultOf(msgs).num_turns).toBe(1)
  })
})

describe('hooks', () => {
  const post = (callback: HookCallback) => ({ PostToolUse: [{ hooks: [callback] }] })

  test('PostToolUse additionalContext rides along with the tool output as a system reminder', async () => {
    const seen: Array<{ tool: string; response: unknown }> = []
    const hooks = post(async input => {
      if (input.hook_event_name === 'PostToolUse') seen.push({ tool: input.tool_name, response: input.tool_response })
      return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Remember the plan.' } }
    })
    const { api, msgs } = await runEcho('y', 'call_h', { hooks }, text('Fine.'))

    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ tool: 'mcp__srv__echo', response: { content: [{ type: 'text', text: 'echo: y' }] } })
    expect(outputsIn(api.requests[1]!)).toEqual([
      { type: 'function_call_output', call_id: 'call_h', output: 'echo: y\n\n<system-reminder>\nRemember the plan.\n</system-reminder>' }
    ])
    // The app's copy of the result is the tool's own output.
    expect(toolResults(msgs)).toEqual([{ type: 'tool_result', tool_use_id: 'call_h', content: [{ type: 'text', text: 'echo: y' }] }])
    expect(resultOf(msgs).result).toBe('Fine.')
  })

  test('continue: false stops the reply after the tool', async () => {
    const hooks = post(async () => ({ continue: false, stopReason: 'Hook said stop.' }))
    const { ran, api, msgs } = await runEcho('z', 'call_s', { hooks })

    expect(ran).toEqual(['z'])
    expect(api.requests).toHaveLength(1)
    expect(toolResults(msgs)).toHaveLength(1)
    expect(resultOf(msgs)).toMatchObject({ subtype: 'success', is_error: false, result: 'Hook said stop.' })
  })
})

describe('sessions', () => {
  test('resume continues a session in place; resumeSessionAt + forkSession branches into a new file', async () => {
    const dir = tempDir()
    const base = { sessionsDir: dir, persistSession: true }

    const api1 = fakeApi(text('Hello'))
    const m1 = await run('hi', opts(api1.fetch, { ...base, sessionId: 'orig' }))
    const firstAssistant = assistants(m1)[0]!.uuid
    expect(m1[0]).toMatchObject({ session_id: 'orig' })
    const file = sessionFile(dir, 'orig')
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(2)

    const api2 = fakeApi(text('Again'))
    const m2 = await run('again', opts(api2.fetch, { ...base, resume: 'orig' }))
    expect(resultOf(m2)).toMatchObject({ session_id: 'orig', result: 'Again' })
    const input2 = api2.requests[0]!.body.input as Array<Record<string, any>>
    expect(input2).toHaveLength(3)
    expect(input2[0]).toEqual({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] })
    expect(input2[1]).toMatchObject({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello' }] })
    expect(input2[2]).toEqual({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'again' }] })
    expect(api2.requests[0]!.body.prompt_cache_key).toBe('orig')
    // The resumed session's cost carries on from the first reply's.
    expect(resultOf(m2).total_cost_usd).toBeCloseTo(resultOf(m1).total_cost_usd * 2, 12)
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(4)

    const before = readFileSync(file, 'utf8')
    const api3 = fakeApi(text('Branched'))
    const m3 = await run('branch', opts(api3.fetch, { ...base, resume: 'orig', resumeSessionAt: firstAssistant, forkSession: true, sessionId: 'fork' }))
    expect(resultOf(m3)).toMatchObject({ session_id: 'fork', result: 'Branched' })
    const input3 = api3.requests[0]!.body.input as Array<Record<string, any>>
    expect(input3.map((i) => i.content[0].text)).toEqual(['hi', 'Hello', 'branch'])
    expect(readFileSync(file, 'utf8')).toBe(before)
    const forked = readFileSync(sessionFile(dir, 'fork'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { uuid: string; kind: string })
    expect(forked.map((e) => e.kind)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(forked[1]!.uuid).toBe(firstAssistant)
  })
})

describe('retries', () => {
  // Short timeouts and backoff for these tests only (the stopping tests hold streams open on purpose).
  const saved: Record<string, string | undefined> = {}
  const short = { TOMO_STREAM_IDLE_TIMEOUT_MS: '150', TOMO_HTTP_HEADERS_TIMEOUT_MS: '150', TOMO_RETRY_BASE_MS: '10' }
  beforeEach(() => {
    for (const [k, v] of Object.entries(short)) (saved[k] = process.env[k]), (process.env[k] = v)
  })
  afterEach(() => {
    for (const k of Object.keys(short)) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k])
  })
  const retry = async (first: Responder, includePartialMessages = false) => {
    const api = fakeApi(first, text('Recovered'))
    const msgs = await run('hi', opts(api.fetch, { includePartialMessages }))
    expect(api.requests).toHaveLength(2)
    expect(assistants(msgs)).toHaveLength(1)
    expect(resultOf(msgs)).toMatchObject({ subtype: 'success', is_error: false, result: 'Recovered' })
    const retries = msgs.filter(m => m.type === 'system' && m.subtype === 'api_retry')
    expect(retries).toHaveLength(1)
    return retries[0]
  }

  test('a 500 is retried, and the reply succeeds once', async () => {
    await retry(httpError(500, { code: null, message: 'boom', type: 'server_error' }, { 'retry-after': '0.01' }))
  })

  test('a stream cut off before any text is retried', async () => {
    await retry(sse(textEvents([], { complete: false })), true)
  })

  test('a stream that goes quiet is dropped and tried again', async () => {
    const event = await retry(hanging(textEvents([], { complete: false }).slice(0, 1)), true)
    expect(event).toMatchObject({ error: expect.stringContaining('went quiet') })
  })

  test('a server that never answers is given up on and the request goes again', async () => {
    await retry(req => new Promise((_, reject) => req.signal?.addEventListener('abort', () => reject(req.signal?.reason))))
  })

  for (const restart of [false, true]) {
    test(restart ? 'a continuation that starts over is not shown twice' : 'a cut stream continues as one message', async () => {
      const partial = ['Half ', 'way']
      const continuation = restart ? [...partial, ' there.'] : [' there.']
      const api = fakeApi(sse(textEvents(partial, { complete: false })), text(...continuation))
      const msgs = await run('hi', opts(api.fetch, { includePartialMessages: true }))

      expect(api.requests).toHaveLength(2)
      const input = api.requests[1]!.body.input
      expect(input.at(-2)).toMatchObject({ role: 'assistant', content: [{ type: 'output_text', text: 'Half way' }] })
      expect(input.at(-1)).toMatchObject({ role: 'developer' })
      const events = msgs.flatMap(m => m.type === 'stream_event' ? [m.event] : [])
      expect(events.filter(e => e.type === 'content_block_start')).toHaveLength(1)
      expect(events.filter(e => e.type === 'content_block_delta').map(e => e.delta.text).join('')).toBe('Half way there.')
      expect(resultOf(msgs)).toMatchObject({ subtype: 'success', is_error: false, result: 'Half way there.' })
    })
  }

  test('a ChatGPT token refused as expired is refreshed once and the request goes again', async () => {
    let token = 'old'
    let refreshes = 0
    const api = fakeApi(httpError(401, { code: 'token_expired', message: 'Expired.', type: 'invalid_request_error' }), text('Signed in'))
    const credentials = { kind: 'chatgpt' as const, token: async () => token, refresh: async () => (refreshes++, (token = 'new')) }
    const msgs = await run('hi', opts(api.fetch, { credentials }))

    expect(refreshes).toBe(1)
    expect(api.requests.map((r) => r.headers.get('authorization'))).toEqual(['Bearer old', 'Bearer new'])
    expect(resultOf(msgs)).toMatchObject({ is_error: false, result: 'Signed in' })
  })

  test('a 401 after a refresh is not refreshed again', async () => {
    let refreshes = 0
    const expired = () => httpError(401, { code: 'token_expired', message: 'Expired.', type: 'invalid_request_error' })
    const api = fakeApi(expired(), expired())
    const msgs = await run('hi', opts(api.fetch, { credentials: { kind: 'chatgpt', token: async () => 't', refresh: async () => (refreshes++, 't') } }))

    expect(refreshes).toBe(1)
    expect(api.requests).toHaveLength(2)
    expect(assistants(msgs)[0]!.error).toBe('authentication_failed')
  })
})

describe('errors', () => {
  test('a 401 is a synthetic assistant message with authentication_failed, then an error result', async () => {
    const api = fakeApi(httpError(401, { code: 'invalid_api_key', message: 'Incorrect API key provided.', type: 'invalid_request_error' }))
    const msgs = await run('hi', opts(api.fetch))

    expect(api.requests).toHaveLength(1)
    const [a] = assistants(msgs)
    expect(a!.error).toBe('authentication_failed')
    expect(a!.message.content).toEqual([{ type: 'text', text: 'API Error: 401 Incorrect API key provided.' }])
    expect(resultOf(msgs)).toMatchObject({ is_error: true, result: 'API Error: 401 Incorrect API key provided.' })
  })

  test('a ChatGPT sign-in that OpenAI no longer recognises is invalidated', async () => {
    let invalidated = 0
    const api = fakeApi(httpError(401, { code: 'subscription_sharing_invalid_user', message: 'Account disconnected.', type: 'invalid_request_error' }))
    const msgs = await run('hi', opts(api.fetch, { credentials: { kind: 'chatgpt', token: async () => 'chatgpt-token', invalidate: () => void invalidated++ } }))

    expect(api.requests[0]!.headers.get('authorization')).toBe('Bearer chatgpt-token')
    expect(invalidated).toBe(1)
    expect(assistants(msgs)[0]!.error).toBe('authentication_failed')
    expect(resultOf(msgs).is_error).toBe(true)
  })

  test("a ChatGPT plan's usage limit is a rate_limit error, not retried", async () => {
    const api = fakeApi(httpError(429, { code: 'subscription_sharing_usage_limit_exceeded', message: 'Usage limit reached.', type: 'usage_limit' }), text('never'))
    const msgs = await run('hi', opts(api.fetch, { credentials: { kind: 'chatgpt', token: async () => 't' } }))

    expect(api.requests).toHaveLength(1)
    expect(msgs.some((m) => m.type === 'system' && m.subtype === 'api_retry')).toBe(false)
    expect(assistants(msgs)[0]!.error).toBe('rate_limit')
    expect(resultOf(msgs).is_error).toBe(true)
  })

  test('response.failed mid-stream is reported with its kind', async () => {
    const api = fakeApi(
      sse([
        { type: 'response.created', response: { id: 'resp_f', status: 'in_progress', output: [] } },
        { type: 'response.failed', response: { id: 'resp_f', status: 'failed', error: { code: 'context_length_exceeded', message: 'Too long.' } } }
      ])
    )
    const msgs = await run('hi', opts(api.fetch))

    expect(api.requests).toHaveLength(1)
    expect(assistants(msgs)[0]).toMatchObject({ error: 'invalid_request', message: { content: [{ type: 'text', text: 'Too long.' }] } })
    expect(resultOf(msgs)).toMatchObject({ is_error: true, result: 'Too long.' })
  })
})

describe('stopping', () => {
  const started = () => hanging(textEvents(['Thinking about'], { complete: false }))

  test('interrupt() mid-stream ends with error_during_execution', async () => {
    const api = fakeApi(started())
    const q = query({ prompt: ask('hi'), options: opts(api.fetch, { includePartialMessages: true }) })
    const msgs: SDKMessage[] = []
    for await (const m of q) {
      msgs.push(m)
      if (m.type === 'stream_event' && m.event.type === 'content_block_delta') await q.interrupt()
    }

    expect(api.requests).toHaveLength(1)
    expect(resultOf(msgs)).toMatchObject({ subtype: 'error_during_execution', is_error: true })
  })

  test('aborting the abortController throws an AbortError', async () => {
    const api = fakeApi(started())
    const abortController = new AbortController()
    const msgs: SDKMessage[] = []
    await expect(run('hi', opts(api.fetch, { includePartialMessages: true, abortController }), m => {
      msgs.push(m)
      if (m.type === 'stream_event' && m.event.type === 'content_block_delta') abortController.abort()
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(msgs.some(m => m.type === 'result')).toBe(false)
  })

  test('maxTurns: 1 ends a reply that calls a tool with error_max_turns', async () => {
    const { ran, api, msgs } = await runEcho('once', 'call_m', { maxTurns: 1 }, text('never'))

    expect(api.requests).toHaveLength(1)
    expect(ran).toEqual(['once'])
    expect(resultOf(msgs)).toMatchObject({ subtype: 'error_max_turns', is_error: true, num_turns: 1 })
  })
})

describe('ChatGPT sign-in requests', () => {
  const chatgpt = { kind: 'chatgpt' as const, token: async () => 'chatgpt-token' }

  test('a ChatGPT sign-in sends no parameters it refuses; an API key keeps truncation', async () => {
    const signedIn = fakeApi(text('Hi'))
    await run('hi', opts(signedIn.fetch, { credentials: chatgpt }))
    const body = signedIn.requests[0]!.body
    expect(signedIn.requests[0]!.headers.get('authorization')).toBe('Bearer chatgpt-token')
    for (const p of ['truncation', 'max_output_tokens', 'temperature', 'top_p', 'metadata', 'user', 'safety_identifier', 'prompt_cache_retention', 'background', 'conversation', 'previous_response_id'])
      expect(body).not.toHaveProperty(p)
    expect((body.input as Array<{ role?: string }>).some((i) => i.role === 'system')).toBe(false)

    const keyed = fakeApi(text('Hi'))
    await run('hi', opts(keyed.fetch))
    expect(keyed.requests[0]!.body.truncation).toBe('auto')
  })

  test("a refused parameter shows OpenAI's own message and the parameter, not just the status", async () => {
    const api = fakeApi(
      httpError(400, { code: 'subscription_sharing_unsupported_capability', message: 'This parameter is not supported with ChatGPT tokens.', type: 'invalid_request_error', param: 'truncation' })
    )
    const msgs = await run('hi', opts(api.fetch, { credentials: chatgpt }))
    expect(resultOf(msgs).result).toBe('API Error: 400 This parameter is not supported with ChatGPT tokens. (parameter: truncation)')
  })

  test('a `detail` body and a plain-text body are shown as they are', async () => {
    const error = async (body: string, headers?: Record<string, string>) => {
      const api = fakeApi(new Response(body, { status: 400, headers }))
      return resultOf(await run('hi', opts(api.fetch, { credentials: chatgpt }))).result
    }
    const detail = JSON.stringify({ detail: 'Unsupported model for this plan.' })
    expect(await error(detail, { 'content-type': 'application/json' })).toBe('API Error: 400 Unsupported model for this plan.')
    const list = JSON.stringify({ detail: [{ msg: 'field required' }, { msg: 'bad value' }] })
    expect(await error(list)).toBe('API Error: 400 field required; bad value')
    expect(await error('Bad request from upstream')).toBe('API Error: 400 Bad request from upstream')
    expect(await error('')).toBe('API Error: 400 No details were given.')
  })
})

describe('next message sampling', () => {
  test('one isolated low-effort request reuses the final prompt and never extends the session', async () => {
    const dir = tempDir()
    const ran: string[] = []
    const api = fakeApi(call('mcp__srv__echo', { text: 'hello' }), text('Done.'), text('Show me the output.'))
    const samples: import('../src/main/agent/runtime').PromptSample[] = []
    await run('Run it', opts(api.fetch, {
      sessionId: 'follow-up', sessionsDir: dir, persistSession: true, effort: 'high',
      systemPrompt: { type: 'custom', prompt: 'Write clearly.' }, mcpServers: { srv: echoServer(ran) },
      onPromptSample: sample => samples.push(sample)
    }))
    expect(samples).toHaveLength(1)
    expect(api.requests).toHaveLength(2)
    const file = sessionFile(dir, 'follow-up')
    const before = readFileSync(file, 'utf8')
    const result = await samples[0]!(new AbortController().signal)
    expect(result.text).toBe('Show me the output.')
    expect(result.cost).toBeGreaterThan(0)
    expect(api.requests).toHaveLength(3)
    const original = api.requests[1]!.body
    const sample = api.requests[2]!.body
    expect(sample).toMatchObject({ model: original.model, prompt_cache_key: 'follow-up', instructions: original.instructions,
      tools: original.tools, tool_choice: 'none', reasoning: { effort: 'low' }, store: false })
    expect(sample.input.slice(0, -2)).toEqual(original.input)
    expect(sample.input.at(-2)).toMatchObject({ role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] })
    expect(sample.input.at(-1).role).toBe('developer')
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(ran).toEqual(['hello'])
  })

  test('a provider returning a tool call during sampling cannot run it', async () => {
    const ran: string[] = []
    const api = fakeApi(text('Done.'), call('mcp__srv__echo', { text: 'unwanted' }))
    const samples: import('../src/main/agent/runtime').PromptSample[] = []
    await run('hi', opts(api.fetch, {
      credentials: { kind: 'chatgpt', token: async () => 'fixture' },
      mcpServers: { srv: echoServer(ran) }, onPromptSample: sample => samples.push(sample)
    }))
    const result = await samples[0]!(new AbortController().signal)
    expect(result.text).toBe('')
    expect(ran).toEqual([])
    expect(api.requests[1]!.body.truncation).toBeUndefined()
    expect(api.requests[1]!.headers.get('authorization')).toBe('Bearer fixture')
  })
})
