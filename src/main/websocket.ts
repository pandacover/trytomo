/**
 * The server's side of a WebSocket (RFC 6455), as much as remote access needs: text messages both
 * ways, pings, closing. No extensions, no binary messages (files go over HTTP). Node has a client
 * but no server, and a package here would be bundled into main (electron.vite.config.ts) with the
 * optional native parts `ws` reaches for.
 */
import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export interface WebSocketConn {
  /** Sends one text message; false once the connection is closing or closed. */
  readonly send: (text: string) => boolean
  readonly close: (code?: number, reason?: string) => void
  /** Bytes written and not yet sent: a device that stopped reading lets this grow. */
  readonly buffered: () => number
  readonly onMessage: (listener: (text: string) => void) => void
  readonly onClose: (listener: () => void) => void
}

/** The handshake's answer key, for the key the client sent. */
export const acceptKey = (key: string) => createHash('sha1').update(key + GUID).digest('base64')

/** One frame, as the server sends it: whole, unmasked. */
export const frame = (opcode: number, payload: Buffer): Buffer => {
  const n = payload.length
  const head = n < 126 ? Buffer.alloc(2) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10)
  head[0] = 0x80 | opcode
  if (n < 126) head[1] = n
  else if (n < 65536) {
    head[1] = 126
    head.writeUInt16BE(n, 2)
  } else {
    head[1] = 127
    head.writeBigUInt64BE(BigInt(n), 2)
  }
  return Buffer.concat([head, payload])
}

/**
 * Takes over an upgrade request's socket as a WebSocket, or answers 400 and returns undefined when
 * it isn't one. Messages over `maxMessage` bytes close the connection (1009).
 */
export const acceptWebSocket = (req: IncomingMessage, socket: Duplex, head: Buffer, maxMessage = 8 * 1024 * 1024): WebSocketConn | undefined => {
  const key = req.headers['sec-websocket-key']
  if (String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket' || typeof key !== 'string' || req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return undefined
  }
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`)
  // A sleeping phone's connection can sit half open for minutes; the protocol's own heartbeat finds it.
  if ('setNoDelay' in socket) (socket as Duplex & { setNoDelay: (on: boolean) => void }).setNoDelay(true)

  const messages: Array<(text: string) => void> = []
  const closes: Array<() => void> = []
  let open = true
  let buffer: Buffer = head.length ? Buffer.from(head) : Buffer.alloc(0)
  // Chunks that came since `buffer` was last read, joined only once there is enough for what
  // `parse` waits on (`need` bytes): a big message in small chunks is joined once, not per chunk.
  let chunks: Buffer[] = []
  let chunkBytes = 0
  let need = 2
  let parts: Buffer[] = []
  let partBytes = 0

  const write = (data: Buffer) => {
    if (!open || socket.destroyed) return false
    socket.write(data)
    return true
  }
  const finish = () => {
    if (!open) return
    open = false
    for (const l of closes) l()
  }
  const close = (code = 1000, reason = '') => {
    if (!open) return
    const body = Buffer.alloc(2 + Buffer.byteLength(reason))
    body.writeUInt16BE(code, 0)
    body.write(reason, 2)
    if (!socket.destroyed) socket.end(frame(0x8, body))
    finish()
    // A peer that never closes its end doesn't hold the socket.
    setTimeout(() => socket.destroy(), 2000).unref?.()
  }

  const parse = () => {
    while (open) {
      if (buffer.length < 2) return void (need = 2)
      const b0 = buffer[0]!
      const b1 = buffer[1]!
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      if ((b0 & 0x70) !== 0 || (b1 & 0x80) === 0) return close(1002, 'protocol error')
      let len = b1 & 0x7f
      let at = 2
      if (len === 126) {
        if (buffer.length < 4) return void (need = 4)
        len = buffer.readUInt16BE(2)
        at = 4
      } else if (len === 127) {
        if (buffer.length < 10) return void (need = 10)
        const big = buffer.readBigUInt64BE(2)
        if (big > BigInt(maxMessage)) return close(1009, 'message too big')
        len = Number(big)
        at = 10
      }
      if (len > maxMessage) return close(1009, 'message too big')
      if (buffer.length < at + 4 + len) return void (need = at + 4 + len)
      const mask = buffer.subarray(at, at + 4)
      const payload = Buffer.from(buffer.subarray(at + 4, at + 4 + len))
      for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i & 3]!
      buffer = buffer.subarray(at + 4 + len)

      if (opcode >= 0x8) {
        if (!fin || len > 125) return close(1002, 'protocol error')
        // The peer closes: answer in kind, and that's the end.
        if (opcode === 0x8) return close(1000)
        if (opcode === 0x9) write(frame(0xa, payload))
        // 0xA, a pong: nothing to do.
        continue
      }
      if (opcode === 0x2) return close(1003, 'text only')
      if (opcode === 0x1 ? parts.length > 0 : opcode === 0x0 ? parts.length === 0 : true) return close(1002, 'protocol error')
      parts.push(payload)
      partBytes += payload.length
      if (partBytes > maxMessage) return close(1009, 'message too big')
      if (!fin) continue
      const text = Buffer.concat(parts).toString('utf8')
      parts = []
      partBytes = 0
      for (const l of messages) l(text)
    }
  }

  socket.on('data', (chunk: Buffer) => {
    chunks.push(chunk)
    chunkBytes += chunk.length
    if (buffer.length + chunkBytes < need) return
    buffer = buffer.length || chunks.length > 1 ? Buffer.concat([buffer, ...chunks]) : chunk
    chunks = []
    chunkBytes = 0
    parse()
  })
  socket.on('close', finish)
  // Upgraded sockets stay half open: a peer that ends its side gets ours ended too.
  socket.on('end', () => {
    finish()
    socket.end()
  })
  socket.on('error', () => {
    finish()
    socket.destroy()
  })
  // Data that came with the upgrade request.
  if (buffer.length) queueMicrotask(parse)

  return {
    send: (text) => write(frame(0x1, Buffer.from(text, 'utf8'))),
    close,
    buffered: () => socket.writableLength,
    onMessage: (l) => void messages.push(l),
    onClose: (l) => void closes.push(l)
  }
}
