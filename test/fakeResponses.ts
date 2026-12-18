// A fake Responses API shared by runtime, recovery and network tests.
import { z } from 'zod'
import { createSdkMcpServer, query, tool, type CanUseTool, type FetchFn, type Options, type SDKAssistantMessage, type SDKMessage, type SDKUserMessage } from '../src/main/agent/runtime'

type Ev = Record<string, unknown> & { type: string }
export interface Req {
  url: string
  headers: Headers
  body: Record<string, any>
  signal?: AbortSignal | null
}
export type Responder = Response | ((req: Req) => Response | Promise<Response>)

const enc = new TextEncoder()
const frame = (e: Ev) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`
export const sse = (events: Ev[]) => new Response(events.map(frame).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
/** A stream that sends these events and then never ends (until cancelled). */
export const hanging = (events: Ev[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const e of events) c.enqueue(enc.encode(frame(e)))
      }
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  )
export const httpError = (status: number, error: { code: string | null; message: string; type: string; param?: string }, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json', ...headers } })

const USAGE = { input_tokens: 1000, input_tokens_details: { cached_tokens: 200 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 10 } }

let ids = 0
const message = (text: string, id: string) => ({ type: 'message', id, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] })

/** The events of a response that writes `deltas` as one text. */
export const textEvents = (deltas: string[], o: { complete?: boolean } = {}): Ev[] => {
  const rid = `resp_${++ids}`
  const mid = `msg_${ids}`
  const done = message(deltas.join(''), mid)
  return [
    { type: 'response.created', response: { id: rid, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: mid, role: 'assistant', status: 'in_progress', content: [] } },
    { type: 'response.content_part.added', output_index: 0, content_index: 0, item_id: mid, part: { type: 'output_text', text: '', annotations: [] } },
    ...deltas.map((delta) => ({ type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: mid, delta })),
    ...(o.complete === false
      ? []
      : [
          { type: 'response.output_item.done', output_index: 0, item: done },
          { type: 'response.completed', response: { id: rid, status: 'completed', output: [done], usage: USAGE } }
        ])
  ]
}
export const text = (...deltas: string[]) => sse(textEvents(deltas))

export const calls = (list: Array<{ name: string; args?: Record<string, unknown>; id: string }>, stream = false) => {
  const id = `resp_${++ids}`
  const output = list.map((c) => ({ type: 'function_call', id: `fc_${c.id}`, call_id: c.id, name: c.name, arguments: JSON.stringify(c.args ?? {}), status: 'completed' }))
  return sse([
    { type: 'response.created', response: { id, status: 'in_progress', output: [] } },
    ...output.flatMap((item, output_index) => stream ? [
      { type: 'response.output_item.added', output_index, item: { ...item, arguments: '', status: 'in_progress' } },
      { type: 'response.function_call_arguments.delta', output_index, item_id: item.id, delta: item.arguments },
      { type: 'response.output_item.done', output_index, item }
    ] : []),
    { type: 'response.completed', response: { id, status: 'completed', output, usage: USAGE } }
  ])
}

export const call = (name: string, args: Record<string, unknown>, id = `call_${++ids}`) => calls([{ name, args, id }], true)

export const echoServer = (ran: string[] = []) =>
  createSdkMcpServer({
    name: 'srv',
    tools: [
      tool('echo', 'Echoes the text back', { text: z.string() }, async ({ text }) => {
        ran.push(text)
        return { content: [{ type: 'text', text: `echo: ${text}` }] }
      })
    ]
  })

export const allow: CanUseTool = async () => ({ behavior: 'allow' })

export const fakeApi = (...responders: Responder[]) => {
  const requests: Req[] = []
  const fetch: FetchFn = async (url, init) => {
    const req: Req = { url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)), signal: init?.signal ?? null }
    requests.push(req)
    const r = responders[requests.length - 1]
    if (!r) throw new Error(`Unexpected request #${requests.length}`)
    return typeof r === 'function' ? r(req) : r
  }
  return { fetch, requests }
}

export async function* ask(content: string): AsyncGenerator<SDKUserMessage> {
  yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }
}

export const opts = (fetch: FetchFn, more: Partial<Options> = {}): Options => ({
  credentials: { kind: 'apiKey', key: 'sk-test' },
  baseURL: 'http://fake.test/v1',
  fetch,
  model: 'gpt-6.2-sol',
  persistSession: false,
  ...more
})

export const collect = async (q: AsyncIterable<SDKMessage>, each?: (m: SDKMessage) => void) => {
  const msgs: SDKMessage[] = []
  for await (const m of q) {
    each?.(m)
    msgs.push(m)
  }
  return msgs
}
export const run = (prompt: string, options: Options, each?: (m: SDKMessage) => void) => collect(query({ prompt: ask(prompt), options }), each)

export const assistants = (msgs: SDKMessage[]) => msgs.filter((m): m is SDKAssistantMessage => m.type === 'assistant')
export const toolResults = (msgs: SDKMessage[]) =>
  msgs.flatMap((m) => (m.type === 'user' && Array.isArray(m.message.content) ? m.message.content : [])).filter((b) => b.type === 'tool_result')
