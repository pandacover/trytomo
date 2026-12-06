/**
 * Remote access: Tomo on the user's phone or another computer. Off until Settings › Devices turns
 * on a way of reaching it (providers/: Tailscale, a Cloudflare tunnel, the Wi-Fi, an address the
 * user runs); any number at once. It runs while one is on, and starts, moves and stops as the
 * settings change.
 *
 * It listens on 127.0.0.1, and on the private network addresses too while the Wi-Fi provider is
 * on; the others carry 127.0.0.1 to where devices are. A device pairs once by scanning a QR code
 * Settings shows (a link to one of those addresses, holding the pairing code) or typing the code,
 * and keeps a token of its own as a cookie (never the code: plain-HTTP Wi-Fi can be overheard); the
 * code is one for all of them, and a new one signs every device out.
 *
 * The computer is the one source of truth and every device is a client of it. The page is Tomo's
 * own renderer; where the window's preload gives it `window.api` over IPC, the page's lib/web.ts
 * gives it the same over one WebSocket, /api/sync (@shared/sync has the protocol): calls go up in
 * the order the page made them, and everything main tells the windows comes down from the sync log
 * (syncLog.ts), numbered, so every device hears it in the same order and one that dropped off is
 * sent what it missed. Files go over plain HTTP. What only works at the computer (the built-in
 * browser, Point, save dialogs, opening files there) is refused (remoteChannels.ts).
 *
 * No cross-site requests: HTTP calls need an `x-tomo` header, which another site's page can't send
 * without a preflight this server never answers, and a WebSocket must come from this server's own
 * origin (zero's page, at the same host on 443, would carry the cookie: cookies ignore ports).
 *
 * No Electron here, so tests drive it with stand-ins.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { extname, join, resolve, sep } from 'node:path'
import type { IpcResult, ProviderId, ProviderStatus, RemoteDevice, RemoteStatus } from '@shared/types'
import { type RemoteConfig, remoteOn } from '@shared/devices'
import { type MakeProvider, type Provider, type ProviderEnv, defaultProviders } from './providers'
import { type ClientMessage, HEARTBEAT_MS, SILENCE_MS, type ServerMessage } from '@shared/sync'
import { qrSvg } from './qr'
import { COMMAND_CHANNELS, commandRefusal, refusal } from './remoteChannels'
import type { McpServerView } from '@shared/mcp'
import type { Entry, SyncLog } from './syncLog'
import { type WebSocketConn, acceptWebSocket } from './websocket'

export interface RemoteDeps {
  /**
   * Runs a channel's handler as the window's call would, args and all (ipc.ts), for the page
   * `client`: what the call changed is echoed to everyone else.
   */
  readonly invoke: (channel: string, args: unknown[], client: string) => Promise<IpcResult<unknown>>
  /** What main tells the windows, numbered (index.ts publishes into it). */
  readonly log: SyncLog
  /** An attachment's bytes, for /attachments/<id>; null when there is none. */
  readonly attachment: (id: string) => Promise<{ data: Uint8Array; mime: string } | null>
  /** A published artifact's page and the policy it runs under (protocols.ts). */
  readonly artifact: (id: string) => { html: string; csp: string } | undefined
  /** Tomo's page: the built renderer folder, or the dev server electron-vite runs (proxied). */
  readonly page: { readonly dir: string } | { readonly devUrl: string }
  /** Where the pairing code is kept (remote.json): Tomo's data folder. */
  readonly home: string
  /** Told when a device pairs, connects or goes, or a provider moves on, for Settings on the computer. */
  readonly onChange?: () => void
  /** The ways of reaching Tomo (providers/); stand-ins in tests. */
  readonly providers?: MakeProvider[]
  /** Heartbeat timings; shorter in tests. */
  readonly heartbeatMs?: number
  readonly silenceMs?: number
  /** How often the Wi-Fi's address is looked at while that provider is on; shorter in tests. */
  readonly addressCheckMs?: number
}

export interface RemoteAccess {
  /** Starts, moves or stops the server and its providers for these settings. */
  readonly apply: (next: RemoteConfig) => Promise<void>
  readonly status: () => Promise<RemoteStatus>
  readonly newCode: () => Promise<RemoteStatus>
  /** A provider's "Try again". */
  readonly retry: (id: ProviderId) => Promise<RemoteStatus>
  /** The pages connected now. */
  readonly devices: () => RemoteDevice[]
  readonly close: () => Promise<void>
}

/** No 0/o, 1/l/i: a code read off one screen and typed into another. 31^12, about 60 bits. */
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'
const CODE_LENGTH = 12
export const newCode = (): string => Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
/** What a person typed, as the code is kept: case, spaces and dashes don't matter. */
export const normalizeCode = (typed: string): string => typed.toLowerCase().replace(/[^a-z0-9]/g, '')
export const showCode = (code: string): string => code.match(/.{1,4}/g)?.join('-') ?? code

/** zero's is zero_remote; cookies don't keep to a port, and both live at this machine's name. */
const COOKIE = 'tomo_remote'
/** What puts Tomo on a home screen: served before pairing (browsers often ask without the cookie), as it holds nothing private. */
const PUBLIC = /^\/icon\.png$/
/**
 * Wrong codes answered a minute, from everyone together; past it they're turned away unread. The
 * right code always pairs, so a stranger on a public tunnel can't lock the owner out. That means
 * the limit doesn't slow a guesser who keeps going: the code's 60 bits are what keep it safe.
 */
const TRIES_PER_MINUTE = 10
/** Paired devices kept at once: a browser that cleared its cookies pairs again as a new one. */
const MAX_SESSIONS = 50
/** An upload from the page (Attachments' audio limit; a longer video attaches on the computer). */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon'
}

const MANIFEST = JSON.stringify({
  name: 'Tomo',
  short_name: 'Tomo',
  start_url: '/',
  display: 'standalone',
  background_color: '#09090a',
  theme_color: '#09090a',
  icons: [{ src: '/icon.png', sizes: '512x512', type: 'image/png' }]
})

/** A device as a person names it, from its browser's user agent: "Safari on iPhone". */
export const deviceName = (ua: string): string => {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /CrOS/.test(ua) ? 'Chromebook'
    : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : ''
  const browser = /EdgA?\/|EdgiOS/.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /OPR\/|OPiOS/.test(ua) ? 'Opera'
    : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : ''
  return browser && os ? `${browser} on ${os}` : browser || os || 'A device'
}

const cookieOf = (req: IncomingMessage): string => {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === COOKIE) return v.join('=')
  }
  return ''
}
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** Headers every answer carries: no framing by other sites, no sniffing. */
const BASE = {
  'x-frame-options': 'SAMEORIGIN',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  // Says it's Tomo answering: Settings tries an address with it (providers/custom.ts).
  'x-tomo-server': '1'
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { ...BASE, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** A body's bytes, or undefined past `limit`. */
const readBody = (req: IncomingMessage, limit: number) =>
  new Promise<Buffer | undefined>((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        resolve(undefined)
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => resolve(undefined))
  })

/** The bytes as an ArrayBuffer of their own, as IPC hands a handler one. */
const arrayBuffer = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** The one page an unpaired device gets: a field for the code. Plain HTML, no script. */
const pairPage = (message?: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f5f3f1" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#09090a" media="(prefers-color-scheme: dark)">
<link rel="icon" href="/icon.png"><link rel="apple-touch-icon" href="/icon.png">
<title>Pair with Tomo</title>
<style>
  :root { color-scheme: light dark; --bg: #f5f3f1; --ink: #1c1917; --muted: #78716c; --line: #d6d3d1; --accent: #1c1917; --on: #fff; }
  @media (prefers-color-scheme: dark) { :root { --bg: #09090a; --ink: #e7e5e4; --muted: #a8a29e; --line: #292524; --accent: #e7e5e4; --on: #09090a; } }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: var(--bg); color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
  main { width: min(360px, 100% - 40px); }
  img { width: 56px; height: 56px; border-radius: 14px; margin-bottom: 14px; }
  h1 { font-size: 26px; margin: 0 0 6px; letter-spacing: -0.02em; }
  p { color: var(--muted); margin: 0 0 18px; }
  input { box-sizing: border-box; width: 100%; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; background: none; color: inherit; font: 500 20px/1.2 ui-monospace, monospace; letter-spacing: .08em; text-align: center; }
  button { width: 100%; margin-top: 12px; padding: 12px; border: 0; border-radius: 12px; background: var(--accent); color: var(--on); font: 600 16px/1 system-ui, sans-serif; }
  .err { color: #d4473b; }
</style></head>
<body><main>
  <img src="/icon.png" alt="">
  <h1>Pair with Tomo</h1>
  <p>On your computer, open Tomo's Settings, then Remote access. Scan its QR code with this device's camera, or type the code it shows here. You pair once; this browser stays paired.</p>
  ${message ? `<p class="err" role="alert">${escapeHtml(message)}</p>` : ''}
  <form method="post" action="/pair">
    <input name="code" aria-label="Pairing code" placeholder="xxxx-xxxx-xxxx" autocomplete="one-time-code" autocapitalize="none" autocorrect="off" spellcheck="false" required autofocus>
    <button type="submit">Pair</button>
  </form>
</main></body></html>`

/** A file of the built renderer, never one outside it. */
const inside = (dir: string, name: string): string | undefined => {
  const root = resolve(dir)
  const file = resolve(root, name)
  return file.startsWith(root + sep) ? file : undefined
}

export const makeRemote = (deps: RemoteDeps): RemoteAccess => {
  const file = join(deps.home, 'remote.json')
  const load = () => {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { code?: unknown; sessions?: unknown }
      const c = normalizeCode(String(saved.code ?? ''))
      if (c.length === CODE_LENGTH) return { code: c, sessions: Array.isArray(saved.sessions) ? saved.sessions.filter((h): h is string => typeof h === 'string') : [] }
    } catch {}
    return undefined
  }
  const saved = load()
  let code = saved?.code ?? ''
  /**
   * The paired devices' cookies, hashed: each device gets a random token of its own when it pairs.
   * Oldest first; the oldest go past MAX_SESSIONS.
   */
  const sessions: string[] = saved?.sessions.slice(-MAX_SESSIONS) ?? []
  const save = () => writeFileSync(file, JSON.stringify({ code, sessions }, null, 2))
  const hashed = (token: string) => createHash('sha256').update(token).digest('hex')
  const isPaired = (req: IncomingMessage) => {
    const token = cookieOf(req)
    return token !== '' && sessions.includes(hashed(token))
  }
  /** A new device's token, kept (hashed) until a new code signs every device out. */
  const newSession = () => {
    const token = randomBytes(32).toString('base64url')
    sessions.push(hashed(token))
    sessions.splice(0, Math.max(0, sessions.length - MAX_SESSIONS))
    save()
    return token
  }

  /** A server for each address it listens on: 127.0.0.1, and the Wi-Fi's while that provider is on. */
  const servers = new Map<string, Server>()
  const hostErrors: Record<string, string> = {}
  let config: RemoteConfig = { remotePort: 0, remoteTailscale: false, remoteCloudflare: false, remoteLan: false, remoteUrls: [] }
  let on = false
  const LOCAL = '127.0.0.1'
  /** Pages connected over /api/sync, and Vite's live-reload sockets in development. */
  const pages = new Map<WebSocketConn, RemoteDevice & { client: string }>()
  /** Upgraded sockets, by the address they came in on: they outlive their server's close. */
  const sockets = new Map<Duplex, string>()
  const failures: number[] = []
  let paired: RemoteStatus['paired']
  const changed = () => deps.onChange?.()

  const pair = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    let typed = url.searchParams.get('code') ?? ''
    if (req.method === 'POST') typed = new URLSearchParams((await readBody(req, 4096))?.toString('utf8') ?? '').get('code') ?? ''
    const now = Date.now()
    while (failures.length && failures[0]! < now - 60_000) failures.shift()
    const page = (status: number, message?: string) => {
      res.writeHead(status, {
        ...BASE,
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
      })
      res.end(pairPage(message))
    }
    if (!typed && isPaired(req)) {
      res.writeHead(303, { ...BASE, location: '/', 'cache-control': 'no-store' })
      return res.end()
    }
    if (!typed) return page(200)
    if (!same(normalizeCode(typed), code)) {
      if (failures.length >= TRIES_PER_MINUTE) return page(429, 'Too many wrong codes. Wait a minute, then try again.')
      failures.push(now)
      return page(401, "That code isn't the one Tomo shows. Check it and try again.")
    }
    paired = { device: deviceName(String(req.headers['user-agent'] ?? '')), at: new Date().toISOString() }
    changed()
    // Paired already (the QR link opened again): its token stays, and no new one crowds out the others.
    if (isPaired(req)) {
      res.writeHead(303, { ...BASE, location: '/', 'cache-control': 'no-store' })
      return res.end()
    }
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
    // A year; Lax so a link to Tomo from another app still arrives signed in.
    res.writeHead(303, { ...BASE, location: '/', 'cache-control': 'no-store', 'set-cookie': `${COOKIE}=${newSession()}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}` })
    res.end()
  }

  /**
   * The calls each page made, by the id it gave them, for a while: a call resent after a dropped
   * connection gets the answer of the run it already had, never a second run (a message sent twice).
   * Kept by the page, not the connection, as the resend comes on a new one.
   */
  const ran = new Map<string, { calls: Map<number, Promise<IpcResult<unknown>>>; seen: number }>()
  const RAN_PER_CLIENT = 200
  /** A resend comes within the page's offline limit of the drop (a minute): answers are kept a while past that, then let go (some are whole threads). */
  const KEEP_ANSWER_MS = 3 * 60_000
  const RAN_IDLE_MS = 10 * 60_000
  const run = (client: string, id: number, channel: string, args: unknown[]): Promise<IpcResult<unknown>> => {
    const now = Date.now()
    for (const [c, r] of ran) if (now - r.seen > RAN_IDLE_MS) ran.delete(c)
    const mine = ran.get(client) ?? { calls: new Map(), seen: now }
    ran.set(client, mine)
    mine.seen = now
    const had = mine.calls.get(id)
    if (had) return had
    const result: Promise<IpcResult<unknown>> = (async (): Promise<IpcResult<unknown>> => {
      const no = refusal(channel) ?? (COMMAND_CHANNELS.has(channel) ? await commandRefusal(channel, args, () => mcpServers(client)) : undefined)
      return no ? { ok: false, error: { tag: 'Remote', message: no } } : deps.invoke(channel, args, client)
    })().catch((e: unknown) => ({ ok: false, error: { tag: 'Defect', message: String(e instanceof Error ? e.message : e) } }))
    mine.calls.set(id, result)
    void result.then(() => setTimeout(() => mine.calls.delete(id), KEEP_ANSWER_MS).unref?.())
    // Ids only grow: the oldest go first.
    if (mine.calls.size > RAN_PER_CLIENT) mine.calls.delete(mine.calls.keys().next().value!)
    return result
  }
  const mcpServers = async (client: string): Promise<McpServerView[] | undefined> => {
    const r = await deps.invoke('mcp:list', [], client)
    return r.ok && Array.isArray(r.value) ? (r.value as McpServerView[]) : undefined
  }
  /** The page has the answers of its calls below `done` (its hello says): they won't be asked for again. */
  const forget = (client: string, done: unknown) => {
    const mine = ran.get(client)
    if (!mine || !Number.isSafeInteger(done)) return
    for (const id of [...mine.calls.keys()]) if (id < (done as number)) mine.calls.delete(id)
  }

  /** A page whose connection stopped taking what is written to it: past this, it's cut off, and catches up when it's back. */
  const MAX_BUFFERED = 8 * 1024 * 1024
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS
  const silenceMs = deps.silenceMs ?? SILENCE_MS

  /** One page's connection: hello first, then calls; the log's entries go down as they're published. */
  const sync = (conn: WebSocketConn, req: IncomingMessage) => {
    let client: string | undefined
    let unlisten: (() => void) | undefined
    let heard = Date.now()
    let closed = false
    const send = (m: ServerMessage | string) => {
      if (conn.buffered() > MAX_BUFFERED) return conn.close(1013, 'too far behind')
      conn.send(typeof m === 'string' ? m : JSON.stringify(m))
    }
    const beat = setInterval(() => {
      if (Date.now() - heard > silenceMs) return conn.close(1001, 'silent')
      send({ t: 'ping' })
    }, heartbeatMs)
    beat.unref?.()
    conn.onClose(() => {
      closed = true
      clearInterval(beat)
      unlisten?.()
      if (pages.delete(conn)) changed()
    })
    conn.onMessage((text) => {
      heard = Date.now()
      let m: ClientMessage
      try {
        m = JSON.parse(text) as ClientMessage
      } catch {
        return conn.close(1007, 'not JSON')
      }
      if (m.t === 'ping') return send({ t: 'pong' })
      if (m.t === 'hello') {
        if (client !== undefined || typeof m.client !== 'string' || !/^[\w-]{8,64}$/.test(m.client)) return conn.close(1008, 'bad hello')
        client = m.client
        forget(client, m.done)
        const device = deviceName(String(req.headers['user-agent'] ?? ''))
        // All in this one turn: what it missed, then where the log is, then live entries; nothing published in between.
        let missed = deps.log.since(typeof m.epoch === 'string' ? m.epoch : null, Number(m.seq) || 0, client)
        // More than the connection may hold: it reloads instead of being cut off halfway through.
        if (Array.isArray(missed) && missed.reduce((n, e) => n + e.line.length, conn.buffered()) > MAX_BUFFERED) missed = 'behind'
        if (Array.isArray(missed)) for (const e of missed) send(e.line)
        const reset = missed === 'restarted' || missed === 'behind' ? missed : null
        send({ t: 'welcome', epoch: deps.log.epoch, seq: deps.log.seq(), reset, device })
        // Cut off while catching up: it's gone, and isn't listed or told anything more.
        if (closed) return
        const mine = client
        unlisten = deps.log.listen((e: Entry) => {
          if (e.origin !== mine) send(e.line)
        })
        pages.set(conn, { client, device, since: new Date().toISOString(), via: viaOf(req) })
        changed()
        return
      }
      if (m.t === 'call') {
        if (client === undefined) return conn.close(1008, 'hello first')
        if (!Number.isSafeInteger(m.id) || typeof m.channel !== 'string' || !Array.isArray(m.args)) return conn.close(1008, 'bad call')
        const id = m.id
        void run(client, id, m.channel, m.args).then((result: IpcResult<unknown>) => send({ t: 'ret', id, result }))
      }
    })
  }

  /** The origin a page of this server has, as the browser names it: the host it asked for, through Tailscale or not. */
  const sameOrigin = (req: IncomingMessage) => {
    const origin = req.headers.origin
    if (!origin) return false
    let host: string
    try {
      host = new URL(origin).host
    } catch {
      return false
    }
    const asked = [req.headers['x-forwarded-host'], req.headers.host].flatMap((h) => (typeof h === 'string' ? h.split(',').map((x) => x.trim()) : []))
    return asked.includes(host)
  }

  const answer = (res: ServerResponse, r: IpcResult<unknown>) => json(res, 200, r)
  const refuse = (res: ServerResponse, message: string) => answer(res, { ok: false, error: { tag: 'Remote', message } })

  /** Bytes from the page: a file it attaches, or speech to write down. Everything else goes over /api/sync. */
  const api = async (req: IncomingMessage, res: ServerResponse, rest: string) => {
    const m = req.method ?? 'GET'
    if (m === 'GET' && rest === 'ping') return json(res, 200, { ok: true })
    if (req.headers['x-tomo'] !== '1') return json(res, 403, { error: "not from Tomo's page" })
    if (m !== 'POST' || (rest !== 'upload' && rest !== 'transcribe')) return json(res, 404, { error: 'not found' })
    const client = String(req.headers['x-tomo-client'] ?? '')
    const bytes = await readBody(req, MAX_UPLOAD_BYTES)
    if (bytes === undefined) return refuse(res, `Files up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB attach from here; attach a bigger one on the computer.`)
    const mime = String(req.headers['content-type'] ?? 'application/octet-stream')
    if (rest === 'transcribe') return answer(res, await deps.invoke('stt:transcribe', [arrayBuffer(bytes), mime], client))
    let name = ''
    try {
      name = decodeURIComponent(String(req.headers['x-file-name'] ?? ''))
    } catch {}
    return answer(res, await deps.invoke('attachments:add', [{ name: name || 'file', mime, data: arrayBuffer(bytes) }], client))
  }

  /** An attachment: shown if it's a picture or something to play (with ranges, which Safari wants for media), saved otherwise, never run. */
  const attachment = async (req: IncomingMessage, res: ServerResponse, id: string, url: URL) => {
    const a = await deps.attachment(id)
    if (!a) return json(res, 404, { error: 'no such file' })
    const download = url.searchParams.get('download')
    const inline = download === null && /^(image\/(png|jpeg|gif|webp|avif)|audio\/|video\/)/.test(a.mime)
    const total = a.data.byteLength
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''))
    let start = 0
    let end = total - 1
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, total - Number(range[2]))
      end = range[1] && range[2] ? Math.min(Number(range[2]), total - 1) : total - 1
      if (start > end || start >= total) {
        res.writeHead(416, { ...BASE, 'content-range': `bytes */${total}` })
        return res.end()
      }
    }
    const partial = range !== null && (start > 0 || end < total - 1)
    res.writeHead(partial ? 206 : 200, {
      ...BASE,
      'content-type': inline ? a.mime : 'application/octet-stream',
      'content-length': String(end - start + 1),
      'accept-ranges': 'bytes',
      ...(partial ? { 'content-range': `bytes ${start}-${end}/${total}` } : {}),
      'cache-control': 'private, max-age=86400',
      'content-security-policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
      'content-disposition': `${inline ? 'inline' : 'attachment'}${download ? `; filename*=UTF-8''${encodeURIComponent(download)}` : ''}`
    })
    res.end(Buffer.from(a.data.buffer, a.data.byteOffset + start, end - start + 1))
  }

  /** An artifact, under its own policy and in a sandbox even when opened by itself: an opaque origin that can't reach Tomo. */
  const artifact = (res: ServerResponse, id: string) => {
    const a = deps.artifact(id)
    if (!a) return json(res, 404, { error: 'Artifact expired; reopen it from the chat.' })
    res.writeHead(200, {
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `${a.csp}; sandbox allow-scripts allow-forms allow-modals allow-pointer-lock`
    })
    res.end(a.html)
  }

  const sendFile = async (res: ServerResponse, name: string) => {
    if ('devUrl' in deps.page) return undefined
    const path = inside(deps.page.dir, name)
    const bytes = path ? await readFile(path).catch(() => undefined) : undefined
    if (!bytes) return json(res, 404, { error: 'not found' })
    // Vite names built assets by their content: they never change under one name.
    const cached = name.startsWith('assets/') || name.endsWith('.png')
    res.writeHead(200, { ...BASE, 'content-type': MIME[extname(name)] ?? 'application/octet-stream', 'cache-control': cached ? 'max-age=604800, immutable' : 'no-store' })
    res.end(bytes)
  }

  /** In development the page comes from electron-vite's dev server, as the window's does; its host is told it's asked for itself. */
  const devTarget = (devUrl: string, req: IncomingMessage) => {
    const target = new URL(devUrl)
    const headers = { ...req.headers, host: target.host }
    delete headers.cookie
    if (headers.origin) headers.origin = target.origin
    return { target, headers }
  }
  const proxy = (req: IncomingMessage, res: ServerResponse, devUrl: string) => {
    const { target, headers } = devTarget(devUrl, req)
    const out = httpRequest({ hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers)
      up.pipe(res)
    })
    out.on('error', (e) => json(res, 502, { error: `the dev server didn't answer: ${e.message}` }))
    req.pipe(out)
  }
  /** Vite's live reload in development, over a WebSocket of its own. */
  const hmr = (req: IncomingMessage, socket: Duplex, head: Buffer, devUrl: string, host: string) => {
    const { target, headers } = devTarget(devUrl, req)
    sockets.set(socket, host)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    const out = httpRequest({ hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers })
    out.on('upgrade', (up, upSocket, upHead) => {
      const lines = [`HTTP/1.1 ${up.statusCode} ${up.statusMessage}`]
      for (let i = 0; i < up.rawHeaders.length; i += 2) lines.push(`${up.rawHeaders[i]}: ${up.rawHeaders[i + 1]}`)
      socket.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (upHead.length) socket.write(upHead)
      if (head.length) upSocket.write(head)
      upSocket.pipe(socket).pipe(upSocket)
      upSocket.on('error', () => socket.destroy())
      socket.on('close', () => upSocket.destroy())
    })
    out.on('response', () => socket.destroy())
    out.on('error', () => socket.destroy())
    out.end()
  }
  /** A WebSocket: the page's sync connection, or Vite's in development. Only from a paired page of this server. */
  const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer, host: string) => {
    const path = new URL(req.url ?? '/', 'http://tomo').pathname
    if (!isPaired(req) || !sameOrigin(req)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      return
    }
    if (path === '/api/sync') {
      const conn = acceptWebSocket(req, socket, head)
      if (!conn) return
      sockets.set(socket, host)
      socket.on('close', () => sockets.delete(socket))
      return sync(conn, req)
    }
    if ('devUrl' in deps.page) return hmr(req, socket, head, deps.page.devUrl, host)
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://tomo')
    const path = url.pathname
    const m = req.method ?? 'GET'
    if (path === '/pair') return pair(req, res, url)
    if (m === 'GET' && path === '/manifest.webmanifest') {
      res.writeHead(200, { ...BASE, 'content-type': MIME['.webmanifest']!, 'cache-control': 'no-store' })
      return res.end(MANIFEST)
    }
    const paired = isPaired(req)
    if (m === 'GET' && PUBLIC.test(path) && 'dir' in deps.page) return sendFile(res, path.slice(1))
    if (!paired && !PUBLIC.test(path)) {
      if (path.startsWith('/api/')) return json(res, 401, { error: "this device isn't paired with Tomo; reload to pair it" })
      if (path !== '/' && path !== '/index.html') return json(res, 404, { error: 'not found' })
      return pair(req, res, url)
    }
    if (path.startsWith('/api/')) return api(req, res, path.slice('/api/'.length))
    const [, first, id] = path.split('/')
    if (m === 'GET' && first === 'attachments' && id) return attachment(req, res, decodeURIComponent(id), url)
    if (m === 'GET' && first === 'artifact' && id) return artifact(res, id)
    if ('devUrl' in deps.page) return proxy(req, res, deps.page.devUrl)
    // The page's own files, as the window gets them.
    const name = path === '/' ? 'index.html' : decodeURIComponent(path.slice(1))
    if (m !== 'GET' || /(^|\/)\.|\\/.test(name) || /(^|\/)(computer-overlay|video-worker)\.html$/.test(name)) return json(res, 404, { error: 'not found' })
    return sendFile(res, name)
  }

  /** Every page's connection ends: the next one asks it to pair again, when the code changed. */
  const signOutStreams = () => {
    for (const conn of [...pages.keys()]) conn.close(1008, 'signed out')
    pages.clear()
    for (const s of sockets.keys()) s.destroy()
    sockets.clear()
    changed()
  }
  const providers: Provider[] = (deps.providers ?? defaultProviders()).map((make) => make(changed))

  const env = (): ProviderEnv => ({
    port: config.remotePort,
    listening: servers.has(LOCAL),
    bound: [...servers.keys()].filter((h) => h !== LOCAL),
    hostErrors: { ...hostErrors }
  })

  const stopAll = () =>
    Promise.all(
      [...servers].map(
        ([host, s]) =>
          new Promise<void>((done) => {
            servers.delete(host)
            s.close(() => done())
            s.closeAllConnections()
          })
      )
    )
  const listen = (host: string, port: number) =>
    new Promise<void>((done) => {
      const s = createServer((req, res) => {
        handle(req, res).catch((e: unknown) => {
          if (!res.headersSent) json(res, 500, { error: String(e instanceof Error ? e.message : e) })
          else res.end()
        })
      })
      s.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => upgrade(req, socket, head, host))
      s.once('error', (e: NodeJS.ErrnoException) => {
        hostErrors[host] = e.code === 'EADDRINUSE' ? `Port ${port} is taken; pick another.` : `Can't listen on ${host}:${port}: ${e.message}`
        done()
      })
      s.listen(port, host, () => {
        servers.set(host, s)
        delete hostErrors[host]
        done()
      })
    })

  /** The addresses to listen on for these settings: 127.0.0.1, and what providers ask for. */
  const hostsFor = (c: RemoteConfig) => (remoteOn(c) ? [LOCAL, ...new Set(providers.flatMap((p) => p.hosts?.(c) ?? []))] : [])
  let listeningOn: string[] = []
  let listeningPort = 0

  // Settings change one at a time, in order; one that failed doesn't stop the ones after it.
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <A>(f: () => Promise<A>): Promise<A> => {
    const next = queue.then(f)
    queue = next.catch((e: unknown) => console.warn(`[remote] ${String(e)}`))
    return next
  }
  const moved = (hosts: string[]) => hosts.length !== listeningOn.length || hosts.some((h) => !listeningOn.includes(h))

  /** While the Wi-Fi is on, its address is looked at now and then: a laptop that changes networks listens on the new one. */
  let addressCheck: ReturnType<typeof setInterval> | undefined
  const watchAddresses = (watch: boolean) => {
    if (!watch) {
      clearInterval(addressCheck)
      addressCheck = undefined
      return
    }
    addressCheck ??= setInterval(() => {
      // On a timer nothing waits on: what goes wrong is logged, never thrown (apply logs its own).
      try {
        if (on && moved(hostsFor(config))) apply(config).catch(() => {})
      } catch (e) {
        console.warn(`[remote] ${String(e)}`)
      }
    }, deps.addressCheckMs ?? 30_000)
    addressCheck.unref?.()
  }

  const applyNow = async (next: RemoteConfig) => {
    config = { ...next, remoteUrls: [...next.remoteUrls] }
    on = remoteOn(next)
    const hosts = hostsFor(next)
    watchAddresses(on && next.remoteLan)
    const same = !moved(hosts) && next.remotePort === listeningPort
    // Unchanged settings don't retry a port that was taken: turning it off and on again does.
    if (!same || (on && servers.size === 0 && Object.keys(hostErrors).length === 0)) {
      // A device that turned something off, or moved the port, gets its answer before its connection goes.
      if (servers.size && next.remotePort !== listeningPort) await new Promise((r) => setTimeout(r, 1000))
      if (next.remotePort !== listeningPort || !on) {
        if (!on || servers.size) signOutStreams()
        await stopAll()
        for (const k of Object.keys(hostErrors)) delete hostErrors[k]
      } else {
        // Same port: only the addresses that came or went (the Wi-Fi turned on or off, or changed).
        for (const [h, s] of [...servers]) if (!hosts.includes(h)) {
          servers.delete(h)
          s.close()
          s.closeAllConnections()
          // closeAllConnections leaves upgraded sockets be: a device on the Wi-Fi would keep its connection.
          for (const [socket, host] of sockets) if (host === h) socket.destroy()
        }
        for (const k of Object.keys(hostErrors)) if (!hosts.includes(k)) delete hostErrors[k]
      }
      // The log keeps events only while devices may connect.
      deps.log.keep(on)
      if (on && !code) {
        // The first time something is turned on, there's a code.
        code = newCode()
        save()
      }
      for (const h of hosts) if (!servers.has(h)) await listen(h, next.remotePort)
      listeningOn = hosts
      listeningPort = next.remotePort
    }
    const e = env()
    await Promise.all(providers.map((p) => p.apply(config, e).catch((err: unknown) => console.warn(`[remote] ${p.id}: ${String(err)}`))))
  }
  const apply = (next: RemoteConfig) => serial(() => applyNow(next))

  /** How a page came in, from the host it asked for. */
  const viaOf = (req: IncomingMessage) => {
    const hostPort = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0]!.trim()
    const host = hostPort.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
    if (host === LOCAL || host === 'localhost') return 'This computer'
    return providers.find((p) => p.owns(host))?.name ?? host
  }

  /** One row a page, newest first; a phone with two tabs open shows twice. */
  const devices = (): RemoteDevice[] => [...pages.values()].map(({ device, since, via }) => ({ device, since, via })).reverse()

  const status = async (): Promise<RemoteStatus> => {
    await queue
    // The Wi-Fi's address changed since (another network): listen on the new one.
    if (on && moved(hostsFor(config))) await apply(config)
    const e = env()
    const reports = await Promise.all(providers.map((p) => p.report(e)))
    const list: ProviderStatus[] = reports.map(({ urls, ...r }) => ({
      ...r,
      // The link a phone's camera opens: Tomo, paired.
      links: code
        ? urls.map((u) => {
            const pairUrl = `${u.url}pair?code=${code}`
            return { ...u, pairUrl, qr: qrSvg(pairUrl) }
          })
        : []
    }))
    const local = hostErrors[LOCAL]
    return {
      on,
      port: config.remotePort,
      listening: servers.has(LOCAL),
      ...(local ? { error: local } : {}),
      code: showCode(code),
      local: `http://127.0.0.1:${config.remotePort}/`,
      providers: list,
      ...(paired ? { paired } : {}),
      devices: devices()
    }
  }

  return {
    apply,
    status,
    devices,
    newCode: async () => {
      await queue
      code = newCode()
      paired = undefined
      sessions.length = 0
      save()
      // Paired devices hold the old code: their streams end, and their next call asks them to pair again.
      signOutStreams()
      return status()
    },
    retry: async (id) => {
      const p = providers.find((x) => x.id === id)
      await serial(async () => {
        // An address that came since is listened on, and one that failed is tried again.
        if (on && moved(hostsFor(config))) await applyNow(config)
        for (const h of on ? (p?.hosts?.(config) ?? []) : [])
          if (!servers.has(h)) {
            delete hostErrors[h]
            await listen(h, config.remotePort)
          }
        await p?.retry(env())
      })
      return status()
    },
    close: async () => {
      await queue
      watchAddresses(false)
      await Promise.all(providers.map((p) => p.close()))
      signOutStreams()
      await stopAll()
    }
  }
}
