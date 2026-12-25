// One current connection and one input-free spare. During handover the
// previous generation may briefly overlap, but can never be promoted again.
export class ResponseSockets {
  current?: WebSocket
  #spare?: WebSocket
  #obsolete?: WebSocket
  #open?: () => WebSocket
  #timeoutMs = 0
  #timers = new WeakMap<WebSocket, ReturnType<typeof setTimeout>>()
  #upgrades = new WeakMap<WebSocket, number>()

  // An idle spare may finish upgrading well before it is promoted.
  takeConnectMs(socket: WebSocket) {
    const ms = this.#upgrades.get(socket)
    this.#upgrades.delete(socket)
    return ms
  }

  // Don't wait for a peer to acknowledge close on an obsolete generation.
  #retire(socket?: WebSocket) {
    if (!socket) return
    clearTimeout(this.#timers.get(socket))
    if (socket.readyState === WebSocket.CLOSED) return
    if (socket.terminate) socket.terminate()
    else socket.close()
  }

  #expire(socket: WebSocket) {
    clearTimeout(this.#timers.get(socket))
    const timer = setTimeout(() => this.#retire(socket), this.#timeoutMs)
    this.#timers.set(socket, timer)
    const clear = () => clearTimeout(timer)
    if (socket.readyState === WebSocket.CONNECTING) socket.addEventListener('open', clear, { once: true })
    socket.addEventListener('close', clear, { once: true })
  }

  connect(url: string, headers: Record<string, string>, concurrent: boolean, timeoutMs: number) {
    if (this.current) return this.current
    const open = () => {
      const start = performance.now()
      const socket = new WebSocket(url, { headers })
      socket.addEventListener('open', () => this.#upgrades.set(socket, Math.round(performance.now() - start)), { once: true })
      return socket
    }
    if (!concurrent) {
      this.current = open()
      return this.current
    }
    this.#timeoutMs = timeoutMs
    this.#open = () => {
      const socket = open()
      // A prewarmed socket can be connecting before exchange owns its timeout.
      this.#expire(socket)
      return socket
    }
    this.current = this.#open()
    this.#warm()
    return this.current
  }

  #warm() {
    // A failed speculative upgrade must not interrupt the active request.
    try { this.#spare = this.#open?.() } catch { this.#spare = undefined }
  }

  replace() {
    this.#retire(this.#obsolete)
    this.#obsolete = this.current
    // Limit overlap even when observation or the replacement stalls.
    if (this.#obsolete) this.#expire(this.#obsolete)
    this.current = this.#spare
    this.#spare = undefined
    if (this.current && this.current.readyState >= WebSocket.CLOSING) {
      this.#retire(this.current)
      this.current = undefined
    }
    // Start the next handshake during refresh, even before the successor
    // sends a request. A cold reconnect opens its own spare in connect().
    if (this.current) this.#warm()
  }

  // The first event proves the request reached the server. Retry a dropped
  // spare once per request, never in an error or close handler.
  ready() {
    if (!this.#open) return
    this.#retire(this.#obsolete)
    this.#obsolete = undefined
    if (this.#spare && this.#spare.readyState < WebSocket.CLOSING) return
    this.#retire(this.#spare)
    this.#warm()
  }

  close() {
    this.#open = undefined
    this.#retire(this.#obsolete)
    this.#retire(this.#spare)
    if (this.current) {
      clearTimeout(this.#timers.get(this.current))
      this.current.close()
    }
    this.#obsolete = this.#spare = this.current = undefined
  }
}

// One in-flight response per socket. Leave the connection open between requests.
export async function* exchange(
  socket: WebSocket, payload: string, signal: AbortSignal, connectMs: number, idleMs: number,
  onSend: () => void
) {
  let timer: ReturnType<typeof setTimeout>
  let abort: () => void
  const detach = () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    socket.onmessage = socket.onclose = socket.onerror = socket.onopen = null
  }
  const frames = new ReadableStream<string>({
    start(controller) {
      // An unsuccessful handshake can fire both error and close in the same tick.
      const fail = (error: unknown) => {
        detach()
        controller.error(error)
      }
      abort = () => fail(signal.reason)
      if (signal.aborted) return abort()
      signal.addEventListener('abort', abort, { once: true })
      const arm = (ms: number) => {
        clearTimeout(timer)
        timer = setTimeout(() => fail(new Error('The Responses WebSocket timed out.')), ms)
      }
      const send = () => {
        try {
          signal.throwIfAborted()
          onSend()
          socket.send(payload)
          arm(idleMs)
        } catch (error) {
          fail(error)
        }
      }
      socket.onmessage = ({ data }) => {
        arm(idleMs)
        controller.enqueue(String(data))
      }
      // Drain already received frames, including any terminal event, before reporting a drop.
      socket.onclose = () => controller.close()
      socket.onerror = () => fail(new Error('The Responses WebSocket failed.'))
      if (socket.readyState === WebSocket.OPEN) send()
      else if (socket.readyState === WebSocket.CONNECTING) {
        arm(connectMs)
        socket.onopen = send
      } else controller.close()
    }
  })
  try {
    for await (const data of frames) {
      signal.throwIfAborted()
      const event = JSON.parse(data)
      if (typeof event?.type !== 'string') throw new Error('Malformed Responses WebSocket event.')
      yield event as { type: string; [key: string]: unknown }
    }
  } finally {
    detach()
  }
}
