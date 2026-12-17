// Retry connection failures here. Once streaming starts, query.ts handles continuation.
import { isDeepStrictEqual } from 'node:util'
import { exchange } from './websocket'
import { makeLineBuffer } from '@shared/lines'
import type { Credentials, FetchFn, SDKAssistantMessageError } from './types'
import { ChatGptAuthError } from './chatgpt'

export const DEFAULT_BASE_URL = 'https://api.openai.com/v1'

const envMs = (name: string, fallback: number) => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v > 0 ? v : fallback
}
export const headersTimeoutMs = () => envMs('TOMO_HTTP_HEADERS_TIMEOUT_MS', 90_000)
/** How long an open stream may go without a byte before it counts as dropped (TOMO_STREAM_IDLE_TIMEOUT_MS). Reasoning can be quiet for a while, so this is long. */
export const idleTimeoutMs = () => envMs('TOMO_STREAM_IDLE_TIMEOUT_MS', 300_000)
const retryBaseMs = () => envMs('TOMO_RETRY_BASE_MS', 500)

export interface ClientOptions {
  credentials: Credentials
  baseURL?: string
  fetch?: FetchFn
  clientApp?: string
  signal: AbortSignal
  onRetry?: (attempt: number, why: string) => void
  maxRetries?: number
  /** Called once the response's stream has opened (every retry of the request is behind it). */
  onOpen?: () => void
  /** Credentials are ready and the request is about to be sent. */
  onRequest?: (transport: 'http' | 'websocket', input: unknown, previousResponseId?: string) => void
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
  let raw = ''
  try {
    raw = await res.text()
  } catch {
  }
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
  const lines = makeLineBuffer()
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
      for (const line of lines.push(decoder.decode(value, { stream: true }))) {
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

const bearer = async (c: Credentials) => (c.kind === 'apiKey' ? c.key : await c.token())

interface Opened {
  body: ReadableStream<Uint8Array>
  /** Ends this request's connection (its own controller, apart from the caller's signal). */
  close: () => void
}

// Each attempt has its own timeout controller so a retry can reuse the parent signal.
const open = async (path: string, body: Record<string, unknown>, o: ClientOptions): Promise<Opened> => {
  const f = o.fetch ?? fetch
  const url = `${(o.baseURL ?? process.env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}${path}`
  const max = o.maxRetries ?? 8
  const waitMs = o.headersTimeoutMs ?? headersTimeoutMs()
  const payload = JSON.stringify(body)
  let refreshed = false
  for (let attempt = 0; ; attempt++) {
    if (o.signal.aborted) throw abortError()
    let failure: ApiError
    const request = new AbortController()
    const onAbort = () => request.abort()
    o.signal.addEventListener('abort', onAbort, { once: true })
    let timedOut = false
    const timer = setTimeout(() => ((timedOut = true), request.abort()), waitMs)
    const close = () => (o.signal.removeEventListener('abort', onAbort), request.abort())
    let token = ''
    try {
      token = await bearer(o.credentials)
      if (request.signal.aborted) throw abortError()
      o.onRequest?.('http', body.input)
      const res = await f(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
          ...(o.clientApp ? { 'user-agent': o.clientApp } : {})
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
          o.onRetry?.(attempt + 1, 'The sign-in was refreshed.')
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
      if (e instanceof ApiError) throw e
      // A sign-in that can't produce a token is not worth retrying.
      const signIn = signInFailure(e)
      if (signIn) throw signIn
      failure = timedOut
        ? new ApiError('server_error', `The API didn't answer within ${Math.round(waitMs / 1000)}s.`, null, 'headers_timeout', true)
        : new ApiError('server_error', `Connection error: ${(e as Error).message}`, null, null, true)
    }
    if (!failure.retryable || attempt >= max) throw failure
    o.onRetry?.(attempt + 1, failure.message)
    await sleep(backoff(attempt + 1, failure.retryAfter), o.signal)
  }
}

export async function* streamResponse(body: Record<string, unknown>, o: ClientOptions): AsyncGenerator<ResponseEvent> {
  const opened = await open('/responses', { ...body, stream: true, store: false }, o)
  try {
    o.onOpen?.()
    yield* events(sseEvents(opened.body, o.signal, o.idleTimeoutMs ?? idleTimeoutMs()))
  } finally {
    opened.close()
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

// The journal may reserialize or redact arguments. Only continue a matching prefix.
function sameItem(a: Item, b: Item) {
  if (a === b || isDeepStrictEqual(a, b)) return true
  if (a.type !== 'function_call' || b.type !== 'function_call') return false
  try {
    return isDeepStrictEqual({ ...a, arguments: JSON.parse(String(a.arguments)) }, { ...b, arguments: JSON.parse(String(b.arguments)) })
  } catch {
    return false
  }
}

/** One query owns the connection, its authentication and its last completed response. */
export function createResponseStream() {
  let socket: WebSocket | undefined
  let previous: { id: string; prefix: Item[] } | undefined
  let http = false
  const close = () => {
    previous = undefined
    socket?.close()
    socket = undefined
    http = true
  }

  const stream: typeof streamResponse = async function* (body, o) {
    if (o.signal.aborted) throw abortError()
    if (http || o.fetch || !Array.isArray(body.input)) return yield* streamResponse(body, o)
    const full = body.input as Item[]
    const prior = previous && full.length > previous.prefix.length && previous.prefix.every((item, i) => sameItem(item, full[i]!))
      ? previous : undefined
    const input = prior ? full.slice(prior.prefix.length) : full
    const payload = JSON.stringify({ ...body, type: 'response.create', store: false, input, previous_response_id: prior?.id })
    let emitted = false
    let finished = false
    try {
      if (!socket) {
        const token = await bearer(o.credentials)
        if (o.signal.aborted) throw abortError()
        const url = (o.baseURL ?? process.env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '').replace(/^http/, 'ws')
        socket = new WebSocket(url + '/responses', {
          headers: { authorization: `Bearer ${token}`, ...(o.clientApp ? { 'user-agent': o.clientApp } : {}) }
        })
      }
      const frames = exchange(socket, payload, o.signal, o.headersTimeoutMs ?? 12_000, o.idleTimeoutMs ?? idleTimeoutMs(),
        () => o.onRequest?.('websocket', input, prior?.id))
      for await (const e of events(frames)) {
        if (!emitted) o.onOpen?.()
        emitted = true
        if (e.type === 'response.completed' || e.type === 'response.incomplete') {
          finished = true
          const r = e.response as { id?: string; output?: Item[] }
          // Snapshot the output before query.ts masks arguments in place for the journal.
          previous = e.type === 'response.completed' && r?.id && Array.isArray(r.output)
            ? { id: r.id, prefix: [...full, ...r.output.map(item => ({ ...item }))] } : undefined
        }
        yield e
      }
      return
    } catch (error) {
      if (o.signal.aborted) throw abortError()
      if (error instanceof ApiError && error.code === 'subscription_sharing_invalid_user') {
        if (o.credentials.kind === 'chatgpt') o.credentials.invalidate?.()
        throw error
      }
      // Never replay an exposed stream here. The query handles partial text and discards partial tool calls.
      if (emitted) throw error
      if (error instanceof ApiError && !error.retryable && error.code !== 'previous_response_not_found' && error.status !== 401) throw error
    } finally {
      if (!finished) close()
    }
    o.onRetry?.(1, 'WebSocket unavailable. Retrying over HTTP with full context.')
    yield* streamResponse(body, o)
  }
  return { stream, close }
}
