// Keep full session history for HTTP and for recovery from incremental Responses calls.
import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { TimedOut, orAfter, within } from '../../bounded'
import { startObservation } from '../initialObservation'
import { toolLogInput } from '../browserActivity'
import { BUILTINS } from './builtins'
import { approvalRequest, browserAction, desktopAction, desktopBatch, type BrowserDraft, type PlannedCall } from './batch'
import { ApiError, abortError, backoff, sleep, streamResponse, type ClientOptions, type ResponseEvent } from './client'
import { computerSocket, SocketUnavailable } from './socket'
import { SEARCH_HINT, lazyValidator } from './mcp'
import { costOf, priceOf } from './pricing'
import { lowerEffort, modelEfforts, supportedEffort } from '@shared/models'
import { chainOf, inputOf, newestTurns, readEntries, sessionFile, SessionWriter, type Entry, type Item } from './sessions'
import { apiName, apiTool, searchAnswer, searchTools, TOOL_SEARCH, toolSearchDef, type ToolDef } from './tools'
import type {
  CallUsage,
  ContentBlock,
  HookInput,
  HookJSONOutput,
  McpServerConfig,
  McpServerStatus,
  McpStdioServerConfig,
  Options,
  PromptSample,
  Query,
  SDKAssistantMessageError,
  SDKMessage,
  SDKResultMessage,
  SDKStreamEvent,
  SDKUserMessage,
  ToolResultBlock,
  ToolUseBlock
} from './types'

// Keep the same model, instructions, tool definitions and cache key as the reply.
// This request has its own lifetime and no path to tool dispatch, history or the reply stream.
const predictNext = (
  client: Pick<ClientOptions, 'credentials' | 'baseURL' | 'fetch' | 'clientApp'>,
  body: Record<string, unknown>, model: string, output: Item[], effort: Options['effort']
): PromptSample => async signal => {
  const instruction = 'Write the most likely next message from the user, in their voice and language. Return only that message, under 20 words. Leave it empty if the next step is unclear. Do not call tools or answer the conversation.'
  const request = {
    ...body,
    input: [...body.input as Item[], ...output, { type: 'message', role: 'developer', content: [{ type: 'input_text', text: instruction }] }],
    ...(body.tools ? { tool_choice: 'none' } : {}),
    ...(effort ? { reasoning: { effort } } : {})
  }
  let text = ''
  for await (const e of streamResponse(request, { ...client, signal, maxRetries: 0 })) {
    if (e.type === 'response.output_text.delta') text += String(e.delta ?? '')
    if (text.length > 512) break
    if (e.type !== 'response.completed') continue
    const r = e.response as { output?: Item[]; usage?: Record<string, unknown> }
    const usage = usageOf(r.usage)
    const cost = costOf(model, { uncached: usage.input_tokens, cached: usage.cache_read_input_tokens, output: usage.output_tokens })
    if (r.output?.length) {
      const items = r.output.filter(i => i.type !== 'reasoning')
      const parts = items.length === 1 && items[0]!.type === 'message' ? items[0]!.content as Item[] : []
      text = parts?.length === 1 && parts[0]!.type === 'output_text' ? String(parts[0]!.text ?? '') : ''
    }
    return { text, cost, model }
  }
  return { text: '', cost: 0, model }
}

const VERSION = '1.0.0'
/** How long a server of the user's gets to connect (Claude Code's MCP_TIMEOUT default). */
const CONNECT_TIMEOUT_MS = 30_000
/** How long the first model call waits for the user's servers before going without their tools. */
const FIRST_CALL_WAIT_MS = 5_000
/** How long ToolSearch waits for servers still connecting, when the ones up don't have what it asks for. */
const SEARCH_WAIT_MS = 3_000
/** A tool call on an in-process server, or a user's server with no timeout of its own. */
const TOOL_TIMEOUT_MS = 24 * 60 * 60 * 1000
/** How many times one model call's stream is tried again after it broke (dropped or went quiet). */
const MAX_STREAM_RETRIES = 5
/** Told to the model when its reply's stream broke and the call goes again from what was shown. */
const CONTINUE_NOTE =
  'Your reply above was cut off by a network error. Continue it from exactly where it stopped: do not repeat any of it and do not mention the interruption.'
const assistantText = (text: string): Item => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] })

class Channel<T> {
  private items: T[] = []
  private waiting: Array<(r: IteratorResult<T> | Error) => void> = []
  private closed = false
  private error: Error | null = null

  push(item: T) {
    if (this.closed) return
    const w = this.waiting.shift()
    if (w) w({ value: item, done: false })
    else this.items.push(item)
  }
  end(error?: Error) {
    if (this.closed) return
    this.closed = true
    this.error = error ?? null
    for (const w of this.waiting.splice(0)) w(this.error ?? { value: undefined, done: true })
  }
  async next(): Promise<IteratorResult<T>> {
    if (this.items.length > 0) return { value: this.items.shift()!, done: false }
    if (this.closed) {
      if (this.error) throw this.error
      return { value: undefined, done: true }
    }
    const r = await new Promise<IteratorResult<T> | Error>((resolve) => this.waiting.push(resolve))
    if (r instanceof Error) throw r
    return r
  }
}

// ---------- MCP servers ----------

interface Server {
  name: string
  status: McpServerStatus['status']
  error?: string
  serverInfo?: { name: string; version: string }
  client: Client | null
  tools: ToolDef[]
  listed: McpServerStatus['tools']
  ready: Promise<void>
  external: boolean
  timeout: number
  close: () => Promise<void>
  /** The user's server went away since it connected (its process exited, its connection dropped). */
  lost?: boolean
  /** Set once the query closes it, so its own close isn't taken for the server going away. */
  closing?: boolean
  reconnect?: () => Promise<void>
}

const connectionLost = (e: unknown) => {
  const err = e as { code?: number; message?: string }
  // -32000 is the SDK's ConnectionClosed; a transport that is gone says "Not connected".
  return err?.code === -32000 || /not connected|connection closed|socket hang up|ECONNRESET|EPIPE|fetch failed/i.test(err?.message ?? '')
}

const needsAuth = (e: unknown) => {
  const err = e as { name?: string; code?: number; message?: string }
  return err?.name === 'UnauthorizedError' || err?.code === 401 || /\b401\b|unauthori[sz]ed/i.test(err?.message ?? '')
}

const connectServer = (name: string, config: McpServerConfig, deferred: boolean, timeoutMs: number): Server => {
  const s: Server = {
    name,
    status: 'pending',
    client: null,
    tools: [],
    listed: [],
    ready: Promise.resolve(),
    external: config.type !== 'sdk',
    timeout: (config.type !== 'sdk' && config.timeout) || TOOL_TIMEOUT_MS,
    close: async () => {}
  }
  let stderr = ''
  const connect = async () => {
    const client = new Client({ name: 'tomo', version: VERSION }, { capabilities: {}, jsonSchemaValidator: lazyValidator() })
    if (config.type === 'sdk') {
      const [ours, theirs] = InMemoryTransport.createLinkedPair()
      await config.instance.connect(theirs)
      await client.connect(ours)
      s.close = async () => {
        await client.close().catch(() => undefined)
        await config.instance.close().catch(() => undefined)
      }
    } else {
      let transport
      if (config.type === 'http' || config.type === 'sse') {
        const url = new URL(config.url)
        const requestInit = config.headers ? { headers: config.headers } : undefined
        if (config.type === 'http') {
          const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
          transport = new StreamableHTTPClientTransport(url, requestInit ? { requestInit } : undefined)
        } else {
          const { SSEClientTransport } = await import('@modelcontextprotocol/sdk/client/sse.js')
          transport = new SSEClientTransport(url, requestInit ? { requestInit } : undefined)
        }
      } else {
        const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
        const c = config as McpStdioServerConfig
        // A started server gets the app's environment, as it would from a terminal, with its own env on top.
        const env = Object.fromEntries(Object.entries({ ...process.env, ...(c.env ?? {}) }).filter((e): e is [string, string] => typeof e[1] === 'string'))
        const stdio = new StdioClientTransport({ command: c.command, args: c.args ?? [], env, stderr: 'pipe' })
        stdio.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)))
        transport = stdio
      }
      s.close = async () => {
        s.closing = true
        await client.close().catch(() => undefined)
      }
      // The server going away (it exited, the connection dropped) is noted, so the next call reconnects.
      client.onclose = () => {
        if (s.client === client && !s.closing) s.lost = true
      }
      await within(client.connect(transport), timeoutMs, `Connecting to ${name}`)
    }
    return client
  }
  /** Starts the user's server again after it went away; one reconnect at a time. */
  let reconnecting: Promise<void> | null = null
  s.reconnect = () =>
    (reconnecting ??= (async () => {
      const old = s.client
      s.client = null
      await old?.close().catch(() => undefined)
      s.client = await connect()
      s.lost = false
    })().finally(() => (reconnecting = null)))
  const run = async () => {
    const client = await connect()
    s.client = client
    s.serverInfo = client.getServerVersion() ? { name: client.getServerVersion()!.name, version: client.getServerVersion()!.version } : undefined
    const listed: Array<{ name: string; description?: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown>; _meta?: Record<string, unknown> }> = []
    let cursor: string | undefined
    do {
      const page = await within(client.listTools(cursor ? { cursor } : undefined), timeoutMs, `Listing ${name}'s tools`)
      listed.push(...(page.tools as typeof listed))
      cursor = page.nextCursor
    } while (cursor)
    s.listed = listed.map((t) => ({
      name: t.name,
      ...(t.description ? { description: t.description } : {}),
      annotations: { readOnly: t.annotations?.readOnlyHint === true, destructive: t.annotations?.destructiveHint === true }
    }))
    s.tools = listed.map((t) => ({
      name: `mcp__${name}__${t.name}`,
      mcpName: t.name,
      server: name,
      kind: 'mcp' as const,
      description: t.description ?? '',
      parameters: { type: 'object', ...t.inputSchema },
      ...(typeof t._meta?.[SEARCH_HINT] === 'string' ? { searchHint: t._meta[SEARCH_HINT] as string } : {}),
      readOnly: t.annotations?.readOnlyHint === true,
      deferred: deferred && !(config.type === 'sdk' && config.preload?.includes(t.name))
    }))
    s.status = 'connected'
  }
  s.ready = run().catch(async (e) => {
    s.status = needsAuth(e) ? 'needs-auth' : 'failed'
    const why = (e as Error)?.message ?? String(e)
    s.error = stderr.trim() && !(e instanceof TimedOut) ? `${why}: ${stderr.trim().split('\n').slice(-3).join(' ')}` : why
    await s.close()
  })
  return s
}

const searchAnswered = (query: string, found: readonly ToolDef[]) => {
  const q = query.trim()
  if (!/^select:/i.test(q)) return found.length > 0
  return found.length >= q.slice(7).split(',').filter((w) => w.trim()).length
}

// ---------- content conversion ----------

const dataUrl = (media: string, data: string) => `data:${media};base64,${data}`

const userParts = (content: SDKUserMessage['message']['content']): Item[] => {
  if (typeof content === 'string') return [{ type: 'input_text', text: content }]
  return content.flatMap((b): Item[] => {
    if (b.type === 'text') return [{ type: 'input_text', text: b.text }]
    if (b.type === 'image') return [{ type: 'input_image', image_url: dataUrl(b.source.media_type, b.source.data), detail: 'auto' }]
    if (b.type === 'document')
      return [{ type: 'input_file', filename: b.title ? `${b.title.replace(/\.pdf$/i, '')}.pdf` : 'document.pdf', file_data: dataUrl('application/pdf', b.source.data) }]
    if (b.type === 'tool_result') return [{ type: 'input_text', text: typeof b.content === 'string' ? b.content : textOf(b.content) }]
    return []
  })
}

const textOf = (blocks: ReadonlyArray<{ type: string; text?: string }>) =>
  blocks
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n')

const blocksOfMcp = (r: CallToolResult): ContentBlock[] =>
  (r.content ?? []).flatMap((c): ContentBlock[] => {
    if (c.type === 'text') return [{ type: 'text', text: c.text }]
    if (c.type === 'image') return [{ type: 'image', source: { type: 'base64', media_type: c.mimeType, data: c.data } }]
    if (c.type === 'resource') {
      const res = c.resource as { text?: string; uri: string; blob?: string; mimeType?: string }
      if (typeof res.text === 'string') return [{ type: 'text', text: res.text }]
      if (res.blob && res.mimeType?.startsWith('image/')) return [{ type: 'image', source: { type: 'base64', media_type: res.mimeType, data: res.blob } }]
      return [{ type: 'text', text: `[Resource: ${res.uri}]` }]
    }
    if (c.type === 'resource_link') return [{ type: 'text', text: `[Resource: ${c.uri}]` }]
    if (c.type === 'audio') return [{ type: 'text', text: '[Audio the model cannot hear]' }]
    return []
  })

/** Tool output for the API: plain text, or parts when it carries images or files. */
const outputOf = (blocks: ContentBlock[]): string | Item[] => {
  if (blocks.every((b) => b.type === 'text')) return textOf(blocks)
  return blocks.map((b): Item => {
    if (b.type === 'text') return { type: 'input_text', text: b.text }
    if (b.type === 'image') return { type: 'input_image', image_url: dataUrl(b.source.media_type, b.source.data), detail: 'auto' }
    return { type: 'input_file', filename: b.title ?? 'document.pdf', file_data: dataUrl('application/pdf', b.source.data) }
  })
}

const parseArgs = (raw: unknown): Record<string, unknown> => {
  if (typeof raw === 'string') {
    try {
      const v = JSON.parse(raw)
      if (v && typeof v === 'object' && !Array.isArray(v)) return v
    } catch {}
  }
  // Defaulting malformed JSON to {} could dispatch an action with default arguments.
  throw new Error('The model returned invalid tool arguments. No actions from this batch were run.')
}

const zeroUsage = (): CallUsage => ({
  input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  output_tokens: 0,
  output_tokens_details: { thinking_tokens: 0 }
})

const addUsage = (a: CallUsage, b: CallUsage) => {
  a.input_tokens += b.input_tokens
  a.cache_read_input_tokens += b.cache_read_input_tokens
  a.output_tokens += b.output_tokens
  a.output_tokens_details = { thinking_tokens: (a.output_tokens_details?.thinking_tokens ?? 0) + (b.output_tokens_details?.thinking_tokens ?? 0) }
}

const usageOf = (u: Record<string, unknown> | undefined): CallUsage => {
  const input = Number(u?.input_tokens ?? 0)
  const cached = Number((u?.input_tokens_details as { cached_tokens?: number } | undefined)?.cached_tokens ?? 0)
  const output = Number(u?.output_tokens ?? 0)
  const reasoning = Number((u?.output_tokens_details as { reasoning_tokens?: number } | undefined)?.reasoning_tokens ?? 0)
  return {
    input_tokens: Math.max(0, input - cached),
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: 0,
    output_tokens: output,
    output_tokens_details: { thinking_tokens: reasoning }
  }
}

const BUILTIN_NAMES = new Set(['Read', 'Glob', 'Grep', 'Bash'])

const WEB_SEARCH_DEF: ToolDef = {
  name: 'WebSearch',
  kind: 'websearch',
  deferred: false,
  readOnly: true,
  description: 'Searches the web and answers with what it found, with the source URLs. Use it for anything current or outside what you know.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to search for' },
      allowed_domains: { type: 'array', items: { type: 'string' }, description: 'Only results from these domains' },
      blocked_domains: { type: 'array', items: { type: 'string' }, description: 'No results from these domains' }
    },
    required: ['query'],
    additionalProperties: false
  }
}

interface CallOutcome {
  block: ToolResultBlock
  item: Item
  stop: boolean
  stopReason?: string
  replan?: boolean
  verified?: boolean
  loaded: ToolDef[]
}

export const query = ({ prompt, options: o }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }): Query => {
  const trace = o.computerTrace
  let socket = computerSocket(o)
  let initial: ReturnType<typeof startObservation> | undefined
  const out = new Channel<SDKMessage>()
  const userAbort = o.abortController ?? new AbortController()
  /** Aborted by interrupt() (the reply ends with its work kept) or by the user's abort. */
  const step = new AbortController()
  let interrupted = false
  let closed = false
  const onAbort = () => step.abort()
  userAbort.signal.addEventListener('abort', onAbort)

  const model = o.model ?? 'gpt-6.2-sol'
  const offered = new Set(o.tools ?? [])
  const toolSearch = offered.has(TOOL_SEARCH)
  const persist = o.persistSession !== false
  const sessionsDir = o.sessionsDir ?? null

  let chain: Entry[] = []
  let baseCost = 0
  const fromFile = o.resume && sessionsDir ? readEntries(sessionFile(sessionsDir, o.resume)) : []
  let setupError: Error | null = null
  try {
    if (o.resume && sessionsDir) {
      if (fromFile.length === 0) throw Object.assign(new Error(`No conversation found with session ID: ${o.resume}`), { code: 'no_session' })
      chain = chainOf(fromFile, o.resumeSessionAt)
      baseCost = fromFile.reduce((m, e) => Math.max(m, e.cost), 0)
    }
  } catch (e) {
    setupError = e as Error
  }
  const sessionId = o.resume && !o.forkSession ? o.resume : (o.sessionId ?? randomUUID())
  const writer = persist && sessionsDir ? SessionWriter.create(sessionsDir, sessionId) : null
  // A fork starts as a copy of the chain it continues.
  if (writer && o.resume && o.forkSession && chain.length > 0) writer.write(chain)
  let parent: string | null = chain.at(-1)?.uuid ?? null
  let cost = baseCost
  const loaded = new Set(chain.flatMap((e) => e.loaded ?? []))
  // The journal identifies a tool execution by call_id, including across Continue.
  // Distinct ids with identical arguments can be intentional (e.g. pressing Tab twice).
  const seenCalls = new Set<string>()
  for (const e of chain) for (const i of e.items)
    if (i.type === 'function_call' && typeof i.call_id === 'string') seenCalls.add(i.call_id)
  const record = (kind: Entry['kind'], items: Item[], uuid: string = randomUUID(), extra: Pick<Entry, 'error' | 'failed' | 'running'> = {}) => {
    const e: Entry = { uuid, parentUuid: parent, kind, items, cost, ...extra, ...(loaded.size > 0 ? { loaded: [...loaded] } : {}), at: new Date().toISOString() }
    chain.push(e)
    parent = uuid
    writer?.write([e])
    return e
  }

  const servers = Object.entries(o.mcpServers ?? {}).map(([name, config]) => connectServer(name, config, toolSearch, CONNECT_TIMEOUT_MS))

  const builtins: ToolDef[] = [...offered]
    .filter((n) => BUILTIN_NAMES.has(n))
    .map((n) => {
      const b = BUILTINS[n]!
      return { name: n, kind: 'builtin' as const, description: b.description, parameters: b.parameters, readOnly: n !== 'Bash', deferred: false }
    })
  const allMcp = () => servers.flatMap((s) => (s.status === 'connected' ? s.tools : []))
  const toolsNow = () => {
    const mcp = allMcp()
    const visible: ToolDef[] = [...builtins]
    if (offered.has('WebSearch')) visible.push(WEB_SEARCH_DEF)
    if (toolSearch) visible.push(toolSearchDef(mcp.filter((t) => t.deferred)))
    visible.push(...mcp.filter((t) => !t.deferred || loaded.has(t.name)))
    return visible
  }

  let reconnecting = false
  const retried = (attempt: number, error: string) => {
    trace?.retry()
    reconnecting = true
    out.push({ type: 'system', subtype: 'api_retry', attempt, error, session_id: sessionId, uuid: randomUUID() })
  }
  const connected = () => {
    if (!reconnecting) return
    reconnecting = false
    out.push({ type: 'system', subtype: 'api_reconnected', session_id: sessionId, uuid: randomUUID() })
  }
  const streamEvent = (event: SDKStreamEvent['event']) => out.push({ type: 'stream_event', event, parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId })

  const clientOptions = (signal: AbortSignal): ClientOptions => {
    if (!o.credentials) throw new ApiError('authentication_failed', 'Not signed in: add an OpenAI API key or sign in with ChatGPT.')
    return {
      credentials: o.credentials,
      ...(o.baseURL ? { baseURL: o.baseURL } : {}),
      ...(o.fetch ? { fetch: o.fetch } : {}),
      ...(o.clientApp ? { clientApp: o.clientApp } : {}),
      signal,
      onRetry: retried,
      onOpen: connected
    }
  }

  let levels = modelEfforts(model, o.supportedEfforts)
  const adaptive = model === 'gpt-6.3-astra' && o.adaptiveCeiling &&
    (o.mcpServers?.computer?.type === 'sdk' || o.mcpServers?.browser?.type === 'sdk')
  const initialEffort = o.effort ?? 'medium'
  let nextEffort = initialEffort
  const reasoning = (quick = false) => {
    const effort = supportedEffort(levels, quick || o.thinking?.type === 'disabled' ? 'none' : nextEffort)
    return effort ? { reasoning: { effort }, include: ['reasoning.encrypted_content'] } : {}
  }

  // ---------- tools ----------

  const runHooks = async (input: HookInput): Promise<HookJSONOutput[]> => {
    const list = o.hooks?.[input.hook_event_name] ?? []
    const answers: HookJSONOutput[] = []
    for (const m of list)
      for (const h of m.hooks) {
        try {
          answers.push(await h(input, input.tool_use_id, { signal: step.signal }))
        } catch {
        }
      }
    return answers
  }

  const webSearch = async (input: Record<string, unknown>, signal: AbortSignal): Promise<{ blocks: ContentBlock[]; isError: boolean }> => {
    const q = String(input.query ?? '').trim()
    if (!q) return { blocks: [{ type: 'text', text: 'Give a query to search for.' }], isError: true }
    const allowed = Array.isArray(input.allowed_domains) ? (input.allowed_domains as string[]) : []
    const blocked = Array.isArray(input.blocked_domains) ? (input.blocked_domains as string[]) : []
    let text = ''
    const sources = new Map<string, string>()
    // A search only reads, so a stream that breaks is simply run again, from the start.
    for (let attempt = 0; ; attempt++) {
      text = ''
      sources.clear()
      try {
        await searchOnce()
        break
      } catch (e) {
        if (signal.aborted || attempt >= 3 || (e instanceof ApiError && !e.retryable)) throw e
        retried(attempt + 1, (e as Error)?.message ?? String(e))
        await sleep(backoff(attempt + 1, e instanceof ApiError ? e.retryAfter : null), signal)
      }
    }
    async function searchOnce() {
      for await (const e of streamResponse(
        {
          model,
          instructions: `Search the web and report what you find, concisely and factually, citing sources.${blocked.length ? ` Leave out results from: ${blocked.join(', ')}.` : ''}`,
          input: [{ role: 'user', content: [{ type: 'input_text', text: q }] }],
          tools: [{ type: 'web_search', ...(allowed.length ? { filters: { allowed_domains: allowed } } : {}) }],
          ...reasoning(true)
        },
        clientOptions(signal)
      )) {
        if (e.type === 'response.output_text.delta') text += String(e.delta ?? '')
        if (e.type === 'response.output_text.annotation.added') {
          const a = e.annotation as { type?: string; url?: string; title?: string }
          if (a?.type === 'url_citation' && a.url) sources.set(a.url, a.title ?? a.url)
        }
        if (e.type === 'response.completed') {
          for (const item of ((e.response as { output?: Item[] })?.output ?? []) as Item[])
            for (const part of (item.content as Array<{ annotations?: Array<{ type: string; url?: string; title?: string }> }>) ?? [])
              for (const a of part.annotations ?? []) if (a.type === 'url_citation' && a.url) sources.set(a.url, a.title ?? a.url)
        }
      }
    }
    const list = [...sources].map(([url, title]) => `- ${title}: ${url}`).join('\n')
    return { blocks: [{ type: 'text', text: `Web search results for "${q}":\n\n${text.trim()}${list ? `\n\nSources:\n${list}` : ''}` }], isError: false }
  }

  // Serialize prompts even for parallel reads. A second approval card would dismiss the first.
  let asked: Promise<unknown> = Promise.resolve()
  const askInTurn = <A>(f: () => Promise<A>): Promise<A> => {
    const next = asked.then(f, f)
    asked = next.catch(() => undefined)
    return next
  }

  const callTool = async (call: PlannedCall, skip?: string, liveDeadline?: number, draft?: BrowserDraft): Promise<CallOutcome> => {
    const finish = (blocks: ContentBlock[], isError: boolean, extra: Partial<CallOutcome> = {}): CallOutcome => ({
      block: { type: 'tool_result', tool_use_id: call.call_id, content: blocks, ...(isError ? { is_error: true } : {}), ...(skip ? { skipped: true } : {}) },
      item: { type: 'function_call_output', call_id: call.call_id, output: outputOf(blocks.length > 0 ? blocks : [{ type: 'text', text: '(no output)' }]) },
      stop: false,
      loaded: [],
      ...extra
    })
    if (skip) return finish([{ type: 'text', text: `Skipped without running. ${skip}` }], true)
    const def = call.def
    if (!def) return finish([{ type: 'text', text: `<tool_use_error>No such tool: ${call.name}. Load deferred tools with ToolSearch first.</tool_use_error>` }], true)
    const approval = approvalRequest(def.name)
    let input = call.input
    let approvalBoundary = false
    if (def.kind !== 'toolsearch' && o.canUseTool) {
      const ask = o.canUseTool
      const answer = await askInTurn(() => {
        const end = trace?.time('permissionMs')
        const result = ask(def.name, input, { signal: step.signal, toolUseID: call.call_id })
        return end ? result.finally(end) : result
      })
      if (answer.behavior === 'deny') {
        trace?.skip(step.signal.aborted || answer.interrupt ? 'stopped' : 'permission')
        return finish([{ type: 'text', text: answer.message }], true, answer.interrupt ? { stop: true } : {})
      }
      if (answer.updatedInput) input = answer.updatedInput
      approvalBoundary = liveDeadline != null && answer.approved === true
    }
    // A correction delivered while waiting for permission must reach the model
    // before this command is journaled or dispatched, even for the first step.
    if ((approval || ((def.server === 'computer' || def.server === 'browser') && !def.readOnly)) && !step.signal.aborted) {
      const steering = o.beforeDesktopAction?.()
      if (steering) {
        trace?.skip('steering')
        skip = 'The worker received new instructions.'
        return finish([{ type: 'text', text: `Skipped without running. ${skip}\n\n<system-reminder>\n${steering}\n</system-reminder>` }], true)
      }
    }
    // Permission may have waited on a human. Never start an expired plan.
    if (liveDeadline != null) {
      const remaining = Math.floor(liveDeadline - performance.now())
      if (remaining < 100) {
        skip = 'Plan deadline reached.'
        return finish([{ type: 'text', text: `Skipped without running. ${skip}` }], true)
      }
      const budget = input.timeout_ms ?? 3000
      if (!draft && typeof budget === 'number' && Number.isInteger(budget) && budget <= 5000 && remaining < budget)
        input = { ...input, timeout_ms: remaining }
    }
    // Only journal approved actions. If the write fails, the action must never start.
    if (!def.readOnly && writer && !step.signal.aborted) {
      record('tools', [], undefined, { running: [call.call_id] })
      await writer.flush()
    }
    if (step.signal.aborted) return finish([{ type: 'text', text: 'The user stopped the reply before this tool call ran.' }], true)
    trace?.tool(def.name)
    o.onToolStart?.(def.name)
    let blocks: ContentBlock[]
    let isError = false
    let response: unknown
    let replan = false
    let verified = false
    let loadedNow: ToolDef[] = []
    try {
      if (def.kind === 'toolsearch') {
        const q = String(input.query ?? '')
        const search = () => searchTools(
          allMcp().filter((t) => t.deferred),
          q,
          Number(input.max_results ?? 5) || 5
        )
        loadedNow = search()
        // Servers still connecting may hold the tool asked for: waited on briefly, and only when the
        // ones up don't have it, so one server that hangs doesn't hold up every search.
        if (!searchAnswered(q, loadedNow) && servers.some((s) => s.status === 'pending')) {
          await orAfter(Promise.all(servers.map((s) => s.ready)), SEARCH_WAIT_MS, null)
          loadedNow = search()
        }
        blocks = [{ type: 'text', text: searchAnswer(loadedNow, q) }]
        response = { matches: loadedNow.map((t) => t.name), query: q }
      } else if (def.kind === 'builtin') {
        const r = await BUILTINS[def.name]!.run(input, { cwd: o.cwd ?? process.cwd(), signal: step.signal, ...(o.trackProcess ? { track: o.trackProcess } : {}) })
        blocks = r.content
        isError = r.isError ?? false
        response = { content: r.content, isError }
      } else if (def.kind === 'websearch') {
        const r = await webSearch(input, step.signal)
        blocks = r.blocks
        isError = r.isError
        response = { content: blocks, isError }
      } else {
        const server = servers.find((s) => s.name === def.server)
        if (!server?.client) throw new Error(`${def.server} isn't connected.`)
        const r = await callMcp(server, def, input, draft)
        if (!server.external && (approval || server.name === 'computer' || server.name === 'browser')) {
          replan = approvalBoundary || r._meta?.['tomo/replan'] === true
          verified = r._meta?.['tomo/verified'] === true
        }
        blocks = blocksOfMcp(r)
        isError = r.isError === true
        response = r
      }
    } catch (e) {
      const interrupt = step.signal.aborted
      const error = interrupt ? 'The user stopped the reply while this tool ran.' : ((e as Error)?.message ?? String(e))
      const answers = interrupt
        ? []
        : await runHooks({
            hook_event_name: 'PostToolUseFailure',
            session_id: sessionId,
            tool_name: def.name,
            tool_input: toolLogInput(def.name, input),
            tool_use_id: call.call_id,
            error,
            is_interrupt: interrupt
          })
      return applyHooks(finish([{ type: 'text', text: `<tool_use_error>${error}</tool_use_error>` }], true), answers)
    }
    const answers = await runHooks({
      hook_event_name: 'PostToolUse',
      session_id: sessionId,
      tool_name: def.name,
      tool_input: toolLogInput(def.name, input),
      tool_use_id: call.call_id,
      tool_response: response
    })
    return applyHooks(finish(blocks, isError, { loaded: loadedNow, replan, verified }), answers)
  }

  // Reconnect before a call if needed. Once sent, only read-only calls are safe to retry.
  const callMcp = async (server: Server, def: ToolDef, input: Record<string, unknown>, draft?: BrowserDraft): Promise<CallToolResult> => {
    const meta = draft && !server.external ? { _meta: { 'tomo/draft': draft } } : {}
    const once = () => server.client!.callTool({ name: def.mcpName!, arguments: input, ...meta }, undefined, { signal: step.signal, timeout: server.timeout, resetTimeoutOnProgress: true }) as Promise<CallToolResult>
    const reconnect = () => within(server.reconnect!(), CONNECT_TIMEOUT_MS, `Reconnecting to ${server.name}`)
    if (server.external && server.lost && server.reconnect) await reconnect()
    try {
      return await once()
    } catch (e) {
      if (step.signal.aborted || !server.external || !server.reconnect || !connectionLost(e)) throw e
      // Never sent (the connection was already gone): safe to send again whatever the tool does.
      const sent = !/not connected/i.test((e as Error)?.message ?? '')
      if (sent && !def.readOnly) throw new Error(`${server.name} disconnected during this call, so it may or may not have taken effect. Check before running it again.`)
      await reconnect()
      return await once()
    }
  }

  const applyHooks = (r: CallOutcome, answers: HookJSONOutput[]): CallOutcome => {
    const context = answers.map((a) => a.hookSpecificOutput?.additionalContext?.trim()).filter(Boolean)
    const stop = answers.find((a) => a.continue === false)
    if (context.length > 0) {
      const note = `<system-reminder>\n${context.join('\n\n')}\n</system-reminder>`
      const output = r.item.output
      r.item = { ...r.item, output: typeof output === 'string' ? `${output}\n\n${note}` : [...(output as Item[]), { type: 'input_text', text: note }] }
    }
    if (stop) return { ...r, stop: true, ...(stop.stopReason ? { stopReason: stop.stopReason } : {}) }
    if (answers.some((a) => a.replan)) return { ...r, replan: true }
    return r
  }

  // ---------- one model call ----------

  // Remember how far we shortened history so subsequent calls also fit the context window.
  let fitShare = 1
  const fitted = () => {
    const items = inputOf(chain)
    return fitShare < 1 ? (newestTurns(items, fitShare) ?? items) : items
  }
  const tooLong = (e: unknown) => e instanceof ApiError && (e.code === 'context_length_exceeded' || /context[ _](length|window)/i.test(e.message))

  interface CallResult {
    items: Item[]
    text: string
    calls: PlannedCall[]
    usage: CallUsage
    incomplete: string | null
    id: string
  }

  let onModelRequest = o.onModelRequest
  const modelCall = async (turns: number): Promise<CallResult> => {
    const mainReasoning = reasoning()
    trace?.model(model, mainReasoning.reasoning?.effort ?? null)
    const tools = toolsNow()
    const byApiName = new Map(tools.map((t) => [apiName(t.name), t]))
    const body: Record<string, unknown> = {
      model,
      input: fitted(),
      ...(o.systemPrompt?.prompt ? { instructions: o.systemPrompt.prompt } : {}),
      ...(tools.length > 0 ? { tools: tools.map(apiTool), tool_choice: 'auto', parallel_tool_calls: true } : {}),
      ...mainReasoning,
      prompt_cache_key: sessionId,
      // Past the context window, the oldest turns are dropped instead of the call failing. A ChatGPT
      // sign-in refuses this parameter with a 400, so it is only sent with an API key.
      ...(o.credentials?.kind === 'chatgpt' ? {} : { truncation: 'auto' })
    }
    const items: Item[] = []
    let text = ''
    let usage = zeroUsage()
    let incomplete: string | null = null
    let id: string = randomUUID()
    let block = -1
    let shown = ''
    // Buffer the start of a continuation until we can exclude text the user already saw.
    let tail = ''
    let checking = false
    let pending = ''
    let resumedBlock = false
    let shortened = false
    let switchedToHttp = false
    // The client retries a request that fails before its stream opens. A stream that breaks after
    // opening is tried again here: from scratch before any text was shown, as a continuation after.
    for (let attempt = 0; ; attempt++) {
      let opened = false
      const take = attempt || socket ? undefined : turns === 1 ? initial?.take : o.feedbackObservation
      let discard: (() => void) | undefined
      try {
        const client: ClientOptions = {
          ...clientOptions(step.signal),
          timing: trace,
          initialInput: take && (async () => {
            const view = await take()
            if (typeof view === 'object') discard = view.discard
            return view
          }),
          onRetry: (n, reason) => { discard?.(); discard = undefined; retried(n, reason) },
          onOpen: () => { opened = true; connected() },
          onRequest: () => {
            onModelRequest?.(model, mainReasoning.reasoning?.effort ?? null)
            onModelRequest = undefined
          }
        }
        if (socket) await socket.request(body, client, handleEvent, kind => trace?.transport(kind))
        else {
          trace?.transport(switchedToHttp ? 'fallback' : 'http')
          for await (const e of streamResponse(body, client)) handleEvent(e)
        }
        // A continuation that only repeated what was shown has nothing new to add.
        checking = false
        pending = ''
        break
      } catch (err) {
        discard?.()
        // No tool runs until the whole response has completed and passed the
        // call-ID checks below. Discard partial plans, retaining the journal.
        const fallback = err instanceof SocketUnavailable
        if (socket) {
          socket.close()
          socket = undefined
          switchedToHttp = true
        }
        const shorter = !step.signal.aborted && !shortened && !shown && tooLong(err) && newestTurns(inputOf(chain), fitShare / 2)
        if (shorter) {
          shortened = true
          fitShare /= 2
          items.length = 0
          block = -1
          body.input = shorter
          retried(attempt + 1, (err as Error).message)
          continue
        }
        if (step.signal.aborted || (!opened && !fallback) || attempt >= MAX_STREAM_RETRIES) throw err
        // A dropped connection mid-stream may surface as a plain error rather than an ApiError.
        if (err instanceof ApiError && !err.retryable) throw err
        items.length = 0
        if (shown) {
          tail = shown
          checking = true
          pending = ''
          resumedBlock = false
          body.input = [...fitted(), assistantText(tail), { type: 'message', role: 'developer', content: [{ type: 'input_text', text: CONTINUE_NOTE }] }]
        } else block = -1
        retried(attempt + 1, (err as Error)?.message ?? String(err))
        if (!fallback) await sleep(backoff(attempt + 1, err instanceof ApiError ? err.retryAfter : null), step.signal)
      }
    }
    function showDelta(delta: string) {
      if (!delta) return
      shown += delta
      if (o.includePartialMessages) streamEvent({ type: 'content_block_delta', index: Math.max(0, block), delta: { type: 'text_delta', text: delta } })
    }
    function handleEvent(e: ResponseEvent) {
      trace?.milestone('firstEventMs')
      if (trace && e.delta && (e.type === 'response.output_text.delta' || e.type === 'response.function_call_arguments.delta' ||
        e.type === 'response.reasoning_text.delta' || e.type === 'response.reasoning_summary_text.delta')) trace.token()
      if (e.type === 'response.created') id = String((e.response as { id?: string })?.id ?? id)
      else if (e.type === 'response.content_part.added' && (e.part as { type?: string })?.type === 'output_text') {
        // The first text of a continuation carries on the block already shown.
        if (tail && !resumedBlock) return void (resumedBlock = true)
        if (!o.includePartialMessages) return
        block++
        streamEvent({ type: 'content_block_start', index: block, content_block: { type: 'text', text: '' } })
      } else if (e.type === 'response.output_text.delta') {
        const delta = String(e.delta ?? '')
        if (!delta) return
        if (!checking) return showDelta(delta)
        pending += delta
        if (pending.length < tail.length && tail.startsWith(pending)) return
        checking = false
        showDelta(pending.startsWith(tail) ? pending.slice(tail.length) : pending)
        pending = ''
      } else if (e.type === 'response.output_item.done') {
        items.push(e.item as Item)
      } else if (e.type === 'response.completed' || e.type === 'response.incomplete') {
        const r = e.response as { output?: Item[]; usage?: Record<string, unknown>; incomplete_details?: { reason?: string } }
        // The final list is authoritative; the per-item events are a fallback.
        if (Array.isArray(r?.output) && r.output.length > 0) items.splice(0, items.length, ...r.output)
        trace?.milestone('completedMs')
        trace?.usage(r?.usage)
        usage = usageOf(r?.usage)
        if (e.type === 'response.incomplete') incomplete = r?.incomplete_details?.reason ?? 'incomplete'
      }
    }
    // A continued reply is one message: what was shown before the drop, then what came after it.
    if (tail) {
      const first = items.findIndex((i) => i.type === 'message')
      if (first < 0) items.unshift(assistantText(tail))
      else {
        const parts = (items[first]!.content as Array<{ type: string; text?: string }>) ?? []
        const p = parts.findIndex((c) => c.type === 'output_text')
        const said = p >= 0 ? (parts[p]!.text ?? '') : ''
        const rest = said.startsWith(tail) ? said.slice(tail.length) : tail.startsWith(said) ? '' : said
        const content = p >= 0 ? parts.map((c, n) => (n === p ? { ...c, text: tail + rest } : c)) : [{ type: 'output_text', text: tail, annotations: [] }, ...parts]
        items[first] = { ...items[first]!, content }
      }
    }
    // Items go back as the API sent them, less what it won't take as input.
    // Validate the whole batch before recording or dispatching any part. Coalesce an
    // identical duplicated stream item, but never guess between conflicting actions.
    const batch = new Map<string, Item>()
    const kept = items.filter((i) => {
      if (i.type !== 'function_call') return i.type === 'message' || i.type === 'reasoning'
      const id = i.call_id
      if (typeof id !== 'string' || !id.trim() || seenCalls.has(id))
        throw new Error('The model returned a missing or reused tool call ID. No actions from this batch were run.')
      if (typeof i.name !== 'string' || !i.name.trim())
        throw new Error('The model returned an invalid tool name. No actions from this batch were run.')
      const prior = batch.get(id)
      if (prior) {
        if (prior.name === i.name && prior.arguments === i.arguments) return false
        throw new Error('The model returned conflicting actions for one tool call. No actions from this batch were run.')
      }
      batch.set(id, i)
      return true
    })
    const calls = kept
      .filter((i) => i.type === 'function_call')
      .map((i) => {
        const def = byApiName.get(String(i.name)) ?? tools.find((t) => t.name === i.name) ?? allMcp().find((t) => apiName(t.name) === i.name)
        const name = def?.name ?? String(i.name)
        const input = parseArgs(i.arguments)
        // The provider's items become both the journal and the next request.
        // Retain the original arguments only on the in-memory dispatch plan.
        const logged = toolLogInput(name, input)
        if (logged !== input) i.arguments = JSON.stringify(logged)
        return {
          call_id: String(i.call_id),
          name,
          input,
          def: def && (!def.deferred || loaded.has(def.name)) ? def : undefined
        }
      })
    for (const i of kept)
      if (i.type === 'message')
        for (const p of (i.content as Array<{ type: string; text?: string }>) ?? []) if (p.type === 'output_text') text += (text ? '\n\n' : '') + (p.text ?? '')
    cost += costOf(model, { uncached: usage.input_tokens, cached: usage.cache_read_input_tokens, output: usage.output_tokens })
    if (o.onPromptSample && !calls.length && !incomplete && text.trim() && o.credentials) {
      const { credentials, baseURL, fetch, clientApp } = o
      o.onPromptSample(predictNext({ credentials, baseURL, fetch, clientApp }, body, model, kept, supportedEffort(levels, 'low')))
    }
    trace?.plan(calls.filter(desktopAction).length, calls.filter(browserAction).length)
    return { items: kept, text, calls, usage, incomplete, id }
  }

  // ---------- the turn loop ----------

  const started = Date.now()
  const result = (r: Partial<SDKResultMessage> & Pick<SDKResultMessage, 'subtype' | 'is_error' | 'result'>, turns: number, usage: CallUsage): SDKResultMessage => ({
    type: 'result',
    errors: [],
    num_turns: turns,
    total_cost_usd: cost,
    ...(!priceOf(model) ? { unpriced: true } : {}),
    usage,
    duration_ms: Date.now() - started,
    uuid: randomUUID(),
    session_id: sessionId,
    ...r
  })

  const runTurn = async (user: SDKUserMessage) => {
    const usage = zeroUsage()
    let turns = 0
    let lastText = ''
    const finish = (r: Parameters<typeof result>[0]) => out.push(result(r, turns, usage))
    const interruptedEnd = () => finish({ subtype: 'error_during_execution', is_error: true, result: '', errors: ['The reply was interrupted.'] })
    const failedCall = async (message: string, error: SDKAssistantMessageError) => {
      const uuid = record('assistant', [], undefined, { error: message }).uuid
      await writer?.flush()
      out.push({
        type: 'assistant',
        message: { id: randomUUID(), role: 'assistant', model, content: [{ type: 'text', text: message }] },
        error,
        parent_tool_use_id: null,
        uuid,
        session_id: sessionId
      })
      finish({ subtype: 'success', is_error: true, result: message })
    }
    const asked = [{ type: 'message', role: 'user', content: userParts(user.message.content) }]
    // The same message sent again after its model call failed (Continue after an error, again and
    // again): the failed try is left out, so the model doesn't get the message once per try.
    while (chain.length >= 2) {
      const [u, failed] = chain.slice(-2) as [Entry, Entry]
      if (!(failed.error !== undefined && failed.items.length === 0 && u.kind === 'user' && JSON.stringify(u.items) === JSON.stringify(asked))) break
      chain.splice(-2)
      parent = chain.at(-1)?.uuid ?? null
    }
    record('user', asked, user.uuid)
    const ready = trace?.waitForTools()
    if (servers.some((s) => s.status === 'pending')) await orAfter(Promise.all(servers.map((s) => s.ready)), FIRST_CALL_WAIT_MS, null)
    ready?.()
    for (;;) {
      if (o.maxTurns !== undefined && turns >= o.maxTurns) {
        finish({ subtype: 'error_max_turns', is_error: true, result: '', errors: [`Reached the maximum number of turns (${o.maxTurns})`] })
        return
      }
      turns++
      let call: CallResult
      try {
        call = await modelCall(turns)
      } catch (e) {
        if (userAbort.signal.aborted) throw abortError()
        if (interrupted) return interruptedEnd()
        return await failedCall((e as Error)?.message ?? String(e), e instanceof ApiError ? e.kind : 'unknown')
      }
      addUsage(usage, call.usage)
      const content: Array<{ type: 'text'; text: string } | ToolUseBlock> = []
      if (call.text) content.push({ type: 'text', text: call.text })
      for (const c of call.calls) content.push({ type: 'tool_use', id: c.call_id, name: c.name, input: toolLogInput(c.name, c.input) })
      for (const c of call.calls) seenCalls.add(c.call_id)
      const a = record('assistant', call.items)
      await writer?.flush()
      out.push({ type: 'assistant', message: { id: call.id, role: 'assistant', model, content, usage: call.usage }, parent_tool_use_id: null, uuid: a.uuid, session_id: sessionId })
      if (call.text) lastText = call.text
      if (call.incomplete === 'max_output_tokens') return await failedCall("The reply hit the model's output limit.", 'max_output_tokens')
      if (call.incomplete) return await failedCall(`The model stopped early (${call.incomplete}).`, 'unknown')
      if (call.calls.length === 0) return finish({ subtype: 'success', is_error: false, result: lastText })
      if (interrupted) return interruptedEnd()
      // Save parallel results as they finish so a crash loses only unfinished work.
      const outcomes: CallOutcome[] = []
      let last: Entry | null = null
      const save = (r: CallOutcome) => {
        for (const t of r.loaded) loaded.add(t.name)
        last = record('tools', [r.item], undefined, r.block.is_error ? { failed: [r.block.tool_use_id] } : {})
        return r
      }
      if (call.calls.every((c) => c.def?.readOnly && !approvalRequest(c.name))) {
        outcomes.push(...(await Promise.all(call.calls.map((c) => callTool(c).then(save)))))
      } else {
        const batch = desktopBatch(call.calls)
        let stopped = false
        for (const c of call.calls) {
          const skip = stopped ? 'The reply stopped before this step.' : batch?.before(c)
          const browser = browserAction(c)
          const action = browser || desktopAction(c) ? trace : undefined
          const endAction = action?.beginAction(browser ? 'browser' : 'desktop')
          if (skip && batch) action?.skip(stopped ? 'stopped' : batch.reason)
          else if (!c.def) action?.skip('unavailable')
          const outcome = save(await callTool(c, skip, batch?.deadline, batch?.draft(c)))
          endAction?.()
          action?.skip(step.signal.aborted ? 'stopped' : 'guard')
          outcomes.push(outcome)
          if (outcome.stop || step.signal.aborted) {
            if (!batch) break
            stopped = true
          }
          if (!skip) batch?.after(c, { failed: outcome.block.is_error, replan: outcome.replan, verified: outcome.verified })
        }
      }
      if (userAbort.signal.aborted) throw abortError()
      // The form trials support trying Low after local confirmation. Keep
      // planning at the normal level and recover within the user's preference.
      if (adaptive && o.adaptiveCeiling) {
        const recovery = outcomes.some(r => r.block.is_error || r.block.skipped || r.replan)
        const verified = outcomes.length > 0 && outcomes.every(r => r.verified)
        nextEffort = recovery ? lowerEffort(o.adaptiveCeiling, 'high')
          : verified ? lowerEffort(initialEffort, 'low') : initialEffort
      }
      const u = last ?? record('tools', [])
      await writer?.flush()
      out.push({ type: 'user', message: { role: 'user', content: outcomes.map((r) => r.block) }, parent_tool_use_id: null, uuid: u.uuid, session_id: sessionId })
      if (interrupted) return interruptedEnd()
      const stop = outcomes.find((r) => r.stop)
      if (stop) return finish({ subtype: 'success', is_error: false, result: stop.stopReason ?? lastText })
    }
  }

  const main = async () => {
    try {
      if (setupError) throw setupError
      // The pilot uses HTTP. Never put temporary context into socket continuation state.
      if (!socket && o.initialObservation && !step.signal.aborted && !userAbort.signal.aborted)
        initial = startObservation(o.initialObservation, step.signal, trace)
      if (o.loadEfforts && !step.signal.aborted) {
        // The catalog request is shared. Stop this worker without cancelling another worker's lookup.
        const stopped = Promise.withResolvers<undefined>()
        const stopWaiting = () => stopped.resolve(undefined)
        step.signal.addEventListener('abort', stopWaiting, { once: true })
        try {
          levels = modelEfforts(model, await Promise.race([o.loadEfforts(), stopped.promise]))
        } finally {
          step.signal.removeEventListener('abort', stopWaiting)
        }
      }
      out.push({
        type: 'system',
        subtype: 'init',
        tools: [...builtins.map((t) => t.name), ...(offered.has('WebSearch') ? ['WebSearch'] : []), ...(toolSearch ? [TOOL_SEARCH] : [])],
        mcp_servers: servers.map((s) => ({ name: s.name, status: s.status })),
        model,
        session_id: sessionId,
        uuid: randomUUID()
      })
      for await (const user of prompt) {
        if (userAbort.signal.aborted) throw abortError()
        await runTurn(user)
        await writer?.flush()
        if (interrupted) break
      }
      await writer?.flush()
      out.end()
    } catch (e) {
      await writer?.flush().catch(() => undefined)
      out.end(userAbort.signal.aborted ? abortError() : (e as Error))
    } finally {
      await shutdown()
    }
  }

  let shut: Promise<void> | null = null
  const shutdown = () =>
    (shut ??= (async () => {
      closed = true
      initial?.close()
      socket?.close()
      userAbort.signal.removeEventListener('abort', onAbort)
      await Promise.allSettled(servers.map((s) => s.ready.then(() => s.close())))
    })())

  void main()

  const iterator: AsyncGenerator<SDKMessage, void> = {
    next: () => out.next() as Promise<IteratorResult<SDKMessage, void>>,
    return: async () => {
      close()
      return { value: undefined, done: true }
    },
    throw: async (e) => {
      close()
      throw e
    },
    [Symbol.asyncIterator]() {
      return this
    },
    [Symbol.asyncDispose]: async () => close()
  } as AsyncGenerator<SDKMessage, void>

  const close = () => {
    if (!closed) {
      userAbort.abort()
      out.end()
    }
    void shutdown()
  }

  return Object.assign(iterator, {
    interrupt: async () => {
      interrupted = true
      step.abort()
    },
    mcpServerStatus: async (): Promise<McpServerStatus[]> =>
      servers.map((s) => ({
        name: s.name,
        status: s.status,
        ...(s.error ? { error: s.error } : {}),
        ...(s.serverInfo ? { serverInfo: s.serverInfo } : {}),
        ...(s.status === 'connected' ? { tools: s.listed } : {})
      })),
    close
  }) as Query
}
