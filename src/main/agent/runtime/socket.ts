// One Responses connection per query. Only the serial main loop uses it.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { ApiError, DEFAULT_BASE_URL, abortError, bearer, classify, headersTimeoutMs, idleTimeoutMs, type ClientOptions, type ResponseEvent } from './client'
import type { Options } from './types'

export class SocketUnavailable extends Error {
  constructor() { super('The Responses connection was interrupted. Continuing over HTTP.') }
}

export const computerSocket = (o: Options) => {
  if (!o.computerWebSocket || !(o.mcpServers?.computer?.type === 'sdk' || o.mcpServers?.browser?.type === 'sdk')) return
  const base = (o.baseURL ?? process.env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
  if (base !== DEFAULT_BASE_URL) return
  return new ResponseSocket(o.computerWebSocket)
}

// Earlier input items are immutable journal entries. The latest model output can
// still change (e.g. typed text is redacted before journaling). Keep only its
// digest so a continuation can never silently restore the original arguments.
const digest = (output: unknown[]) => createHash('sha256').update(JSON.stringify(output)).digest('hex')
interface Prefix {
  id: string
  input: unknown[]
  outputLength: number
  hash: string
}

const continuation = (previous: Prefix | undefined, input: unknown[]) => {
  if (!previous) return
  const start = previous.input.length
  const end = start + previous.outputLength
  // Image pruning, history fitting and journal repairs all break the prefix.
  if (input.length <= end || !isDeepStrictEqual(input.slice(0, start), previous.input)) return
  if (digest(input.slice(start, end)) !== previous.hash) return
  return { previous_response_id: previous.id, input: input.slice(end) }
}

class ResponseSocket {
  private socket?: WebSocket
  private credentialHash?: string
  private previous?: Prefix
  constructor(private readonly connect: NonNullable<Options['computerWebSocket']>) {}

  close() {
    this.previous = undefined
    this.credentialHash = undefined
    this.socket?.close()
    this.socket = undefined
  }

  async request(body: Record<string, unknown>, o: ClientOptions, receive: (e: ResponseEvent) => void, transport: (kind: 'websocket' | 'incremental') => void) {
    if (o.signal.aborted) throw abortError()
    // A sign-out or token rotation must also retire the authenticated connection.
    // HTTP retains the normal authentication error and refresh handling.
    const token = await bearer(o.credentials).catch(() => { throw new SocketUnavailable() })
    if (o.signal.aborted) throw abortError()
    const credentialHash = digest([token])
    if (this.socket && this.credentialHash !== credentialHash) throw new SocketUnavailable()
    const opening = !this.socket && o.timing ? performance.now() : undefined
    if (!this.socket) {
      this.credentialHash = credentialHash
      try {
        this.socket = this.connect(DEFAULT_BASE_URL.replace('https:', 'wss:') + '/responses', {
          authorization: 'Bearer ' + token,
          ...(o.clientApp ? { 'user-agent': o.clientApp } : {})
        })
      } catch { throw new SocketUnavailable() }
    }
    const ws = this.socket
    const input = body.input as unknown[]
    const delta = continuation(this.previous, input)
    this.previous = undefined
    const idle = o.idleTimeoutMs ?? idleTimeoutMs()
    await new Promise<void>((resolve, reject) => {
      let streamedItem = false
      const finish = (error?: unknown) => {
        clearTimeout(timer)
        o.signal.removeEventListener('abort', stop)
        ws.onopen = ws.onerror = ws.onclose = ws.onmessage = null
        if (error !== undefined) reject(error)
        else resolve()
      }
      const stop = () => finish(abortError())
      const lost = () => finish(new SocketUnavailable())
      // A proxy may silently refuse the upgrade. Keep the experiment bounded.
      let timer = setTimeout(lost, Math.min(4000, o.headersTimeoutMs ?? headersTimeoutMs()))
      const activity = () => {
        clearTimeout(timer)
        timer = setTimeout(lost, idle)
      }
      const send = () => {
        try {
          if (opening !== undefined) o.timing?.upgrade(performance.now() - opening)
          o.onRequest?.()
          if (o.signal.aborted) return stop()
          activity()
          const payload = JSON.stringify({ ...body, ...delta, type: 'response.create', store: false })
          o.timing?.milestone('sentMs')
          ws.send(payload)
          transport(delta ? 'incremental' : 'websocket')
          o.onOpen?.()
        } catch { lost() }
      }
      o.signal.addEventListener('abort', stop, { once: true })
      ws.onclose = ws.onerror = lost
      ws.onmessage = ({ data }) => {
        if (o.signal.aborted) return stop()
        activity()
        let e: ResponseEvent
        try { e = JSON.parse(String(data)) } catch { return lost() }
        if (typeof e?.type !== 'string') return lost()
        const r = e.response as { id?: string; output?: unknown[]; error?: unknown; status?: string } | undefined
        if (e.type === 'error' || e.type === 'response.failed') {
          const err = (e.error ?? r?.error ?? e) as { code?: string; message?: string }
          const status = typeof e.status === 'number' ? e.status : null
          const code = typeof err.code === 'string' ? err.code : null
          // Let the HTTP client refresh refused ChatGPT credentials.
          if (code === 'previous_response_not_found' || code?.startsWith('websocket_') || status === 401) return lost()
          const message = typeof err.message === 'string' ? err.message : 'The response failed.'
          const { kind, retryable } = classify(status, code, message)
          if (code === 'subscription_sharing_invalid_user' && o.credentials.kind === 'chatgpt') o.credentials.invalidate?.()
          return finish(new ApiError(kind, message, status, code, retryable))
        }
        try {
          if (e.type === 'response.output_item.done') streamedItem = true
          if (e.type === 'response.completed') {
            // An empty terminal list must never release streamed tool calls
            // through the HTTP parser's per-item fallback.
            if (!r?.id || typeof r.id !== 'string' || !Array.isArray(r.output) ||
              (streamedItem && !r.output.length) || (r.status && r.status !== 'completed')) return lost()
            this.previous = { id: r.id, input, outputLength: r.output.length, hash: digest(r.output) }
          }
          receive(e)
          if (e.type === 'response.completed' || e.type === 'response.incomplete') finish()
        } catch (error) { finish(error) }
      }
      if (o.signal.aborted) stop()
      else if (ws.readyState === WebSocket.OPEN) send()
      else if (ws.readyState === WebSocket.CONNECTING) ws.onopen = send
      else lost()
    })
  }
}
