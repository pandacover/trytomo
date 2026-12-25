// Keep full replay history for HTTP and for restarting a WebSocket continuation.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { TimedOut, orAfter, within } from '../../bounded'
import { fieldHistory, minimalHistory, receipt, validDecisionItem } from './minimal'
import { decisionSummary, toolLogInput } from './toolLog'
import { approvalRequest, desktopBatch, type PlannedCall } from './batch'
import { ApiError, abortError, backoff, createResponseStream, Superseded, waitForRetry, streamResponse, type ClientOptions, type ResponseEvent } from './client'
import { compactDesktopContext, createDesktopImageOptimizer, EARLIER_OBSERVATION } from './desktopContext'
import { refreshDecision } from './steering'
import { SEARCH_HINT, lazyValidator } from './mcp'
import { costOf, priceOf } from './pricing'
import { modelEfforts, supportedEffort } from '@shared/models'
import { chainOf, hasImage, inputOf, newestTurns, readEntries, sessionFile, SessionWriter, type Entry, type Item } from './sessions'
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
  PreparedSteer,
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
    const cost = callCost(model, usageOf(r.usage))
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
const CONNECT_TIMEOUT_MS = 30_000
const FIRST_CALL_WAIT_MS = 5_000
const SEARCH_WAIT_MS = 3_000
const TOOL_TIMEOUT_MS = 24 * 60 * 60 * 1000
const MAX_STREAM_RETRIES = 5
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
    const info = client.getServerVersion()
    if (info) s.serverInfo = { name: info.name, version: info.version }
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
      strictInput: config.type === 'sdk' ? config.strictInputs?.get(t.name) : undefined,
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

const inputParts = (content: SDKUserMessage['message']['content'], source: 'user' | 'tool'): Item[] => {
  if (typeof content === 'string') return [{ type: 'input_text', text: content }]
  return content.flatMap((b): Item[] => {
    if (b.type === 'text') return [{ type: 'input_text', text: b.text }]
    if (b.type === 'image') return [{ type: 'input_image', image_url: dataUrl(b.source.media_type, b.source.data), detail: 'auto' }]
    if (b.type === 'document') {
      let filename = b.title ?? 'document.pdf'
      if (source === 'user') filename = b.title ? `${b.title.replace(/\.pdf$/i, '')}.pdf` : 'document.pdf'
      return [{ type: 'input_file', filename, file_data: dataUrl('application/pdf', b.source.data) }]
    }
    if (b.type === 'tool_result') return [{ type: 'input_text', text: typeof b.content === 'string' ? b.content : textOf(b.content) }]
    return []
  })
}

const userMessage = (content: SDKUserMessage['message']['content']): Item =>
  ({ type: 'message', role: 'user', content: inputParts(content, 'user') })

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
const outputOf = (blocks: ContentBlock[]): string | Item[] =>
  blocks.every((b) => b.type === 'text') ? textOf(blocks) : inputParts(blocks, 'tool')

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

const callCost = (model: string, usage: CallUsage) =>
  costOf(model, { uncached: usage.input_tokens, cached: usage.cache_read_input_tokens, output: usage.output_tokens })

const addUsage = (a: CallUsage, b: CallUsage) => {
  a.input_tokens += b.input_tokens
  a.cache_read_input_tokens += b.cache_read_input_tokens
  a.output_tokens += b.output_tokens
  a.output_tokens_details = { thinking_tokens: (a.output_tokens_details?.thinking_tokens ?? 0) + (b.output_tokens_details?.thinking_tokens ?? 0) }
}

const usageOf = (u?: Record<string, unknown>): CallUsage => {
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

// Provider totals include cached input. The SDK subtracts it and fills missing
// counters with zero, so preserve the distinction at the transport boundary.
function reportedUsage(raw?: Record<string, unknown>) {
  const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null
  const inputTokens = count(raw?.input_tokens)
  const outputTokens = count(raw?.output_tokens)
  if (inputTokens === null || outputTokens === null) return null
  return {
    inputTokens, outputTokens,
    cachedTokens: count((raw?.input_tokens_details as Item)?.cached_tokens),
    reasoningTokens: count((raw?.output_tokens_details as Item)?.reasoning_tokens)
  }
}

const toolArgs = (raw: unknown, def?: ToolDef) => {
  const args = parseArgs(raw)
  return def?.strictInput ? def.strictInput.decode(args) : args
}

function pairing(items: Item[], tools: ReadonlyMap<string, ToolDef>) {
  const calls = items.filter(i => i?.type === 'function_call')
  if (calls[0]?.name === 'mcp__plan__update_plan') {
    if (calls.length === 1) {
      try {
        const proposal = toolArgs(calls[0].arguments, tools.get(calls[0].name))
        if (Object.hasOwn(proposal, 'computer')) return 'plan-action'
        if (Object.hasOwn(proposal, 'reply')) return 'plan-reply'
      } catch { return 'other' }
      return 'plan-only'
    }
    if (calls.length === 2 && calls[1]?.name === 'mcp__computer__computer') return 'plan-action'
  }
  return 'other'
}

interface CallOutcome {
  block: ToolResultBlock & { content: ContentBlock[] }
  denied?: boolean
  item: Item
  stop: boolean
  stopReason?: string
  replan?: boolean
  verified?: boolean
  skippedInputs?: boolean
  loaded: ToolDef[]
}

export const query = ({ prompt, options: o }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }): Query => {
  const out = new Channel<SDKMessage>()
  const minimal = o.steering?.minimal === true
  const concurrent = o.steering?.concurrent === true
  const bufferReply = minimal || concurrent || !!o.steering?.prepareSteer
  let nextField: Item | undefined
  let unsent: PreparedSteer | undefined
  const userAbort = o.abortController ?? new AbortController()
  /** Aborted by interrupt() (the reply ends with its work kept) or by the user's abort. */
  const step = new AbortController()
  let interrupted = false
  let closed = false
  const onAbort = () => step.abort()
  userAbort.signal.addEventListener('abort', onAbort)

  const connection = o.websocket ? o.prewarmed?.take(o) ?? createResponseStream() : undefined
  const stream = connection?.stream ?? streamResponse
  const model = o.model ?? 'gpt-6.2-sol'
  const toolSearch = o.tools?.includes(TOOL_SEARCH) ?? false
  const persist = o.persistSession !== false
  const optimizeImages = minimal && !persist ? createDesktopImageOptimizer() : undefined
  if (optimizeImages) step.signal.addEventListener('abort', optimizeImages.close, { once: true })
  const sessionsDir = o.sessionsDir ?? null

  let chain: Entry[] = []
  let cost = 0
  const fromFile = o.resume && sessionsDir ? readEntries(sessionFile(sessionsDir, o.resume)) : []
  let setupError: Error | null = null
  try {
    if (o.resume && sessionsDir) {
      if (fromFile.length === 0) throw Object.assign(new Error(`No conversation found with session ID: ${o.resume}`), { code: 'no_session' })
      chain = chainOf(fromFile, o.resumeSessionAt)
      cost = fromFile.reduce((m, e) => Math.max(m, e.cost), 0)
    }
  } catch (e) {
    setupError = e as Error
  }
  const sessionId = o.resume && !o.forkSession ? o.resume : (o.sessionId ?? randomUUID())
  const writer = persist && sessionsDir ? SessionWriter.create(sessionsDir, sessionId) : null
  // A fork starts as a copy of the chain it continues.
  if (writer && o.resume && o.forkSession && chain.length > 0) writer.write(chain)
  const loaded = new Set(chain.flatMap((e) => e.loaded ?? []))
  // The journal identifies a tool execution by call_id, including across Continue.
  // Distinct ids with identical arguments can be intentional (e.g. pressing Tab twice).
  const seenCalls = new Set<string>()
  for (const e of chain) for (const i of e.items)
    if (i.type === 'function_call' && typeof i.call_id === 'string') seenCalls.add(i.call_id)
  const record = (kind: Entry['kind'], items: Item[], uuid: string = randomUUID(), extra: Pick<Entry, 'error' | 'failed' | 'running'> = {}) => {
    const e: Entry = {
      uuid, parentUuid: chain.at(-1)?.uuid ?? null, kind, items, cost, ...extra,
      ...(loaded.size > 0 ? { loaded: [...loaded] } : {}), at: new Date().toISOString()
    }
    chain.push(e)
    writer?.write([e])
    return e
  }

  function recordRefresh(content: ContentBlock[]) {
    // A full snapshot supersedes the prior task history. Retain distinct
    // earlier pixels and the intervening calls and receipts for reconciliation.
    if (!persist) {
      chain = chain.slice(chain.findLastIndex(entry => entry.kind === 'user'))
      const entry = chain[0]
      const previous = entry?.items[0]
      const lastView = Array.isArray(previous?.content) && previous.content.findLast(part => part.type === 'input_image')
      if (o.steering?.prepareSteer && entry && previous && lastView) {
        // A snapshot can start with recalled images. Only its final image
        // was current. The new snapshot owns any still-requested references.
        const content = [{ type: 'input_text', text: EARLIER_OBSERVATION }, lastView]
        chain[0] = { ...entry, items: [{ ...previous, content }] }
      }
    }
    record('user', [userMessage(content)])
  }

  const servers = Object.entries(o.mcpServers ?? {}).map(([name, config]) => connectServer(name, config, toolSearch, CONNECT_TIMEOUT_MS))

  const allMcp = () => servers.flatMap((s) => (s.status === 'connected' ? s.tools : []))
  const toolsNow = () => {
    const mcp = allMcp()
    const visible: ToolDef[] = []
    if (toolSearch) visible.push(toolSearchDef(mcp.filter((t) => t.deferred)))
    visible.push(...mcp.filter((t) => !t.deferred || loaded.has(t.name)))
    return visible
  }

  let reconnecting = false
  const retried = (attempt: number, error: string, reason: 'http' | 'refresh' | 'fallback' | 'stream' | 'context') => {
    o.onDiagnostic?.({ event: 'model.retry', attempt, reason: o.steering ? reason : error })
    reconnecting = true
    out.push({ type: 'system', subtype: 'api_retry', attempt, error: minimal ? reason : error, session_id: sessionId, uuid: randomUUID() })
  }
  const streamEvent = (event: SDKStreamEvent['event']) => out.push({ type: 'stream_event', event, parent_tool_use_id: null, uuid: randomUUID(), session_id: sessionId })

  let levels = modelEfforts(model, o.supportedEfforts)
  const reasoning = () => {
    const effort = supportedEffort(levels, o.thinking?.type === 'disabled' ? 'none' : o.effort ?? 'medium')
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

  // Serialize prompts even for parallel reads. A second approval card would dismiss the first.
  let asked: Promise<unknown> = Promise.resolve()
  const askInTurn = <A>(f: () => Promise<A>): Promise<A> => {
    const next = asked.then(f)
    asked = next.catch(() => undefined)
    return next
  }

  const callTool = async (call: PlannedCall, skip?: string, liveDeadline?: number): Promise<CallOutcome> => {
    const finish = (blocks: ContentBlock[], isError: boolean, extra: Partial<CallOutcome> = {}): CallOutcome => ({
      block: { type: 'tool_result', tool_use_id: call.call_id, content: blocks, ...(isError ? { is_error: true } : {}), ...(skip ? { skipped: true } : {}) },
      item: { type: 'function_call_output', call_id: call.providerCallId ?? call.call_id, output: outputOf(blocks.length > 0 ? blocks : [{ type: 'text', text: '(no output)' }]) },
      stop: false,
      loaded: [],
      ...extra
    })
    const obsolete = () => {
      skip = 'The decision was superseded. Reconcile before continuing.'
      return finish([{ type: 'text', text: `Skipped without running. ${skip}` }], true)
    }
    if (o.steering?.changed() || step.signal.aborted) return obsolete()
    if (skip) return finish([{ type: 'text', text: `Skipped without running. ${skip}` }], true)
    const def = call.def
    if (!def && minimal) return finish([{ type: 'text', text: 'Unavailable tool. Choose one of the supplied tools.' }], true)
    if (!def) return finish([{ type: 'text', text: `<tool_use_error>No such tool: ${call.name}. Load deferred tools with ToolSearch first.</tool_use_error>` }], true)
    const approval = approvalRequest(def.name)
    let input = call.input
    let approvalBoundary = false
    if (def.kind !== 'toolsearch' && o.canUseTool) {
      const ask = o.canUseTool
      const answer = await askInTurn(() => step.signal.aborted || o.steering?.changed()
        ? Promise.resolve(null)
        : ask(def.name, input, { signal: step.signal, toolUseID: call.call_id }))
      if (!answer || step.signal.aborted || o.steering?.changed()) return obsolete()
      if (answer.behavior === 'deny') {
        return finish([{ type: 'text', text: answer.message }], true, { denied: true, stop: !!answer.interrupt })
      }
      if (answer.updatedInput) input = answer.updatedInput
      approvalBoundary = liveDeadline != null && answer.approved === true
    }
    // A correction delivered while waiting for permission must reach the model
    // before this command is journaled or dispatched, even for the first step.
    if ((approval || ((def.server === 'computer' || def.server === 'browser') && !def.readOnly)) && !step.signal.aborted) {
      const steering = o.beforeDesktopAction?.()
      if (steering) {
        skip = 'The worker received new instructions.'
        return finish([{ type: 'text', text: `Skipped without running. ${skip}\n\n<system-reminder>\n${steering}\n</system-reminder>` }], true)
      }
    }
    // Permission may have waited on a human. Never start an expired plan.
    if (liveDeadline != null) {
      const remaining = Math.floor(liveDeadline - performance.now())
      if (remaining < 100) {
        skip = 'Named plan deadline reached.'
        return finish([{ type: 'text', text: `Skipped without running. ${skip}` }], true)
      }
      const budget = input.timeout_ms ?? 3000
      if (typeof budget === 'number' && Number.isInteger(budget) && budget <= 5000 && remaining < budget)
        input = { ...input, timeout_ms: remaining }
    }
    if (o.steering?.changed()) return obsolete()
    // Only journal approved actions. If the write fails, the action must never start.
    if (!def.readOnly && writer && !step.signal.aborted) {
      record('tools', [], undefined, { running: [call.call_id] })
      await writer.flush()
    }
    if (step.signal.aborted) return finish([{ type: 'text', text: 'The user stopped the reply before this tool call ran.' }], true)
    if (o.steering?.changed()) return obsolete()
    o.onDiagnostic?.({ event: 'tool.start', name: def.name, callId: call.call_id })
    o.onToolStart?.(def.name)
    if (step.signal.aborted || o.steering?.changed()) return obsolete()
    let blocks: ContentBlock[]
    let isError = false
    let response: unknown
    let replan = false
    let verified = false
    let skippedInputs = false
    const hookFields = () => ({
      session_id: sessionId,
      tool_name: def.name,
      tool_input: minimal ? {} : toolLogInput(def.name, input, !!o.steering),
      tool_use_id: call.call_id
    })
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
      } else {
        const server = servers.find((s) => s.name === def.server)
        if (!server?.client) throw new Error(`${def.server} isn't connected.`)
        const r = await callMcp(server, def, input)
        if (!server.external && (approval || server.name === 'computer' || server.name === 'browser')) {
          replan = approvalBoundary || r._meta?.['tomo/replan'] === true
          verified = r._meta?.['tomo/verified'] === true
          skippedInputs = r._meta?.['tomo/skipped'] === true
        }
        blocks = blocksOfMcp(r)
        isError = r.isError === true
        if (minimal && isError && blocks.some(b => b.type === 'text' && b.text.startsWith('MCP error')))
          blocks = [{ type: 'text', text: 'Tool rejected the request. Check the required arguments.' }]
        response = r
      }
    } catch (e) {
      const interrupt = step.signal.aborted
      const error = interrupt ? 'The user stopped the reply while this tool ran.'
        : minimal ? 'Tool failed. Check for partial changes before continuing.' : ((e as Error)?.message ?? String(e))
      const answers = interrupt
        ? []
        : await runHooks({ ...hookFields(), hook_event_name: 'PostToolUseFailure', error, is_interrupt: interrupt })
      return applyHooks(finish([{ type: 'text', text: `<tool_use_error>${error}</tool_use_error>` }], true), answers)
    }
    const answers = await runHooks({ ...hookFields(), hook_event_name: 'PostToolUse', tool_response: response })
    return applyHooks(finish(blocks, isError, { loaded: loadedNow, replan, verified, skippedInputs }), answers)
  }

  // One provider call and one output. Run each part through the same
  // permission, cancellation and MCP paths as the standalone tools.
  const callPlan = async (call: PlannedCall, skip: string | undefined, freshResult: boolean) => {
    const { computer, reply, ...revision } = call.input
    const steering = o.steering!
    const callId = call.call_id
    if (computer !== undefined && reply !== undefined)
      skip ??= 'Choose either computer or reply. Never send a reply alongside an action.'
    if (computer !== undefined && !steering.planAction)
      skip ??= 'Use a separate computer call after update_plan.'
    if (reply !== undefined) {
      const answer = typeof reply === 'string' ? reply.trim() : ''
      if (!skip && !(answer && freshResult && steering.canReply?.(revision)))
        skip = 'Reply withheld. Use the current version, a fresh successful result image and only mark the last pending step done. Otherwise update the plan and reply separately.'
      const result = await callTool({ ...call, input: revision }, skip)
      const accepted = !result.block.is_error && !result.stop && !step.signal.aborted && !steering.changed()
      o.onDiagnostic?.({ event: 'plan.reply', callId, status: accepted ? 'accepted' : 'rejected' })
      return { result, answer: accepted ? answer : undefined }
    }

    const plan = await callTool({ ...call, input: revision }, skip)
    if (skip || plan.block.is_error || plan.stop || plan.replan || step.signal.aborted || steering.changed())
      return { result: plan }
    const name = 'mcp__computer__computer'
    const def = toolsNow().find(tool => tool.name === name)
    // A non-object is invalid. Send an empty object through the ordinary
    // strict batch validator for fixed, value-free correction instructions.
    const input = computer && typeof computer === 'object' && !Array.isArray(computer)
      ? computer as Record<string, unknown> : {}
    const action = await callTool({ call_id: callId, name, def, input })
    const content = [...plan.block.content, ...action.block.content]
    return { result: { ...action, block: { ...action.block, content }, item: { ...action.item, output: outputOf(content) } } }
  }

  // Reconnect before a call if needed. Once sent, only read-only calls are safe to retry.
  const callMcp = async (server: Server, def: ToolDef, input: Record<string, unknown>): Promise<CallToolResult> => {
    const once = () => server.client!.callTool({ name: def.mcpName!, arguments: input }, undefined, { signal: step.signal, timeout: server.timeout, resetTimeoutOnProgress: true }) as Promise<CallToolResult>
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
  const tooLong = (e: unknown) => e instanceof ApiError && (e.code === 'context_length_exceeded' || /context[ _](length|window)/i.test(e.message))

  interface CallResult {
    items: Item[]
    text: string
    calls: (PlannedCall & { invalid?: string })[]
    usage: CallUsage
    usageKnown: boolean
    incomplete: string | null
    id: string
  }

  let onModelRequest = o.onModelRequest
  const modelCall = async (contextRefreshed: boolean, total: CallUsage, continued: (version: number) => void, retired?: AbortSignal): Promise<CallResult> => {
    // Keep the accepted plan separate from masked proposals. Identify its
    // position by object identity even when fitting drops earlier turns.
    const context = inputOf(chain, o.steering && !persist ? compactDesktopContext : undefined, optimizeImages)
    if (nextField && context.at(-1)?.call_id === nextField.call_id) context[context.length - 1] = nextField
    nextField = undefined
    const plan = !minimal && o.steering?.workingPlan?.()
    const planItem = plan ? assistantText(plan) : undefined
    if (planItem) context.splice(context.findLastIndex(i => i.role === 'user') + 1, 0, planItem)
    const fitted = () => fitShare < 1 ? (newestTurns(context, fitShare) ?? context) : context
    const mainReasoning = reasoning()
    const tools = toolsNow()
    const byApiName = new Map(tools.map((t) => [apiName(t.name), t]))
    const body: Record<string, unknown> = {
      model,
      input: fitted(),
      ...(o.systemPrompt?.prompt ? { instructions: o.systemPrompt.prompt } : {}),
      ...(tools.length > 0 ? { tools: tools.map(apiTool), tool_choice: 'auto', parallel_tool_calls: minimal ? false : o.parallelToolCalls ?? true } : {}),
      ...mainReasoning,
      prompt_cache_key: sessionId,
      // Past the context window, the oldest turns are dropped instead of the call failing. A ChatGPT
      // sign-in refuses this parameter with a 400, so it is only sent with an API key.
      ...(o.credentials?.kind === 'chatgpt' ? {} : { truncation: 'auto' })
    }
    const items: Item[] = []
    let text = ''
    let usage = usageOf()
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
    const revision = o.steering?.invalidated?.()
    // A competing request belongs to this exact view. Never steer it into a
    // successor after the executor has started changing the desktop.
    const supersession = retired && revision ? AbortSignal.any([retired, revision]) : retired ?? revision
    const lifetime = { signal: step.signal, superseded: supersession }
    const version = o.steering?.version?.()
    let staged: PreparedSteer | undefined
    let inherited = (body.input as Item[]).length
    let requestAt: number | undefined
    let firstOutputMs: number | null = null
    let reported: ReturnType<typeof reportedUsage> = null
    function endRequest(outcome: 'completed' | 'incomplete' | 'aborted' | 'failed') {
      if (requestAt === undefined) return
      o.onDiagnostic?.({
        event: 'model.end', outcome, durationMs: Math.round(performance.now() - requestAt),
        firstOutputMs, usage: reported,
        pairing: outcome === 'completed' || outcome === 'incomplete' ? (minimal ? 'other' : pairing(items, byApiName)) : null
      })
      requestAt = undefined
    }
    // An abandoned transport can return headers after the following decision.
    // Close its metrics at handoff and ignore all such late stream events.
    retired?.addEventListener('abort', () => endRequest('aborted'), { once: true })
    // The wire cursor advances on send. Host authority stays revoked until
    // the stream finishes with the corresponding successor. A failed steer
    // therefore follows the ordinary full refresh path, even after acceptance.
    const prepare = concurrent ? undefined : o.steering?.prepareSteer
    const steer = prepare && version !== undefined ? async () => {
      // A second correction can finish capture as the parent gives way
      // to its successor. The unsent delta still starts at the same cursor.
      const update = unsent && !unsent.invalidated.aborted ? unsent : await prepare(staged?.version ?? version)
      unsent = update
      return {
        input: [userMessage(update.input)], superseded: update.invalidated,
        beforeSend() { o.steering?.beforeRequest?.() },
        sent() { staged = update; unsent = undefined; update.sent?.() }
      }
    } : undefined

    function superseded(terminal: ResponseEvent) {
      handleEvent(terminal)
      endRequest(incomplete ? 'incomplete' : 'completed')
      cost += callCost(model, usage)
      addUsage(total, usage)
      o.onDiagnostic?.({ event: 'model.discard', reason: 'superseded-response' })
      inherited += items.length
      for (const item of items)
        if (item?.type === 'function_call' && typeof item.call_id === 'string') seenCalls.add(item.call_id)
      // No streamed items, text or incomplete status carry into the successor.
      items.length = 0
      usage = usageOf()
      reported = incomplete = null
      block = -1
      tail = pending = shown = ''
      checking = resumedBlock = false
    }
    // The client retries a request that fails before its stream opens. A stream that breaks after
    // opening is tried again here: from scratch before any text was shown, as a continuation after.
    for (let attempt = 0; ; attempt++) {
      let opened = false
      try {
        if (o.steering?.changed()) throw new Superseded()
        if (!o.credentials) throw new ApiError('authentication_failed', 'Not signed in: add an OpenAI API key or sign in with ChatGPT.')
        for await (const e of stream(body, {
          credentials: o.credentials,
          baseURL: o.baseURL || undefined,
          fetch: o.fetch,
          clientApp: o.clientApp,
          ...lifetime,
          concurrent,
          steer,
          onSteer: phase => o.onDiagnostic?.({
            event: 'model.steer', phase, ...(phase === 'sent' && { version: staged?.version })
          }),
          onSuperseded: superseded,
          onContinuation(payloadBytes, inputItems, pending) {
            continued(staged!.version)
            requestAt = performance.now()
            firstOutputMs = null
            o.onDiagnostic?.({
              event: 'model.request', model, effort: mainReasoning.reasoning?.effort ?? null, transport: 'websocket',
              incremental: true, contextRefreshed: true, inputItems, payloadBytes, socketReused: true,
              reuseReason: pending ? 'steer-pending' : 'steer', prepareMs: 0, matchedItems: null,
              prefixItems: inherited, fullInputItems: inherited + inputItems
            })
            inherited += inputItems
          },
          reconnectIdle: o.reconnectIdle,
          workingPlanIndex: planItem ? (body.input as Item[]).indexOf(planItem) : undefined,
          onRetry(attempt, error, reason) {
            endRequest('failed')
            if (o.steering?.changed()) throw new Superseded()
            retried(attempt, error, reason)
          },
          onOpen: () => {
            if (retired?.aborted) throw new Superseded()
            opened = true
            o.onDiagnostic?.({ event: 'model.stream' })
            if (!reconnecting) return
            reconnecting = false
            out.push({ type: 'system', subtype: 'api_reconnected', session_id: sessionId, uuid: randomUUID() })
          },
          onRequest: (transport, input, previousResponseId, payloadBytes, reuse) => {
            requestAt = performance.now()
            firstOutputMs = null
            o.onDiagnostic?.({
              event: 'model.request', model, effort: mainReasoning.reasoning?.effort ?? null,
              transport, incremental: !!previousResponseId, inputItems: (input as Item[]).length, payloadBytes,
              ...reuse, contextRefreshed,
              // Call IDs come from the provider. Keep planned request metrics content-free.
              ...(o.steering ? {} : { imageCallIds: (input as Item[]).filter(hasImage).map(i => String(i.call_id)) })
            })
            onModelRequest?.(model, mainReasoning.reasoning?.effort ?? null)
            onModelRequest = undefined
            o.steering?.beforeRequest?.()
          }
        })) {
          handleEvent(e)
        }
        endRequest(incomplete ? 'incomplete' : 'completed')
        // A continuation that only repeated what was shown has nothing new to add.
        checking = false
        pending = ''
        break
      } catch (err) {
        endRequest(step.signal.aborted || (concurrent && err instanceof Superseded) ? 'aborted' : 'failed')
        if (step.signal.aborted || err instanceof Superseded) throw err
        const contextError = err instanceof ApiError && err.kind === 'invalid_request' && tooLong(err)
        // Permanent errors (especially authentication and billing) remain actionable.
        if (o.steering?.changed() && (err instanceof ApiError ? err.retryable || contextError : opened))
          throw new Superseded()
        const shorter = !shortened && !shown && contextError && newestTurns(context, fitShare / 2)
        if (shorter) {
          shortened = true
          fitShare /= 2
          items.length = 0
          block = -1
          body.input = shorter
          retried(attempt + 1, (err as Error).message, 'context')
          continue
        }
        if (step.signal.aborted || !opened || attempt >= MAX_STREAM_RETRIES) throw err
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
        retried(attempt + 1, (err as Error)?.message ?? String(err), 'stream')
        await waitForRetry(backoff(attempt + 1, err instanceof ApiError ? err.retryAfter : null), lifetime)
      }
    }
    function showDelta(delta: string) {
      // A steered reply can be replaced even after producing text. Only
      // publish or replay the answer to a complete, current decision.
      if (!delta || bufferReply) return
      shown += delta
      if (o.includePartialMessages) streamEvent({ type: 'content_block_delta', index: Math.max(0, block), delta: { type: 'text_delta', text: delta } })
    }
    function handleEvent(e: ResponseEvent) {
      if (firstOutputMs === null && requestAt !== undefined && e.delta &&
          (e.type === 'response.output_text.delta' || e.type === 'response.function_call_arguments.delta')) {
        firstOutputMs = Math.round(performance.now() - requestAt)
        o.onDiagnostic?.({ event: 'model.first_output', firstOutputMs })
      }
      if (e.type === 'response.created') id = String((e.response as { id?: string })?.id ?? id)
      else if (e.type === 'response.content_part.added' && (e.part as { type?: string })?.type === 'output_text') {
        // The first text of a continuation carries on the block already shown.
        if (tail && !resumedBlock) return void (resumedBlock = true)
        if (!o.includePartialMessages || bufferReply) return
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
        if (minimal && (!r || typeof r !== 'object' || Array.isArray(r) || (r.output !== undefined && !Array.isArray(r.output)) ||
            (e.type === 'response.completed' && 'status' in r && r.status !== 'completed'))) incomplete = 'invalid_response'
        if (Array.isArray(r?.output) && (minimal || r.output.length > 0)) items.splice(0, items.length, ...r.output)
        reported = reportedUsage(r?.usage)
        usage = usageOf(r?.usage)
        if (e.type === 'response.incomplete') {
          const reason = r?.incomplete_details?.reason
          incomplete = minimal && reason !== 'max_output_tokens' ? 'incomplete' : reason ?? 'incomplete'
        }
      }
    }
    // Account for obsolete completions, but never parse them as dispatchable
    // decisions. Even malformed arguments in a discarded reply are irrelevant.
    cost += callCost(model, usage)
    addUsage(total, usage)
    const usageKnown = reported !== null
    if (staged && !staged.invalidated.aborted && staged.commit()) recordRefresh(staged.snapshot)
    if (o.steering?.changed()) return { items: [], text: '', calls: [], usage, usageKnown, incomplete, id }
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
      if (minimal && !validDecisionItem(i)) throw new Error('Invalid or incomplete desktop decision.')
      if (i.type !== 'function_call') return i.type === 'message' || i.type === 'reasoning'
      const id = i.call_id
      if (typeof id !== 'string' || !id.trim() || seenCalls.has(id))
        throw new Error('The model returned a missing or reused tool call ID. No actions from this batch were run.')
      if (typeof i.name !== 'string' || !i.name.trim())
        throw new Error('The model returned an invalid tool name. No actions from this batch were run.')
      const prior = batch.get(id)
      if (prior) {
        if (!minimal && prior.name === i.name && prior.arguments === i.arguments) return false
        throw new Error('The model returned conflicting actions for one tool call. No actions from this batch were run.')
      }
      batch.set(id, i)
      return true
    })
    const calls = kept
      .filter((i) => i.type === 'function_call')
      .map((i) => {
        const def = byApiName.get(String(i.name)) ?? tools.find((t) => t.name === i.name) ?? allMcp().find((t) => apiName(t.name) === i.name)
        const name = def?.name ?? (minimal ? 'unavailable' : String(i.name))
        const ids = minimal ? { call_id: randomUUID(), providerCallId: String(i.call_id) } : { call_id: String(i.call_id) }
        let input: Record<string, unknown>
        try {
          input = toolArgs(i.arguments, def)
        } catch (error) {
          if (minimal) return { ...ids, name, input: {}, def: undefined,
            invalid: name === 'mcp__computer__computer'
              ? 'Expected a valid JSON object with a batch containing either actions or strokes. No inputs sent.'
              : 'Expected a valid JSON object. No tool was run.' }
          // A leading plan is independently useful. Keep the bad call in
          // history with a safe placeholder and a non-dispatchable error.
          if (!o.steering || (name !== 'mcp__computer__computer' && name !== 'mcp__plan__update_plan')) throw error
          i.arguments = '{}'
          return { call_id: String(i.call_id), name, input: {}, def: undefined,
            invalid: name === 'mcp__computer__computer'
              ? 'Expected a valid JSON object with a nonempty actions array. No inputs sent. If the plan is current and input is authorized, send only the corrected computer call.'
              : 'Expected a valid JSON object with version and the complete ordered steps. No inputs sent.' }
        }
        // The provider's items become both the journal and the next request.
        if (!minimal) {
          const logged = toolLogInput(name, input, !!o.steering)
          if (logged !== input) {
            // Strict decoding only removes declared optional nulls. Keep them
            // in ordinary desktop history if masking changed nothing, so a
            // click can reuse its response ID. Re-serialize even then, so
            // duplicate keys and rounded literals still fail the wire check.
            const keepNulls = !o.steering && name === 'mcp__computer__computer' &&
              def?.strictInput && isDeepStrictEqual(logged, input)
            i.arguments = JSON.stringify(keepNulls ? parseArgs(i.arguments) : logged)
          }
        }
        return {
          ...ids,
          name,
          input,
          def: def && (!def.deferred || loaded.has(def.name)) ? def : undefined
        }
      })
    for (const i of kept)
      if (i.type === 'message')
        for (const p of (i.content as Array<{ type: string; text?: string }>) ?? []) if (p.type === 'output_text') text += (text ? '\n\n' : '') + (p.text ?? '')
    if (minimal) {
      if (!incomplete && !calls.length && !text.trim()) throw new Error('Empty desktop decision.')
      return { items: minimalHistory(kept, calls), text: calls.length ? '' : text, calls, usage, usageKnown, incomplete, id: randomUUID() }
    }
    if (o.onPromptSample && !calls.length && !incomplete && text.trim() && o.credentials) {
      const { credentials, baseURL, fetch, clientApp } = o
      o.onPromptSample(predictNext({ credentials, baseURL, fetch, clientApp }, body, model, kept, supportedEffort(levels, 'low')))
    }
    return { items: kept, text, calls, usage, usageKnown, incomplete, id }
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
    const usage = usageOf()
    let turns = 0
    let lastText = ''
    let freshResult = false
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
    const asked = [userMessage(user.message.content)]
    // Retrying the same prompt should include it only once in the conversation.
    while (chain.length >= 2) {
      const [u, failed] = chain.slice(-2) as [Entry, Entry]
      if (!(failed.error !== undefined && failed.items.length === 0 && u.kind === 'user' && JSON.stringify(u.items) === JSON.stringify(asked))) break
      chain.splice(-2)
    }
    record('user', asked, user.uuid)
    if (servers.some((s) => s.status === 'pending')) await orAfter(Promise.all(servers.map((s) => s.ready)), FIRST_CALL_WAIT_MS, null)
    for (;;) {
      if (o.maxTurns !== undefined && turns >= o.maxTurns) {
        finish({ subtype: 'error_max_turns', is_error: true, result: '', errors: [`Reached the maximum number of turns (${o.maxTurns})`] })
        return
      }
      let contextRefreshed = false
      if (o.steering?.changed()) {
        nextField = undefined
        // The parent can finish while the host captures the steer image.
        // That image is still usable after a fresh scope and version check.
        const ready = unsent
        unsent = undefined
        const content = concurrent ? await refreshDecision(o.steering, step.signal)
          : ready && !ready.invalidated.aborted && ready.commit() ? ready.snapshot : await o.steering.refresh()
        contextRefreshed = true
        freshResult = false
        step.signal.throwIfAborted()
        o.onDiagnostic?.({ event: 'model.refresh', version: o.steering.version?.() })
        if (o.steering.changed()) continue
        recordRefresh(content)
      }
      turns++
      o.onDiagnostic?.({ event: 'model.start', turn: turns, version: o.steering?.version?.() })
      let call: CallResult
      try {
        o.steering?.onDecision?.(true)
        const start = (retired?: AbortSignal) => modelCall(contextRefreshed, usage, version => {
          lastText = ''
          freshResult = false
          o.onDiagnostic?.({ event: 'model.refresh', version })
          turns++
          o.onDiagnostic?.({ event: 'model.start', turn: turns, version })
        }, retired)
        const decision = o.steering?.decide ? await o.steering.decide(start) : await start()
        if (!decision) {
          lastText = ''
          freshResult = false
          continue
        }
        call = decision
      } catch (e) {
        if (userAbort.signal.aborted) throw abortError()
        if (interrupted) return interruptedEnd()
        if (e instanceof Superseded && o.steering?.changed()) {
          o.onDiagnostic?.({ event: 'model.discard', reason: 'superseded-request' })
          lastText = ''
          continue
        }
        const kind = e instanceof ApiError ? e.kind : 'unknown'
        o.onDiagnostic?.({ event: 'model.error', kind, status: e instanceof ApiError ? e.status : null })
        const detail = e instanceof ApiError ? 'The model request failed.' : 'The model returned an invalid response.'
        return await failedCall(minimal ? detail : (e as Error)?.message ?? String(e), kind)
      } finally {
        o.steering?.onDecision?.(false)
      }
      // An obsolete reply cannot finish this turn, ask a question or supply
      // calls. Charge its usage but leave it out of the next request.
      const discard = () => {
        if (!o.steering) return false
        step.signal.throwIfAborted()
        if (!o.steering.changed()) return false
        o.onDiagnostic?.({ event: 'model.discard', reason: 'superseded-response' })
        lastText = ''
        return true
      }
      if (discard()) continue
      const content: Array<{ type: 'text'; text: string } | ToolUseBlock> = []
      if (call.text) content.push({ type: 'text', text: call.text })
      for (const c of call.calls) content.push({ type: 'tool_use', id: c.call_id, name: c.name, input: minimal ? {} : toolLogInput(c.name, c.input, !!o.steering) })
      o.onDiagnostic?.({
        event: 'model.response', id: call.id, text: minimal ? '' : call.text, usage: call.usageKnown ? call.usage : null, incomplete: call.incomplete,
        calls: content.filter(b => b.type === 'tool_use'),
        ...(o.summarizeDecisions && { summary: decisionSummary(call.calls, !!call.text.trim()) })
      })
      if (discard()) continue
      for (const c of call.calls) seenCalls.add(c.providerCallId ?? c.call_id)
      const a = record('assistant', call.items)
      await writer?.flush()
      out.push({ type: 'assistant', message: { id: call.id, role: 'assistant', model, content, usage: call.usage }, parent_tool_use_id: null, uuid: a.uuid, session_id: sessionId })
      if (call.text) lastText = call.text
      if (call.incomplete === 'max_output_tokens') return await failedCall("The reply hit the model's output limit.", 'max_output_tokens')
      if (call.incomplete) return await failedCall(`The model stopped early (${call.incomplete}).`, 'unknown')
      if (call.calls.length === 0) {
        if (discard()) continue
        o.steering?.answer(call.text)
        return finish({ subtype: 'success', is_error: false, result: lastText })
      }
      if (interrupted) return interruptedEnd()
      // Save parallel results as they finish so a crash loses only unfinished work.
      let combinedAnswer: string | undefined
      const outcomes: CallOutcome[] = []
      const save = (r: CallOutcome) => {
        const status = r.denied ? 'denied' : r.block.skipped ? 'skipped' : r.block.is_error ? 'error' : 'ok'
        o.onDiagnostic?.({
          event: 'tool.result', callId: r.block.tool_use_id, content: minimal ? [] : r.block.content, status
        })
        for (const t of r.loaded) loaded.add(t.name)
        let item = r.item
        if (minimal) {
          const full = receipt(item, status === 'ok' ? 'returned' : status, o.steering?.takeEvidence?.())
          item = fieldHistory(full)
          if (item !== full) nextField = full
        }
        record('tools', [item], undefined, r.block.is_error ? { failed: [r.block.tool_use_id] } : {})
        return r
      }
      if (!o.steering && call.calls.every((c) => c.def?.readOnly && !approvalRequest(c.name))) {
        outcomes.push(...(await Promise.all(call.calls.map((c) => callTool(c).then(save)))))
      } else {
        const batch = desktopBatch(call.calls, minimal ? 'minimal' : !!o.steering)
        if (minimal && (batch?.invalidOrder || call.calls[0]?.def?.name !== 'mcp__computer__write_field'))
          o.steering?.invalidateField?.()
        let stopped = false
        for (const c of call.calls) {
          const skip = stopped ? 'The reply stopped before this step.' : batch?.before(c)
          const plan = !minimal && o.steering && c.name === 'mcp__plan__update_plan'
          const nested = plan && Object.hasOwn(c.input, 'computer')
          const reply = plan && Object.hasOwn(c.input, 'reply')
          if (o.steering && !stopped && !o.steering.changed() && (c.name === 'mcp__computer__computer' || nested) &&
              (batch?.invalidOrder || (nested && reply) || (!skip && c.invalid))) {
            o.onDiagnostic?.({ event: 'computer.validation', callId: c.call_id, status: 'rejected',
              category: c.invalid && !batch?.invalidOrder ? 'invalid_json' : 'tool_order' })
          }
          const execution = nested || reply
            ? await callPlan(c, skip, freshResult)
            : { result: await callTool(c, skip ?? c.invalid, batch?.deadline) }
          if (execution.answer) combinedAnswer = execution.answer
          const outcome = save(execution.result)
          outcomes.push(outcome)
          if (outcome.stop || step.signal.aborted) {
            if (!batch) break
            stopped = true
          }
          if (!skip) batch?.after(c, { failed: outcome.block.is_error, replan: outcome.replan, verified: outcome.verified })
        }
      }
      if (userAbort.signal.aborted) throw abortError()
      const last = outcomes.at(-1)
      freshResult = !!last && !last.block.is_error && !last.skippedInputs && hasImage(last.item)
      const checkpoint = chain.at(-1)!.uuid
      await writer?.flush()
      out.push({ type: 'user', message: { role: 'user', content: outcomes.map((r) => r.block) }, parent_tool_use_id: null, uuid: checkpoint, session_id: sessionId })
      if (interrupted) return interruptedEnd()
      if (combinedAnswer && o.steering && !o.steering.changed()) {
        o.steering.answer(combinedAnswer)
        return finish({ subtype: 'success', is_error: false, result: combinedAnswer })
      }
      const stop = outcomes.find((r) => r.stop)
      if (stop) return finish({ subtype: 'success', is_error: false, result: stop.stopReason ?? lastText })
    }
  }

  const main = async () => {
    try {
      if (setupError) throw setupError
      if (concurrent && connection && o.credentials && !o.fetch) {
        step.signal.addEventListener('abort', connection.close, { once: true })
        connection.prewarm({
          concurrent, credentials: o.credentials, baseURL: o.baseURL || undefined,
          clientApp: o.clientApp, signal: step.signal
        })
      }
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
        tools: toolSearch ? [TOOL_SEARCH] : [],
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
      optimizeImages?.close()
      if (connection) step.signal.removeEventListener('abort', connection.close)
      connection?.close()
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
