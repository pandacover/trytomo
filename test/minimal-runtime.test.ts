import { expect, test } from 'bun:test'
import type { Item } from '../src/main/agent/runtime/sessions'
import type { Diagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask } from '../src/main/computer/run'
import { call, calls, fakeApi, sse, text, textEvents, type Responder } from './fakeResponses'

type Event = Parameters<Diagnostics['record']>[0]
const computer = 'mcp__computer__computer'
const write = 'mcp__computer__write_field'
const args = { batch: { actions: [{ kind: 'type_text', text: 'private-input', expect: null }] } }
const item = { type: 'function_call', name: computer, call_id: 'wire', arguments: JSON.stringify(args) }
const output = (...items: unknown[]) => sse([{ type: 'response.completed', response: { output: items } }])

function setup(...script: Responder[]) {
  const api = fakeApi(...script)
  const task = createComputerTask('private-task', { desktopMode: 'minimal' })
  const events: Event[] = []
  const answers: string[] = []
  const actions: string[] = []
  const tokens: string[] = []
  const start = (observe?: (event: Event) => void) => task.start({
    auth: { kind: 'apiKey', key: 'fixture' }, fetch: api.fetch, sessionsDir: '',
    permissions: { input: true, screenshots: true }, checkTarget: () => true,
    onText: delta => answers.push(delta), signal: AbortSignal.timeout(3000),
    diagnostics: {
      directory: '', desktop: 'windows', async flush() {}, recordInteraction() {}, recordVerification() {},
      record(event) { events.push(event); observe?.(event) }
    },
    open: async () => ({
      platform: 'windows', async close() {},
      async perform(action) {
        actions.push(action.kind)
        if (action.kind === 'look_at_screen') return { width: 100, height: 100, data: 'U0NSRUVO', mimeType: 'image/png' }
      },
      async field(request) {
        actions.push(request.kind)
        tokens.push(request.token)
        return { status: request.kind === 'write_field' ? 'written' : 'ready' }
      }
    })
  })
  const input = (index = -1) => api.requests.at(index)!.body.input as Item[]
  return { start, task, events, answers, actions, tokens, requests: api.requests, input }
}

test('minimal history pairs each call with a receipt, dropping extra fields, intermediate prose and tool payloads', async () => {
  const f = setup(
    output({ ...item, arguments: '{"private-malformed":' }),
    output({ ...item, call_id: 'missing', name: 'mcp__computer__look_at_screen', arguments: undefined }),
    call('private-unknown', args, 'unknown'),
    call('mcp__plan__update_plan', { computer: args, reply: 'private-reply' }, 'nested'),
    call('mcp__task__ask_user', { question: 'private-question', extra: true }, 'extra'),
    calls([{ name: computer, args, id: 'a' }, { name: 'mcp__task__ask_user', args: { question: 'private-question' }, id: 'b' }]),
    output({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'private-commentary' }] },
      { ...item, call_id: 'action', id: 'private-id', other: 'private-other' }),
    text('private-reply'))
  expect((await f.start()).status).toBe('returned')
  expect(f.actions).toEqual(['look_at_screen', 'type_text', 'look_at_screen'])
  expect(f.answers).toEqual(['private-reply'])
  expect(f.requests.every(r => r.body.parallel_tool_calls === false)).toBe(true)
  const history = f.input().slice(1)
  const proposed = history.filter(i => i.type === 'function_call')
  const results = history.filter(i => i.type === 'function_call_output')
  expect(proposed.map(i => i.call_id)).toEqual(['wire', 'missing', 'unknown', 'nested', 'extra', 'a', 'b', 'action'])
  expect(results.map(i => i.call_id)).toEqual(proposed.map(i => i.call_id))
  expect(proposed.every(i => i.arguments === JSON.stringify('[arguments withheld]'))).toBe(true)
  expect(JSON.stringify(history)).not.toMatch(/private-|update_plan|pending step|ToolSearch/)
  expect(results[0]!.output).toContain('either actions or strokes')
  expect(results[4]!.output).toContain('Tool denied.')
  expect(results.slice(5, 7).every(i => String(i.output).includes('Send one tool call alone'))).toBe(true)
  expect(results.at(-1)!.output).toContainEqual({ type: 'input_text', text: 'Tool returned. Arguments withheld. Executor recorded v1 type_text sent.' })
  expect(JSON.stringify(results.at(-1))).toContain('U0NSRUVO')
  expect(JSON.stringify(f.events)).not.toMatch(/private-|U0NSRUVO|"wire"|"action"/)
  const started = f.events.find(e => e.event === 'tool.start')
  expect(started).toBeDefined()
  expect(f.events.find(e => e.event === 'computer.validation' && e.status === 'accepted')).toMatchObject({ callId: started!.callId })
})

test('only the decision following inspection gets the ready token, including when malformed input bypasses permission', async () => {
  const inspect = () => call('mcp__computer__inspect_field', {
    application: 'Editor', window: 'private-title', name: 'private-name', expected_value: 'private-prior'
  })
  const send = () => call(write, { token: f.tokens.at(-1), text: 'private-replacement' })
  const f = setup(inspect(), () => send(), inspect(), output({ ...item, name: write, arguments: 'not JSON' }), () => send(), text('Done'))
  await f.start()
  expect(f.actions).toEqual(['look_at_screen', 'inspect_field', 'write_field', 'look_at_screen', 'inspect_field'])
  for (const [i, token] of [[1, f.tokens[0]!], [3, f.tokens[2]!]] as const) {
    expect(JSON.stringify(f.input(i))).toContain(token)
    expect(JSON.stringify(f.input(i + 1))).not.toContain(token)
    expect(JSON.stringify(f.events)).not.toContain(token)
  }
  expect(JSON.stringify(f.input().slice(1))).not.toMatch(/private-/)
  expect(f.input().at(-1)!.output).toContain('stale')
})

test('invalid and incomplete decisions fail closed without leaking provider errors', async () => {
  for (const response of [
    output(), output(null, item), output(item, item), output({ ...item, call_id: null }), output({ ...item, status: 'incomplete' }),
    sse([{ type: 'response.output_item.done', item }, { type: 'response.completed', response: { output: [] } }]),
    output({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: { private: 1 } }] }, item),
    sse([{ type: 'response.incomplete', response: { output: [item], incomplete_details: { reason: 'private-reason' } } }]),
    new Response('private-provider-error', { status: 400 })
  ]) {
    const f = setup(response)
    await expect(f.start()).rejects.toThrow()
    expect(f.task.snapshot.status).toBe('failed')
    expect(f.actions).toEqual(['look_at_screen'])
    expect(f.answers).toEqual([])
    expect(JSON.stringify(f.events)).not.toMatch(/private-/)
  }
})

test('a completed stream without a final output list uses the finished item once', async () => {
  const f = setup(sse([{ type: 'response.output_item.done', item }, { type: 'response.completed', response: {} }]), text('Done'))
  await f.start()
  expect(f.actions).toEqual(['look_at_screen', 'type_text', 'look_at_screen'])
  expect(f.input().filter(i => i.call_id === 'wire').map(i => i.type)).toEqual(['function_call', 'function_call_output'])
})

test('authentication failures retain their classification and withhold the response body', async () => {
  const f = setup(new Response('private-provider-error', { status: 401 }))
  await expect(f.start()).rejects.toThrow(/API key/)
  expect(f.events).toContainEqual({ event: 'model.error', kind: 'authentication_failed', status: 401 })
  expect(JSON.stringify(f.events)).not.toContain('private-provider-error')
})

for (const boundary of ['model.request', 'model.response', 'tool.start', 'model.retry'] as const) {
  test('minimal steering rejects obsolete work at ' + boundary, async () => {
    const fresh = text('Current')
    const f = setup(...(boundary === 'model.request' ? [fresh] : [
      boundary === 'model.retry' ? sse(textEvents(['obsolete partial'], { complete: false })) : call(computer, args),
      fresh
    ]))
    let changed = false
    await f.start(event => {
      if (changed || event.event !== boundary) return
      changed = true
      f.task.enqueue('new version')
    })
    expect(changed).toBe(true)
    expect(f.actions).toEqual(['look_at_screen', 'look_at_screen'])
    expect(f.answers).toEqual(['Current'])
    expect(JSON.stringify(f.input())).toContain('new version')
    expect(JSON.stringify(f.input())).not.toMatch(/obsolete partial|private-input/)
  })
}
