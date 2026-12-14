// The page's end of remote access's sync connection (@shared/sync has the protocol; main/remote.ts
// the computer's end). One WebSocket to the computer, kept open: it reconnects by itself, with a
// growing wait, at once when the page comes back to the front or the network returns, and when the
// computer has gone quiet too long (a phone that slept leaves a socket that looks open).
//
// Flush queued calls in order on welcome, keeping each original ID across retries. With an early
// welcome the server sends missed events next, then confirms the cursor with caughtUp. Recover
// from a restart, replay gap or uncertain outcome by requesting fresh state through onResync.
//
// No DOM here beyond what it's given: tests run it against the real server.

import { type ClientMessage, type Connection, HEARTBEAT_MS, MAX_CALL_BYTES, SILENCE_MS, type ServerMessage } from '@shared/sync'
import type { IpcResult } from '@shared/types'

export interface SyncClientOptions {
  /** wss://host/api/sync */
  readonly url: string
  /**
   * This page's id, new each time the page loads: calls are recognised by it and their number, and
   * a reloaded page numbers its calls from 1 again.
   */
  readonly client: string
  readonly WebSocket?: typeof WebSocket
  /** An event main sent, in order. */
  readonly onEvent: (channel: string, payload: unknown) => void
  /** The page missed events it can't be sent: it reloads what it shows. */
  readonly onResync: () => void
  readonly onConnection?: (state: Connection) => void
  /** After a few failed tries: whether this browser is still paired (false sends it to the pairing page). */
  readonly stillPaired?: () => Promise<boolean>
  readonly onUnpaired?: () => void
  /** Timings, shorter in tests. */
  readonly heartbeatMs?: number
  readonly silenceMs?: number
  /** A call fails after this long without a connection (counted from the drop, or from the call if made offline). */
  readonly offlineLimitMs?: number
  /** A connection that hasn't been welcomed in this long is given up and tried again. */
  readonly connectTimeoutMs?: number
  readonly maxBackoffMs?: number
}

interface Pending {
  readonly id: number
  readonly message: string
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  /** The computer's run it was sent to; null until sent. */
  sentIn: string | null
  /** Never deliver a decision made in an older desktop run. */
  readonly decision: boolean
  readonly at: number
}

export const offlineError = () =>
  Object.assign(new Error("Can't reach Tomo. Is it still running on your computer, with remote access on?"), { name: 'Offline' })

export class SyncClient {
  private ws: WebSocket | null = null
  private epoch: string | null = null
  private seq = 0
  private nextId = 1
  private pending = new Map<number, Pending>()
  private state: Connection = 'connecting'
  private heard = 0
  /** When the connection was last lost (0 while online). */
  private offlineSince = 0
  private connectTimer: ReturnType<typeof setTimeout> | undefined
  /** When the current connection was opened. */
  private connectedAt = 0
  private failures = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private beat: ReturnType<typeof setInterval> | undefined
  private replaying = false
  private probe: ReturnType<typeof setTimeout> | undefined
  /** A call failed while its outcome was unknown (sent, never answered): reload once back. */
  private doubt = false
  private closed = false
  private readonly WS: typeof WebSocket
  private readonly heartbeatMs: number
  private readonly silenceMs: number
  private readonly offlineLimitMs: number
  private readonly maxBackoffMs: number
  private readonly connectTimeoutMs: number

  constructor(private readonly o: SyncClientOptions) {
    this.WS = o.WebSocket ?? WebSocket
    this.heartbeatMs = o.heartbeatMs ?? HEARTBEAT_MS
    this.silenceMs = o.silenceMs ?? SILENCE_MS
    this.offlineLimitMs = o.offlineLimitMs ?? 60_000
    this.maxBackoffMs = o.maxBackoffMs ?? 10_000
    this.connectTimeoutMs = o.connectTimeoutMs ?? 8000
  }

  get connection(): Connection {
    return this.state
  }
  /** Where this page is in the log: the computer's run, and the last entry seen. */
  get position() {
    return { epoch: this.epoch, seq: this.seq }
  }

  start() {
    if (this.beat !== undefined) return
    this.closed = false
    this.beat = setInterval(() => this.tick(), Math.min(this.heartbeatMs, 5000))
    this.connect()
  }

  stop() {
    this.closed = true
    clearInterval(this.beat)
    this.beat = undefined
    this.disconnect()
    this.expire(Infinity)
    this.setState('offline')
  }

  call<A>(channel: string, args: unknown[]): Promise<A> {
    if (this.closed) return Promise.reject(offlineError())
    const id = this.nextId++
    return new Promise<A>((resolve, reject) => {
      const message = JSON.stringify({ t: 'call', id, channel, args } satisfies ClientMessage)
      if (message.length > MAX_CALL_BYTES / 3 && new TextEncoder().encode(message).byteLength > MAX_CALL_BYTES) {
        reject(Object.assign(new Error('Message is too large. Attach the text as a file or send a smaller message.'), { name: 'TooLarge' }))
        return
      }
      const decision = ['computer:approve', 'computer:answer', 'computer:teachDone', 'computer:setMode'].includes(channel)
      const p: Pending = { id, message, resolve: resolve as (v: unknown) => void, reject, sentIn: null, at: Date.now(), decision }
      this.pending.set(id, p)
      if (this.state === 'online') {
        // A still-open socket may have lost only its uplink. Probe ahead of the
        // prompt so even a large paste cannot hold up its own connectivity check.
        // Leave headroom for a four-second round trip on a heavily throttled link.
        if (channel === 'jobs:send' || channel === 'chat:send' || channel === 'groups:send') this.checkUplink(6000)
        this.sendCall(p)
      }
    })
  }

  /** Back to the front, or the network is back: a connection that may have died quietly is checked now. */
  wake() {
    if (this.closed) return
    // Not up: try again now, without the wait. One still on its way gets a moment (it may have just started).
    if (!this.ws) return this.reconnectNow()
    if (this.ws.readyState === this.WS.CONNECTING) return Date.now() - this.connectedAt > 2000 ? this.reconnectNow() : undefined
    if (this.ws.readyState !== this.WS.OPEN) return this.reconnectNow()
    this.checkUplink(4000)
  }

  private checkUplink(timeoutMs: number) {
    if (this.probe || this.replaying || this.state !== 'online') return
    this.send({ t: 'ping' })
    this.probe = setTimeout(() => this.drop(), timeoutMs)
  }

  private setState(s: Connection) {
    if (s === 'online') this.offlineSince = 0
    else if (this.offlineSince === 0) this.offlineSince = Date.now()
    if (this.state === s) return
    this.state = s
    this.o.onConnection?.(s)
  }

  private send(m: ClientMessage) {
    if (this.ws?.readyState === this.WS.OPEN) this.ws.send(JSON.stringify(m))
  }

  private sendCall(p: Pending) {
    if (this.ws?.readyState !== this.WS.OPEN) return
    p.sentIn = this.epoch
    this.ws.send(p.message)
  }

  // Calls are inserted in id order and only deleted, so the first is always the oldest.
  private get done() {
    return this.pending.keys().next().value ?? this.nextId
  }

  private connect() {
    if (this.closed) return
    let ws: WebSocket
    try {
      ws = new this.WS(this.o.url)
    } catch {
      return this.retry()
    }
    this.ws = ws
    this.connectedAt = Date.now()
    // A connection stuck on its way (the tailnet still waking) is dropped rather than waited on.
    clearTimeout(this.connectTimer)
    this.connectTimer = setTimeout(() => {
      if (this.ws === ws && this.state !== 'online') this.drop()
    }, this.connectTimeoutMs)
    ws.onopen = () => {
      if (this.ws !== ws) return
      this.heard = Date.now()
      this.send({ t: 'hello', client: this.o.client, epoch: this.epoch, seq: this.seq, done: this.done, earlyWelcome: true })
    }
    ws.onmessage = (e: MessageEvent) => {
      if (this.ws !== ws) return
      this.heard = Date.now()
      let m: ServerMessage
      try {
        m = JSON.parse(String(e.data)) as ServerMessage
      } catch {
        return
      }
      if (m && typeof m === 'object') this.receive(m)
    }
    const gone = () => {
      if (this.ws !== ws) return
      this.drop()
    }
    ws.onclose = gone
    // A refused handshake (no longer paired, Tomo gone) may say only this.
    ws.onerror = () => {
      if (ws.readyState !== this.WS.OPEN) gone()
    }
  }

  private receive(m: ServerMessage) {
    if (m.t === 'pong') {
      clearTimeout(this.probe)
      this.probe = undefined
      return
    }
    if (m.t === 'caughtUp') {
      this.replaying = false
      this.seq = m.seq
      return
    }
    if (m.t === 'ev') {
      this.seq = m.seq
      this.o.onEvent(m.channel, m.payload)
      return
    }
    if (m.t === 'ret') {
      const p = this.pending.get(m.id)
      if (!p) return
      this.pending.delete(m.id)
      const r = m.result as IpcResult<unknown>
      if (r.ok) p.resolve(r.value)
      else {
        p.reject(Object.assign(new Error(r.error.message), { name: r.error.tag }))
        if (r.error.tag === 'UnknownOutcome') this.o.onResync()
      }
      return
    }
    if (m.t === 'welcome') {
      // A sleeping tab may have missed every expiry tick while offline.
      this.expire(Date.now())
      const restarted = this.epoch !== null && m.epoch !== this.epoch
      // Calls the last run had and never answered: they may have happened or not, and the new run
      // can't say. They fail, and the page reloads what it shows.
      for (const p of this.pending.values()) {
        if ((p.sentIn !== null && p.sentIn !== m.epoch) || (restarted && p.decision)) {
          this.pending.delete(p.id)
          p.reject(Object.assign(new Error('Tomo restarted before answering. Check whether it went through.'), { name: 'Restarted' }))
        }
      }
      const reload = m.reset !== null || restarted || this.doubt
      clearTimeout(this.connectTimer)
      this.replaying = !!m.replaying
      this.epoch = m.epoch
      this.seq = m.seq
      this.failures = 0
      this.doubt = false
      // Flush before notifying listeners, which may themselves make calls.
      for (const p of this.pending.values()) this.sendCall(p)
      this.setState('online')
      if (reload) this.o.onResync()
      return
    }
    // The computer's ping is answered here, not from a timer: a page in the background has its timers slowed.
    if (m.t === 'ping') this.send({ t: 'pong', done: this.done })
  }

  private drop() {
    this.disconnect()
    this.retry()
  }

  private disconnect() {
    clearTimeout(this.probe)
    this.probe = undefined
    this.replaying = false
    clearTimeout(this.connectTimer)
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    const old = this.ws
    this.ws = null
    if (old) {
      old.onclose = old.onerror = old.onmessage = old.onopen = null
      try {
        old.close()
      } catch {}
    }
  }

  private reconnectNow() {
    this.disconnect()
    if (this.state === 'online') this.setState('connecting')
    this.connect()
  }

  private retry() {
    if (this.closed) return
    this.failures++
    // The first drop tries again at once, quietly; a page that stays off says so.
    this.setState(this.failures > 1 ? 'offline' : 'connecting')
    clearTimeout(this.retryTimer)
    const wait = this.failures === 1 ? 250 : Math.min(this.maxBackoffMs, 500 * 2 ** Math.min(this.failures - 2, 6)) * (0.75 + Math.random() * 0.5)
    this.retryTimer = setTimeout(async () => {
      this.retryTimer = undefined
      if (this.failures >= 3 && this.o.stillPaired && !(await this.o.stillPaired().catch(() => true))) {
        if (!this.closed && !this.ws) this.o.onUnpaired?.()
        return
      }
      if (!this.ws) this.connect()
    }, wait)
  }

  private tick() {
    const now = Date.now()
    // The computer pings every few seconds and this page answers (`receive`): silence means it's gone.
    if (this.ws?.readyState === this.WS.OPEN && now - this.heard > this.silenceMs) return this.drop()
    if (this.state !== 'online') this.expire(now)
  }

  private expire(now: number) {
    // Calls held too long without a connection fail, and the page takes back what it showed for them.
    for (const p of this.pending.values()) {
      // Each later call was queued no earlier, and they share the same drop time.
      if (now - Math.max(p.at, this.offlineSince) < this.offlineLimitMs) break
      this.pending.delete(p.id)
      if (p.sentIn !== null || this.epoch === null) this.doubt = true
      p.reject(offlineError())
    }
  }
}
