// Retry connection failures here. Once streaming starts, query.ts handles continuation.
import { isDeepStrictEqual } from 'node:util'
import { exchange, ResponseSockets } from './websocket'
import { steerResponses } from './steering'
import type { Credentials, FetchFn, Options, RequestReuse, SDKAssistantMessageError } from './types'
import { ChatGptAuthError } from './chatgpt'

export const DEFAULT_BASE_URL = 'https://api.openai.com/v1'

const envMs = (name: string, fallback: number) => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v > 0 ? v : fallback
}
export const headersTimeoutMs = () => envMs('TOMO_HTTP_HEADERS_TIMEOUT_MS', 90_000)
// Reasoning can keep an open stream quiet for several minutes.
export const idleTimeoutMs = () => envMs('TOMO_STREAM_IDLE_TIMEOUT_MS', 300_000)
const retryBaseMs = () => envMs('TOMO_RETRY_BASE_MS', 500)

export interface ClientOptions {
  credentials: Credentials
  baseURL?: string
  fetch?: FetchFn
  clientApp?: string
  signal: AbortSignal
  /** Revokes unsent requests and retries. Also wakes steering on an active socket. */
  superseded?: AbortSignal
  /** Stop reading a sent decision as soon as its authority is revoked. */
  concurrent?: boolean
  /** Stage a new user message. Sending advances only the delta cursor, never dispatch authority. */
  steer?: () => Promise<{
    input: Record<string, unknown>[]
    superseded: AbortSignal
    beforeSend(): void
    sent(): void
  } | undefined>
  onSteer?: (phase: 'sent' | 'accepted' | 'pending' | 'failed') => void
  onSuperseded?: (terminal: ResponseEvent) => void
  onContinuation?: (payloadBytes: number, inputItems: number, pending: boolean) => void
  reconnectIdle?: boolean
  /** Host-inserted plan position in input, for mismatch classification only. */
  workingPlanIndex?: number
  onRetry?: (attempt: number, why: string, reason: 'http' | 'refresh' | 'fallback') => void
  maxRetries?: number
  /** A speculative request has no reason to try a second transport. */
  httpFallback?: boolean
  /** Called once the response's stream has opened (every retry of the request is behind it). */
  onOpen?: () => void
  /** Credentials are ready and the request is about to be sent. */
  onRequest?: (transport: 'http' | 'websocket', input: unknown, previousResponseId: string | undefined,
    payloadBytes: number, reuse: RequestReuse) => void
  headersTimeoutMs?: number
  idleTimeoutMs?: number
}

export interface ResponseEvent {
  type: string
  [k: string]: unknown
}

export class ApiError extends Error {
  constructor(
    readonly kind: SDKAssistantMessageError,
    message: string,
    readonly status: number | null = null,
    readonly code: string | null = null,
    /** Worth trying again (a dropped connection, an overload, a 5xx, a short rate limit). */
    readonly retryable = false,
    /** Seconds the server asked to wait. */
    readonly retryAfter: number | null = null
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export const abortError = () => Object.assign(new Error('The reply was stopped'), { name: 'AbortError' })

export class Superseded extends Error {}
type Lifetime = Pick<ClientOptions, 'signal' | 'superseded'>
function checkCurrent(o: Lifetime) {
  if (o.signal.aborted) throw abortError()
  if (o.superseded?.aborted) throw new Superseded()
}

export async function waitForRetry(ms: number, o: Lifetime) {
  try {
    await sleep(ms, o.superseded ? AbortSignal.any([o.signal, o.superseded]) : o.signal)
  } catch (error) {
    checkCurrent(o)
    throw error
  }
}

// Only transient sign-in failures should retry.
const signInFailure = (e: unknown): ApiError | null =>
  e instanceof ChatGptAuthError && e.code !== 'network' ? new ApiError('authentication_failed', e.message, null, e.code) : null

export const classify = (status: number | null, code: string | null, message: string): { kind: SDKAssistantMessageError; retryable: boolean } => {
  const c = code ?? ''
  if (c === 'subscription_sharing_usage_limit_exceeded' || c === 'usage_limit_reached') return { kind: 'rate_limit', retryable: false }
  if (c === 'subscription_sharing_usage_unavailable') return { kind: 'overloaded', retryable: true }
  if (c === 'subscription_sharing_invalid_user' || c === 'invalid_api_key' || status === 401) return { kind: 'authentication_failed', retryable: false }
  if (c === 'insufficient_quota' || c === 'billing_hard_limit_reached' || status === 402) return { kind: 'billing_error', retryable: false }
  if (c === 'model_not_found' || (status === 404 && /model/i.test(message))) return { kind: 'model_not_found', retryable: false }
  if (status === 403) return { kind: 'oauth_org_not_allowed', retryable: false }
  if (status === 429) return { kind: 'rate_limit', retryable: true }
  if (c === 'server_is_overloaded' || c === 'slow_down' || status === 503 || status === 529) return { kind: 'overloaded', retryable: true }
  if (c === 'context_length_exceeded') return { kind: 'invalid_request', retryable: false }
  if (status !== null && status >= 500) return { kind: 'server_error', retryable: true }
  if (status !== null && status >= 400) return { kind: 'invalid_request', retryable: false }
  return { kind: 'server_error', retryable: true }
}

// Proxies may return plain text and ChatGPT may use detail instead of error.
export const errorFrom = async (res: Response): Promise<ApiError> => {
  const raw = await res.text().catch(() => '')
  let message = ''
  let code: string | null = null
  try {
    const body = JSON.parse(raw) as { error?: { message?: string; code?: string | null; type?: string; param?: string | null } | string; detail?: unknown; message?: unknown }
    const e = body.error && typeof body.error === 'object' ? body.error : null
    if (e?.message) message = e.message
    else if (typeof body.error === 'string') message = body.error
    else if (typeof body.detail === 'string') message = body.detail
    else if (Array.isArray(body.detail))
      message = body.detail
        .map((d) => (typeof d === 'string' ? d : typeof d?.msg === 'string' ? d.msg : ''))
        .filter(Boolean)
        .join('; ')
    else if (typeof body.message === 'string') message = body.message
    code = e?.code ?? e?.type ?? null
    if (e?.param && !message.includes(e.param)) message = `${message || 'Invalid parameter'} (parameter: ${e.param})`
    if (!message && code) message = code
  } catch {
    message = raw.replace(/\s+/g, ' ').trim().slice(0, 300)
  }
  if (!message) message = res.statusText.trim() || 'No details were given.'
  const after = Number(res.headers.get('retry-after'))
  const { kind, retryable } = classify(res.status, code, message)
  return new ApiError(kind, `API Error: ${res.status} ${message}`, res.status, code, retryable, Number.isFinite(after) && after > 0 ? after : null)
}

export const stalledError = (ms: number) =>
  new ApiError('server_error', `The connection went quiet for ${Math.round(ms / 1000)}s, so it was dropped.`, null, 'stream_stalled', true)

// Cancel a silent stream after idleMs so the caller can retry.
export async function* sseEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal, idleMs?: number): AsyncGenerator<ResponseEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  let data = ''
  let stalled = false
  let idle: ReturnType<typeof setTimeout> | undefined
  const stop = () => void reader.cancel().catch(() => undefined)
  const arm = () => {
    if (!idleMs) return
    clearTimeout(idle)
    idle = setTimeout(() => ((stalled = true), stop()), idleMs)
  }
  signal.addEventListener('abort', stop)
  try {
    for (;;) {
      if (signal.aborted) throw abortError()
      arm()
      const { value, done } = await reader.read().catch((e) => {
        if (stalled || signal.aborted) return { value: undefined, done: true as const }
        throw e
      })
      clearTimeout(idle)
      if (signal.aborted) throw abortError()
      if (stalled) throw stalledError(idleMs!)
      if (done) break
      // Split only completed lines. Rescanning a large unfinished JSON event per chunk is quadratic.
      const chunk = decoder.decode(value, { stream: true })
      pending += chunk
      if (!chunk.includes('\n')) continue
      const lines = pending.split(/\r?\n/)
      pending = lines.pop()!
      for (const line of lines) {
        if (signal.aborted) throw abortError()
        if (line) {
          if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trimStart()
          continue
        }
        if (!data) continue
        if (data === '[DONE]') return
        let event: ResponseEvent | null
        try {
          event = JSON.parse(data) as ResponseEvent
        } catch {
          event = null
        }
        data = ''
        if (typeof event?.type === 'string') yield event
      }
    }
  } finally {
    clearTimeout(idle)
    signal.removeEventListener('abort', stop)
    stop()
    reader.releaseLock()
  }
}

export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(abortError())
    const t = setTimeout(() => (signal.removeEventListener('abort', on), resolve()), ms)
    const on = () => (clearTimeout(t), reject(abortError()))
    signal.addEventListener('abort', on, { once: true })
  })

/** How long to wait before retry `attempt` (1-based): exponential with jitter, or what the server asked. */
export const backoff = (attempt: number, retryAfter: number | null) =>
  retryAfter !== null ? Math.min(retryAfter * 1000, 60_000) : Math.min(retryBaseMs() * 2 ** (attempt - 1), 30_000) * (0.5 + Math.random())

export const apiBaseURL = (url?: string) => (url ?? process.env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
export const authHeaders = (token: string, app?: string) => ({
  authorization: `Bearer ${token}`,
  ...(app ? { 'user-agent': app } : {})
})
export const bearer = async (c: Credentials) => (c.kind === 'apiKey' ? c.key : await c.token())

interface Opened {
  body: ReadableStream<Uint8Array>
  /** Ends this request's connection (its own controller, apart from the caller's signal). */
  close: () => void
}

// Each attempt has its own timeout controller so a retry can reuse the parent signal.
type HttpReason = 'http' | 'http-fallback' | 'previous-not-found' | 'idle-fallback'
const open = async (body: Record<string, unknown>, o: ClientOptions, reuseReason: HttpReason, signal: AbortSignal): Promise<Opened> => {
  let started = performance.now()
  const f = o.fetch ?? fetch
  const url = apiBaseURL(o.baseURL) + '/responses'
  const max = o.maxRetries ?? 8
  const waitMs = o.headersTimeoutMs ?? headersTimeoutMs()
  const encoding = performance.now()
  const payload = JSON.stringify(body)
  const serializeMs = Math.round(performance.now() - encoding)
  let refreshed = false
  for (let attempt = 0; ; attempt++) {
    if (attempt) started = performance.now()
    checkCurrent(o)
    let failure: ApiError
    const request = new AbortController()
    const onAbort = () => request.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    let timedOut = false
    const timer = setTimeout(() => ((timedOut = true), request.abort()), waitMs)
    const close = () => (signal.removeEventListener('abort', onAbort), request.abort())
    let token = ''
    try {
      const auth = performance.now()
      token = await bearer(o.credentials)
      const authMs = Math.round(performance.now() - auth)
      if (request.signal.aborted) throw abortError()
      checkCurrent(o)
      o.onRequest?.('http', body.input, undefined, Buffer.byteLength(payload), {
        reuseReason, prefixItems: 0, matchedItems: null, fullInputItems: Array.isArray(body.input) ? body.input.length : 1,
        prepareMs: Math.round(performance.now() - started), socketReused: false,
        authMs, serializeMs: attempt ? 0 : serializeMs
      })
      // Request observers can synchronously revoke a pending decision.
      checkCurrent(o)
      const res = await f(url, {
        method: 'POST',
        headers: {
          ...authHeaders(token, o.clientApp),
          'content-type': 'application/json',
          accept: 'text/event-stream'
        },
        body: payload,
        signal: request.signal
      })
      if (res.ok && res.body) {
        clearTimeout(timer)
        return { body: res.body, close }
      }
      // An error body can stall after headers, too. Keep the request timeout until it is read.
      failure = res.ok ? new ApiError('server_error', 'The API sent an empty response.', res.status, null, true) : await errorFrom(res)
      clearTimeout(timer)
      close()
      if (o.signal.aborted) throw abortError()
      if (failure.code === 'subscription_sharing_invalid_user' && o.credentials.kind === 'chatgpt') o.credentials.invalidate?.()
      // A ChatGPT token refused before its expiry (revoked, clock skew): a fresh one, once.
      else if (failure.status === 401 && o.credentials.kind === 'chatgpt' && o.credentials.refresh && !refreshed) {
        refreshed = true
        let refreshFailed: unknown = null
        try {
          await o.credentials.refresh(token)
        } catch (e) {
          refreshFailed = e
        }
        if (!refreshFailed) {
          checkCurrent(o)
          o.onRetry?.(attempt + 1, 'The sign-in was refreshed.', 'refresh')
          continue
        }
        const signIn = signInFailure(refreshFailed)
        if (signIn) throw signIn
        // OpenAI couldn't be reached to refresh: tried again like a dropped connection, refresh included.
        refreshed = false
        failure = new ApiError('server_error', `Connection error: ${(refreshFailed as Error)?.message ?? String(refreshFailed)}`, null, null, true)
      }
    } catch (e) {
      clearTimeout(timer)
      close()
      if (o.signal.aborted) throw abortError()
      if (e instanceof ApiError || e instanceof Superseded) throw e
      // A sign-in that can't produce a token is not worth retrying.
      const signIn = signInFailure(e)
      if (signIn) throw signIn
      failure = timedOut
        ? new ApiError('server_error', `The API didn't answer within ${Math.round(waitMs / 1000)}s.`, null, 'headers_timeout', true)
        : new ApiError('server_error', `Connection error: ${(e as Error).message}`, null, null, true)
    }
    if (!failure.retryable || attempt >= max) throw failure
    checkCurrent(o)
    o.onRetry?.(attempt + 1, failure.message, 'http')
    await waitForRetry(backoff(attempt + 1, failure.retryAfter), o)
  }
}

export async function* streamResponse(body: Record<string, unknown>, o: ClientOptions, reason: HttpReason = 'http'): AsyncGenerator<ResponseEvent> {
  const signal = o.concurrent && o.superseded ? AbortSignal.any([o.signal, o.superseded]) : o.signal
  let opened: Opened | undefined
  try {
    opened = await open({ ...body, stream: true, store: false }, o, reason, signal)
    o.onOpen?.()
    yield* events(sseEvents(opened.body, signal, o.idleTimeoutMs ?? idleTimeoutMs()))
  } catch (error) {
    // Revocation cancels I/O. A definitive account or billing error that
    // reached us concurrently still applies to the next decision.
    if (signal.aborted && !(error instanceof ApiError && !error.retryable)) checkCurrent(o)
    throw error
  } finally {
    opened?.close()
  }
}

async function* events(source: AsyncIterable<ResponseEvent>): AsyncGenerator<ResponseEvent> {
  for await (const e of source) {
    if (e.type === 'error' || e.type === 'response.failed') {
      const failure = e.type === 'error' ? e : e.response as ResponseEvent
      const err = (failure?.error ?? failure) as { code?: string; message?: string } | undefined
      const status = typeof e.status === 'number' ? e.status : null
      const { kind, retryable } = classify(status, err?.code ?? null, err?.message ?? '')
      throw new ApiError(kind, err?.message ?? 'The response failed.', status, err?.code ?? null, retryable)
    }
    yield e
    if (e.type === 'response.completed' || e.type === 'response.incomplete') return
  }
  throw new ApiError('server_error', 'The connection closed before the response finished.', null, null, true)
}

type Item = Record<string, unknown>

// Only ignore whitespace outside JSON strings. Comparing parsed values would
// silently discard duplicate keys and round large numbers in the server's copy.
function unformatted(json: string) {
  JSON.parse(json)
  return json.replace(/"(?:[^"\\]|\\.)*"|[ \t\r\n]+/g, token => token.startsWith('"') ? token : '')
}

function sameItem(a: Item, b: Item) {
  if (a === b || isDeepStrictEqual(a, b)) return true
  if (a.type !== 'function_call' || b.type !== 'function_call'
      || typeof a.arguments !== 'string' || typeof b.arguments !== 'string') return false
  try {
    return unformatted(a.arguments) === unformatted(b.arguments) && isDeepStrictEqual({ ...a, arguments: b.arguments }, b)
  } catch {
    return false
  }
}

type Prefix = { id: string; prefix: Item[]; workingPlanIndex?: number }

// Report only the first difference, using fixed labels even for untrusted item types.
function mismatch(a: Item, b: Item, plan: boolean): RequestReuse['reuseReason'] {
  if (plan) return 'plan-changed'
  if (a.type === 'function_call' && b.type === 'function_call' && a.call_id === b.call_id &&
      a.name === b.name && a.arguments !== b.arguments) return 'arguments-changed'
  if (a.type === 'function_call_output' && b.type === a.type && a.call_id === b.call_id &&
      [a, b].some(i => Array.isArray(i.output) && i.output.some(part => part?.type === 'input_image'))) return 'observation-changed'
  if (a.type === 'message' && b.type === a.type) return 'message-changed'
  return 'history-changed'
}

/** Begin an input-free handshake during host setup. The attempt owns cleanup
 * even if the desktop or first observation fails before a query exists. */
export function prewarmResponses({ credentials, baseURL, clientApp, signal }:
  Pick<ClientOptions, 'credentials' | 'clientApp' | 'signal'> & { baseURL: string }) {
  const connection = createResponseStream()
  const identity = credentials.kind === 'apiKey' ? credentials.key : credentials.token
  let available = true
  function close() {
    available = false
    signal.removeEventListener('abort', close)
    connection.close()
  }
  signal.addEventListener('abort', close, { once: true })
  connection.prewarm({ credentials, baseURL, clientApp, signal, concurrent: true })
  function take(options: Options) {
    if (!available || signal.aborted) return
    available = false
    const next = options.credentials
    const same = (next?.kind === 'apiKey' ? next.key : next?.token) === identity
    if (!same || options.fetch || !options.steering?.concurrent || options.baseURL !== baseURL || options.clientApp !== clientApp) {
      close()
      return
    }
    return connection
  }
  return { take, close }
}

/** Only the current socket may inherit its last completed response. */
export function createResponseStream() {
  const sockets = new ResponseSockets()
  let warming: Promise<WebSocket> | undefined
  let prewarmAt: number | undefined
  let authMs: number | undefined
  let previous: Prefix | undefined
  let noPrefix: RequestReuse['reuseReason'] = 'initial'
  let http = false
  const close = () => {
    previous = undefined
    sockets.close()
    http = true
  }
  async function connect(o: ClientOptions) {
    const auth = performance.now()
    const token = await bearer(o.credentials)
    authMs = Math.round(performance.now() - auth)
    checkCurrent(o)
    if (http) throw abortError()
    const url = apiBaseURL(o.baseURL).replace(/^http/, 'ws') + '/responses'
    return sockets.connect(url, authHeaders(token, o.clientApp), !!o.concurrent, o.headersTimeoutMs ?? 12_000)
  }
  // Overlap handshakes with prompt and tool setup. No input or inference
  // until the normal request path has checked the decision's authority.
  function prewarm(o: ClientOptions) {
    if (o.fetch || http || warming || sockets.current || o.signal.aborted) return
    prewarmAt = performance.now()
    warming = connect(o)
    // The first request handles authentication errors and fallback normally.
    void warming.catch(() => {})
  }

  const stream: typeof streamResponse = async function* (body, o) {
    checkCurrent(o)
    if (http || o.fetch || !Array.isArray(body.input)) return yield* streamResponse(body, o, http ? 'http-fallback' : 'http')
    const started = performance.now()
    // Only replace a connection already known to be lost before the next
    // decision. Never resend an in-flight request or carry a response ID across.
    const idleClosed = sockets.current?.readyState === WebSocket.CLOSED || sockets.current?.readyState === WebSocket.CLOSING
    if (o.reconnectIdle && idleClosed) {
      sockets.close()
      warming = previous = undefined
      prewarmAt = undefined
      noPrefix = 'idle-reconnect'
    }
    const socketReused = sockets.current?.readyState === WebSocket.OPEN
    const full = body.input as Item[]
    const prefixItems = previous?.prefix.length ?? 0
    let reuseReason = noPrefix
    let matchedItems: number | null = null
    let prior: Prefix | undefined
    if (previous && full.length > prefixItems) {
      const i = previous.prefix.findIndex((item, i) => !sameItem(item, full[i]!))
      if (i < 0) {
        prior = previous
        matchedItems = prefixItems
        reuseReason = 'matched'
      } else {
        matchedItems = i
        reuseReason = mismatch(previous.prefix[i]!, full[i]!, i === previous.workingPlanIndex || i === o.workingPlanIndex)
      }
    } else if (previous) reuseReason = 'no-new-input'
    const input = prior ? full.slice(prior.prefix.length) : full
    const encoding = performance.now()
    const payload = JSON.stringify({ ...body, type: 'response.create', store: false, input, previous_response_id: prior?.id })
    const serializeMs = Math.round(performance.now() - encoding)
    let sent = false
    let emitted = false
    let reusable = false
    let sawOutputItem = false
    let fallback: HttpReason = idleClosed && !o.reconnectIdle ? 'idle-fallback' : 'http-fallback'
    try {
      const pending = warming
      warming = undefined
      const socket = sockets.current ?? await (pending ?? connect(o))
      checkCurrent(o)
      const steering = !o.concurrent && o.steer && o.superseded && /^gpt-6(?:[.-]|$)/.test(String(body.model))
        ? new AbortController() : undefined
      const revoked = o.concurrent ? o.superseded : steering?.signal
      const signal = revoked ? AbortSignal.any([o.signal, revoked]) : o.signal
      const frames = exchange(socket, payload, signal, o.headersTimeoutMs ?? 12_000, o.idleTimeoutMs ?? idleTimeoutMs(),
        () => {
          checkCurrent(o)
          o.onRequest?.('websocket', input, prior?.id, Buffer.byteLength(payload), {
            reuseReason, prefixItems, matchedItems, fullInputItems: full.length,
            prepareMs: Math.round(performance.now() - started), socketReused, serializeMs,
            authMs, connectMs: sockets.takeConnectMs(socket),
            prewarmLeadMs: prewarmAt === undefined ? undefined : Math.round(started - prewarmAt)
          })
          prewarmAt = authMs = undefined
          checkCurrent(o)
          sent = true
        })
      const source = steering ? steerResponses(frames, socket, body, o, steering) : frames
      for await (const e of events(source)) {
        if (!emitted) {
          sockets.ready()
          o.onOpen?.()
        }
        emitted = true
        if (e.type === 'response.output_item.done') sawOutputItem = true
        if (e.type === 'response.completed' || e.type === 'response.incomplete') {
          reusable = true
          const r = e.response as { id?: string; output?: Item[] }
          // Snapshot the output before query.ts masks arguments in place for the journal.
          previous = undefined
          if (o.superseded?.aborted) noPrefix = 'superseded'
          else if (e.type === 'response.incomplete') noPrefix = 'incomplete'
          // An empty final list can make query.ts fall back to streamed items.
          // In that case the final list cannot establish the provider's prefix.
          else if (typeof r?.id !== 'string' || !r.id.trim() || !Array.isArray(r.output) ||
              (sawOutputItem && !r.output.length)) noPrefix = 'missing-response'
          else previous = { id: r.id, prefix: [...full, ...r.output.map(item => ({ ...item }))], workingPlanIndex: o.workingPlanIndex }
        }
        yield e
      }
      return
    } catch (error) {
      if (o.signal.aborted) throw abortError()
      const signIn = signInFailure(error)
      if (signIn) throw signIn
      if (error instanceof ApiError && error.code === 'subscription_sharing_invalid_user') {
        if (o.credentials.kind === 'chatgpt') o.credentials.invalidate?.()
        throw error
      }
      if (o.concurrent && o.superseded?.aborted && (!(error instanceof ApiError) ||
          error.retryable || error.kind === 'invalid_request')) {
        // The detached reader cannot return output, usage or a prefix. Let
        // the fresh request reach the peer before retiring the old socket.
        if (sent) {
          previous = undefined
          noPrefix = 'superseded'
          sockets.replace()
        }
        reusable = true
        throw new Superseded()
      }
      if (error instanceof Superseded) {
        // A revision before send leaves no in-flight response to drain.
        reusable = !emitted
        throw error
      }
      // A failed continuation leaves server-side context uncertain. Start
      // the revised decision from local history on a clean transport.
      if (emitted && o.steer && o.superseded?.aborted && (!(error instanceof ApiError) ||
          error.retryable || error.kind === 'invalid_request')) throw new Superseded()
      if (o.httpFallback === false) throw error
      // Never replay an exposed stream here. The query handles partial text and discards partial tool calls.
      if (emitted) throw error
      if (error instanceof ApiError && !error.retryable && error.code !== 'previous_response_not_found' && error.status !== 401) throw error
      if (error instanceof ApiError && error.status === 401 && o.superseded?.aborted) throw error
      if (error instanceof ApiError && error.code === 'previous_response_not_found') fallback = 'previous-not-found'
    } finally {
      if (!reusable || o.signal.aborted) close()
    }
    checkCurrent(o)
    o.onRetry?.(1, 'WebSocket unavailable. Retrying over HTTP with full context.', 'fallback')
    yield* streamResponse(body, o, fallback)
  }
  return { stream, close, prewarm }
}
