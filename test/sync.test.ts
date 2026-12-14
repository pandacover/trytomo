import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect as netConnect } from 'node:net'
import { freePort, listen, until } from './socketKit'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcResult } from '@shared/types'
import { makeRemote, normalizeCode, type RemoteAccess } from '../src/main/remote'
import { echoes } from '../src/main/remoteChannels'
import { type SyncLog, makeSyncLog } from '../src/main/syncLog'
import { acceptWebSocket, frame } from '../src/main/websocket'
import { SyncClient } from '../src/renderer/src/lib/syncClient'

describe('the sync log', () => {
  it('numbers entries in order, and sends a client what came after what it saw, less its own', () => {
    const log = makeSyncLog({ epoch: 'e1' })
    log.publish('chat:event', { n: 1 })
    log.publish('chat:event', { n: 2 }, 'phone')
    log.publish('chat:event', { n: 3 }, 'desk')
    const back = log.since('e1', 1, 'phone')
    expect(Array.isArray(back) && back.map((e) => e.seq)).toEqual([3])
    expect(log.since('e1', 3, 'phone')).toEqual([])
    expect(log.since(null, 0, 'phone')).toEqual([])
    expect(log.since('e0', 1, 'phone')).toBe('restarted')
    expect(log.since('e1', 9, 'phone')).toBe('restarted')
  })
  it("says a client is behind once the log no longer reaches back to what it missed", () => {
    const log = makeSyncLog({ epoch: 'e', maxEntries: 3 })
    for (let i = 0; i < 5; i++) log.publish('chat:event', i)
    expect(log.since('e', 1, 'x')).toBe('behind')
    const back = log.since('e', 2, 'x')
    expect(Array.isArray(back) && back.map((e) => e.seq)).toEqual([3, 4, 5])
  })
  it('keeps nothing while remote access is off, and a page back after that reloads', () => {
    const log = makeSyncLog({ epoch: 'e', keep: false })
    expect(log.publish('chat:event', 1).line).toBe('')
    log.keep(true)
    log.publish('chat:event', 2)
    expect(log.since('e', 0, 'x')).toBe('behind')
    const back = log.since('e', 1, 'x')
    expect(Array.isArray(back) && back.map((e) => e.seq)).toEqual([2])
    log.keep(false)
    expect(log.since('e', 1, 'x')).toBe('behind')
  })
  it('keeps to its size too', () => {
    const log = makeSyncLog({ epoch: 'e', maxBytes: 200 })
    for (let i = 0; i < 20; i++) log.publish('chat:event', 'x'.repeat(40))
    expect(log.since('e', 10, 'x')).toBe('behind')
    expect(Array.isArray(log.since('e', 18, 'x'))).toBe(true)
  })
  it('counts UTF-8 bytes and delivers an oversized event live without retaining it', () => {
    const log = makeSyncLog({ epoch: 'e', maxBytes: 200 })
    const seen: number[] = []
    log.listen((e) => seen.push(e.seq))
    const large = log.publish('chat:event', '界'.repeat(80))
    expect(large.line.length).toBeLessThan(200)
    expect(log.since('e', 0, 'x')).toBe('behind')
    const small = log.publish('chat:event', 'ok')
    expect(log.since('e', 1, 'x')).toEqual([small])
    expect(seen).toEqual([1, 2])
  })
})

/** A WebSocket the way a paired page's browser opens one: with the cookie, from the server's own origin. */
const pagedSocket = (cookie: string, origin: string) =>
  class extends WebSocket {
    constructor(url: string | URL) {
      super(url, { headers: { cookie, origin } } as unknown as string[])
    }
  } as unknown as typeof WebSocket

interface Seen {
  seq: number
  payload: unknown
}

describe('devices over remote access', () => {
  const home = mkdtempSync(join(tmpdir(), 'tomo-sync-'))
  let port = 0
  let base = ''
  let log: SyncLog
  let remote: RemoteAccess
  let cookie = ''
  /** Every handler run: channel, args, and the page that made it. */
  const runs: Array<{ channel: string; args: unknown[]; client: string }> = []
  /** Calls held until the test lets them answer, by channel. */
  const held = new Map<string, () => void>()
  const clients: SyncClient[] = []

  /** main's side, as index.ts has it: a call runs, then what it changed is echoed to the others. */
  const start = async (epoch: string) => {
    log = makeSyncLog({ epoch, maxEntries: 50 })
    const l = log
    remote = makeRemote({
      invoke: async (channel, args, client) => {
        runs.push({ channel, args, client })
        // A slow call: answered when the test says.
        if (channel === 'chat:stop' && args[0] === 'slow') await new Promise<void>((r) => held.set('slow:call', r))
        const value = channel === 'jobs:send' ? { session: { id: 'primary' } } : { channel }
        for (const e of echoes(channel, args, value)) l.publish('chat:event', e, client)
        return { ok: true, value } as IpcResult<unknown>
      },
      log,
      attachment: async () => null,
      artifact: () => undefined,
      page: { dir: home },
      home,
      providers: [],
      heartbeatMs: 100,
      silenceMs: 400
    })
    await remote.apply({ remotePort: port, remoteTailscale: false, remoteCloudflare: false, remoteLan: false, remoteUrls: [`http://127.0.0.1:${port}/`] })
  }

  beforeAll(async () => {
    port = await freePort()
    base = `http://127.0.0.1:${port}`
    await start('run-1')
    const code = normalizeCode((await remote.status()).code)
    const res = await fetch(`${base}/pair?code=${code}`, { redirect: 'manual' })
    cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!
  })
  afterEach(() => {
    for (const c of clients.splice(0)) c.stop()
  })
  afterAll(async () => {
    await remote.close()
    rmSync(home, { recursive: true, force: true })
  })

  let made = 0
  const device = (kind: string, extra: Partial<ConstructorParameters<typeof SyncClient>[0]> = {}) => {
    const name = `${kind}-${++made}-0123456789`
    const seen: Seen[] = []
    const resyncs: number[] = []
    const states: string[] = []
    const c = new SyncClient({
      url: `ws://127.0.0.1:${port}/api/sync`,
      client: name,
      WebSocket: pagedSocket(cookie, base),
      onEvent: (_channel, payload) => seen.push({ seq: (c as unknown as { seq: number }).seq, payload }),
      onResync: () => resyncs.push(Date.now()),
      onConnection: (s) => states.push(s),
      heartbeatMs: 100,
      silenceMs: 400,
      maxBackoffMs: 200,
      ...extra
    })
    c.start()
    clients.push(c)
    return { c, seen, resyncs, states, name }
  }
  /** Cuts the page's connection as a network drop would: the client finds out and reconnects. */
  const drop = (c: SyncClient) => (c as unknown as { ws: WebSocket | null }).ws?.close()

  it('connects, runs calls in order, and answers each', async () => {
    const a = device('phone')
    await until(() => a.c.connection === 'online')
    const answers = await Promise.all([a.c.call('sessions:list', []), a.c.call('sessions:get', ['s1']), a.c.call('chat:stop', ['m1'])])
    expect(answers).toEqual([{ channel: 'sessions:list' }, { channel: 'sessions:get' }, { channel: 'chat:stop' }])
    expect(runs.slice(-3).map((r) => r.channel)).toEqual(['sessions:list', 'sessions:get', 'chat:stop'])
    expect(runs.at(-1)!.client).toBe(a.name)
  })

  it('sends queued calls before a connection listener starts another call', async () => {
    let later: Promise<unknown> | undefined
    const a = device('order', { onConnection: (state) => {
      if (state === 'online') later = a.c.call('sessions:rename', ['s', 'second'])
    } })
    await a.c.call('sessions:rename', ['s', 'first'])
    await later
    expect(runs.filter((r) => r.client === a.name).map((r) => r.args[1])).toEqual(['first', 'second'])
  })

  it('settles pending and future calls when stopped, and can start again', async () => {
    const a = device('stop')
    const pending = a.c.call('sessions:list', [])
    a.c.stop()
    await expect(pending).rejects.toThrow("Can't reach Tomo")
    await expect(a.c.call('sessions:list', [])).rejects.toThrow("Can't reach Tomo")
    expect(a.c.connection).toBe('offline')
    a.c.start()
    await a.c.call('sessions:list', [])
    expect(runs.filter((r) => r.client === a.name)).toHaveLength(1)
  })

  it('refuses what only works at the computer, without running it', async () => {
    const a = device('phone')
    const before = runs.length
    await expect(a.c.call('browser:attach', [1])).rejects.toThrow('built-in browser')
    await expect(a.c.call('made:up', [])).rejects.toThrow()
    await expect(a.c.call('mcp:create', [{ name: 'x', command: 'calc' }])).rejects.toThrow('runs a command')
    expect(runs.length).toBe(before)
    // A server at a URL is fine.
    await a.c.call('mcp:create', [{ name: 'x', transport: 'http', url: 'https://x/' }])
    expect(runs.at(-1)?.channel).toBe('mcp:create')
  })

  it('tells every device the same events in the same order, and not the one that made a change its own echo', async () => {
    const a = device('phone')
    const b = device('laptop')
    await until(() => a.c.connection === 'online' && b.c.connection === 'online')
    const from = log.seq()
    log.publish('chat:event', { type: 'line', messageId: 'm', index: 0, text: 'one' })
    await b.c.call('chat:send', [{ sessionId: 's9' }])
    log.publish('chat:event', { type: 'line', messageId: 'm', index: 1, text: 'two' })
    await until(() => a.seen.filter((s) => s.seq > from).length === 3 && b.seen.filter((s) => s.seq > from).length === 2)
    const aSeqs = a.seen.filter((s) => s.seq > from).map((s) => s.seq)
    const bSeqs = b.seen.filter((s) => s.seq > from).map((s) => s.seq)
    expect(aSeqs).toEqual([from + 1, from + 2, from + 3])
    // b made the change: it skips its own echo, and hears the rest in the same order as a.
    expect(bSeqs).toEqual([from + 1, from + 3])
    expect(a.seen.find((s) => s.seq === from + 2)!.payload).toEqual({ type: 'thread', sessionId: 's9' })
  })

  it('catches a device up on exactly what it missed after a drop, without reloading anything', async () => {
    const a = device('phone')
    const b = device('laptop')
    await until(() => a.c.connection === 'online' && b.c.connection === 'online')
    const runsBefore = runs.length
    const from = log.seq()
    // The phone loses its connection; the reconnect is slowed so the others carry on meanwhile.
    const ws = (a.c as unknown as { ws: WebSocket }).ws
    ;(a.c as unknown as { WS: typeof WebSocket }).WS = pagedSocket('tomo_remote=nope', base)
    ws.close()
    await until(() => a.c.connection !== 'online')
    log.publish('chat:event', { type: 'line', messageId: 'm2', index: 0, text: 'while away 1' })
    await b.c.call('jobs:setStatus', ['j1', 'done'])
    log.publish('chat:event', { type: 'line', messageId: 'm2', index: 1, text: 'while away 2' })
    ;(a.c as unknown as { WS: typeof WebSocket }).WS = pagedSocket(cookie, base)
    await until(() => a.c.connection === 'online', 5000)
    await until(() => a.seen.filter((s) => s.seq > from).length === 3)
    expect(a.seen.filter((s) => s.seq > from).map((s) => s.payload)).toEqual([
      { type: 'line', messageId: 'm2', index: 0, text: 'while away 1' },
      { type: 'jobs' },
      { type: 'line', messageId: 'm2', index: 1, text: 'while away 2' }
    ])
    expect(a.seen.filter((s) => s.seq > from).map((s) => s.seq)).toEqual([from + 1, from + 2, from + 3])
    // Caught up, not reloaded: no resync, and the phone asked for nothing again.
    expect(a.resyncs).toEqual([])
    expect(runs.slice(runsBefore).filter((r) => r.client === a.name)).toEqual([])
  })

  it('holds calls made offline and sends them, in order, once back', async () => {
    const a = device('phone')
    await until(() => a.c.connection === 'online')
    ;(a.c as unknown as { WS: typeof WebSocket }).WS = pagedSocket('tomo_remote=nope', base)
    drop(a.c)
    await until(() => a.c.connection !== 'online')
    const first = a.c.call('sessions:rename', ['s1', 'A'])
    const second = a.c.call('sessions:rename', ['s1', 'B'])
    await Bun.sleep(300)
    expect(runs.filter((r) => r.client === a.name)).toEqual([])
    ;(a.c as unknown as { WS: typeof WebSocket }).WS = pagedSocket(cookie, base)
    await Promise.all([first, second])
    expect(runs.filter((r) => r.client === a.name).map((r) => r.args[1])).toEqual(['A', 'B'])
  })

  it('requests a fresh snapshot when initial reads expired before the first connection', async () => {
    const a = device('initial', { WebSocket: pagedSocket('tomo_remote=nope', base), offlineLimitMs: 60, heartbeatMs: 15 })
    await expect(a.c.call('jobs:primary', [])).rejects.toThrow("Can't reach Tomo")
    ;(a.c as unknown as { WS: typeof WebSocket }).WS = pagedSocket(cookie, base)
    await until(() => a.c.connection === 'online')
    expect(a.resyncs).toHaveLength(1)
    expect(runs.filter(r => r.client === a.name)).toEqual([])
  })

  it('expires stale queued writes on reconnect even when the timer has not run', async () => {
    const a = device('asleep', { offlineLimitMs: 50, heartbeatMs: 60_000 })
    await until(() => a.c.connection === 'online')
    drop(a.c)
    await until(() => a.c.connection !== 'online')
    await expect(a.c.call('sessions:rename', ['s', 'stale'])).rejects.toThrow("Can't reach Tomo")
    await until(() => a.c.connection === 'online')
    expect(runs.filter((r) => r.client === a.name)).toEqual([])
  })

  it('runs a call resent after a drop once, and answers it from that run', async () => {
    const a = device('phone')
    await until(() => a.c.connection === 'online')
    const answer = a.c.call('chat:stop', ['slow'])
    await until(() => held.has('slow:call'))
    // The 200-answer cache must never evict an in-flight operation.
    await Promise.all(Array.from({ length: 201 }, () => a.c.call('sessions:list', [])))
    drop(a.c)
    await until(() => a.c.connection !== 'online')
    // The page resends it on the new connection; the computer is still running the first.
    await until(() => a.c.connection === 'online' && (a.c as unknown as { failures: number }).failures === 0)
    await Bun.sleep(100)
    held.get('slow:call')!()
    held.delete('slow:call')
    expect(await answer).toEqual({ channel: 'chat:stop' })
    expect(runs.filter((r) => r.channel === 'chat:stop' && r.client === a.name)).toHaveLength(1)
  })

  it('answers a call id it has seen from what it ran, not by running it again', async () => {
    const ws = new (pagedSocket(cookie, base))(`ws://127.0.0.1:${port}/api/sync`)
    const got: Array<{ t: string; id?: number }> = []
    ws.onmessage = (e) => got.push(JSON.parse(String(e.data)))
    await new Promise((r) => (ws.onopen = r))
    ws.send(JSON.stringify({ t: 'hello', client: 'raw-client-1', epoch: null, seq: 0 }))
    ws.send(JSON.stringify({ t: 'call', id: 7, channel: 'sessions:rename', args: ['s', 'once'] }))
    ws.send(JSON.stringify({ t: 'call', id: 7, channel: 'sessions:rename', args: ['s', 'once'] }))
    await until(() => got.filter((m) => m.t === 'ret').length === 2)
    expect(runs.filter((r) => r.client === 'raw-client-1')).toHaveLength(1)
    ws.close()
  })

  // REMOTE-12: a page's answers were kept 3 minutes (up to 200, some whole threads) whether it had them or not.
  it('lets go of the answers a page says it has had, once it says so in its hello', async () => {
    const open = async (hello: Record<string, unknown>) => {
      const ws = new (pagedSocket(cookie, base))(`ws://127.0.0.1:${port}/api/sync`)
      const got: Array<{ t: string; result?: IpcResult<unknown> }> = []
      ws.onmessage = (e) => got.push(JSON.parse(String(e.data)))
      await new Promise((r) => (ws.onopen = r))
      ws.send(JSON.stringify({ t: 'hello', client: 'raw-client-2', epoch: null, seq: 0, ...hello }))
      ws.send(JSON.stringify({ t: 'call', id: 1, channel: 'sessions:rename', args: ['s', 'twice'] }))
      await until(() => got.some((m) => m.t === 'ret'))
      ws.close()
      return got.find(m => m.t === 'ret')!.result
    }
    const ran = () => runs.filter((r) => r.client === 'raw-client-2').length
    await open({})
    // Still unanswered as far as the page knows: answered from the first run.
    await open({ done: 1 })
    expect(ran()).toBe(1)
    // The response is gone. A reload uses a new client ID, so this old ID
    // cannot authorize a second execution even if a stale socket retries it.
    expect(await open({ done: 2 })).toMatchObject({ ok: false, error: { tag: 'UnknownOutcome' } })
    expect(ran()).toBe(1)
  })

  it('never repeats a completed write after dropped responses and cache pressure', async () => {
    const a = device('pressure')
    await until(() => a.c.connection === 'online')
    const ws = (a.c as unknown as { ws: WebSocket }).ws
    ws.onmessage = () => {}
    const prompt = a.c.call('jobs:send', [{ text: 'once' }])
    const requests = Array.from({ length: 220 }, () => a.c.call('sessions:list', []))
    await until(() => runs.filter(r => r.client === a.name).length === 221)
    drop(a.c)
    await Promise.all([prompt, ...requests])
    expect(runs.filter(r => r.channel === 'jobs:send' && r.client === a.name)).toHaveLength(1)
  })

  it('rejects a too-large UTF-8 call locally and keeps the next call usable', async () => {
    const a = device('large')
    await expect(a.c.call('chat:send', [{ text: '界'.repeat(3_000_000) }])).rejects.toThrow('too large')
    await a.c.call('sessions:list', [])
    expect(runs.filter(r => r.client === a.name).map(r => r.channel)).toEqual(['sessions:list'])
  })

  it('switches to a snapshot for an oversized replay and delivers the pending prompt', async () => {
    const a = device('large-replay')
    await until(() => a.c.connection === 'online')
    drop(a.c)
    await until(() => a.c.connection !== 'online')
    log.publish('chat:event', { type: 'line', text: 'x'.repeat(128 * 1024) })
    await a.c.call('jobs:send', [{ text: 'send now' }])
    expect(a.resyncs).toHaveLength(1)
    expect(runs.filter(r => r.client === a.name)).toHaveLength(1)
  })

  it('reloads a page that was gone longer than the log reaches back', async () => {
    const a = device('phone')
    await until(() => a.c.connection === 'online')
    ;(a.c as unknown as { WS: typeof WebSocket }).WS = pagedSocket('tomo_remote=nope', base)
    drop(a.c)
    await until(() => a.c.connection !== 'online')
    for (let i = 0; i < 60; i++) log.publish('chat:event', { type: 'jobs' })
    ;(a.c as unknown as { WS: typeof WebSocket }).WS = pagedSocket(cookie, base)
    await until(() => a.resyncs.length === 1, 5000)
    expect(a.c.position.seq).toBe(log.seq())
  })

  it('reloads after Tomo restarted, and fails a call the old run never answered', async () => {
    const a = device('phone')
    await until(() => a.c.connection === 'online')
    const lost = a.c.call('chat:stop', ['slow'])
    await until(() => held.has('slow:call'))
    held.delete('slow:call')
    // Tomo quits and starts again: a new log, a new run, on the same port, with the same pairing code.
    await remote.close()
    await until(() => a.c.connection !== 'online')
    const stale = a.c.call('computer:approve', ['ap_old', true]).catch((e: Error) => e.name)
    await start('run-2')
    expect(await stale).toBe('Restarted')
    await expect(lost).rejects.toThrow('restarted')
    await until(() => a.resyncs.length === 1, 5000)
    expect(a.c.position.epoch).toBe('run-2')
  })

  it("keeps a page whose own timers are slowed (in the background): it answers the computer's pings", async () => {
    // The page never pings by itself here; the server would drop it after 400 ms of silence.
    const a = device('background', { heartbeatMs: 60_000, silenceMs: 60_000 })
    await until(() => a.c.connection === 'online')
    const states = a.states.length
    await Bun.sleep(1200)
    expect(a.c.connection).toBe('online')
    expect(a.states.length).toBe(states)
  })

  it('fails a call that waited too long, counting from the drop rather than from when it was made', async () => {
    const a = device('slowdrop', { offlineLimitMs: 600 })
    await until(() => a.c.connection === 'online')
    const answer = a.c.call('chat:stop', ['slow']).then(() => 'answered', (e: Error) => e.name)
    await until(() => held.has('slow:call'))
    held.delete('slow:call')
    // Older than the limit already, but it was online all along.
    await Bun.sleep(800)
    ;(a.c as unknown as { WS: typeof WebSocket }).WS = pagedSocket('tomo_remote=nope', base)
    drop(a.c)
    const dropped = Date.now()
    expect(await answer).toBe('Offline')
    expect(Date.now() - dropped).toBeGreaterThanOrEqual(500)
  })

  it("lists the pages connected, and drops one that went silent", async () => {
    const a = device('phone')
    await until(() => a.c.connection === 'online')
    await until(() => remote.devices().length >= 1)
    const ws = new (pagedSocket(cookie, base))(`ws://127.0.0.1:${port}/api/sync`)
    await new Promise((r) => (ws.onopen = r))
    ws.send(JSON.stringify({ t: 'hello', client: 'silent-client-1', epoch: null, seq: 0 }))
    const closed = new Promise((r) => (ws.onclose = r))
    await until(() => remote.devices().length === 2)
    // It never pings back: past silenceMs the server lets it go.
    await closed
    await until(() => remote.devices().length === 1)
  })

  it('takes a WebSocket only from a paired page of its own origin', async () => {
    const tries = [
      pagedSocket('', base),
      pagedSocket(cookie, 'https://desk.ts.net'),
      pagedSocket(cookie, 'https://evil.example')
    ]
    for (const WS of tries) {
      const ws = new WS(`ws://127.0.0.1:${port}/api/sync`)
      const opened = await new Promise<boolean>((r) => {
        ws.onopen = () => r(true)
        ws.onerror = () => r(false)
        ws.onclose = () => r(false)
      })
      expect(opened).toBe(false)
    }
  })

  it('closes a malformed sync message without interrupting other devices', async () => {
    const a = device('phone')
    const ws = new (pagedSocket(cookie, base))(`ws://127.0.0.1:${port}/api/sync`)
    await new Promise((r) => (ws.onopen = r))
    const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)))
    ws.send('null')
    expect(await closed).toBe(1008)
    expect(await a.c.call('sessions:list', [])).toEqual({ channel: 'sessions:list' })
  })

  it('sends a page that is no longer paired to the pairing page', async () => {
    let unpaired = 0
    const a = device('phone', {
      WebSocket: pagedSocket('tomo_remote=old', base),
      stillPaired: async () => (await fetch(`${base}/api/ping`, { headers: { cookie: 'tomo_remote=old' } })).status !== 401,
      onUnpaired: () => unpaired++
    })
    await until(() => unpaired === 1, 5000)
    expect(a.c.connection).toBe('offline')
  })
})

describe('the page’s connection', () => {
  it('gives up a connection that never gets through, and tries again', async () => {
    // Takes the connection and never answers: a tailnet still waking.
    const { createServer } = await import('node:net')
    const sockets: unknown[] = []
    const black = createServer((s) => sockets.push(s))
    const port = await listen(black)
    const c = new SyncClient({ url: `ws://127.0.0.1:${port}/api/sync`, client: 'stuck-client-1', onEvent: () => {}, onResync: () => {}, connectTimeoutMs: 200, maxBackoffMs: 100 })
    c.start()
    await until(() => sockets.length >= 2, 5000)
    c.stop()
    black.close()
  })
})

describe('the WebSocket server', () => {
  it('sizes outgoing frames by UTF-8 bytes across both length boundaries', () => {
    for (const size of [0, 125, 126, 65535, 65536]) {
      const text = '界'.repeat(Math.floor(size / 3)) + 'x'.repeat(size % 3)
      const bytes = frame(0x1, text)
      expect(bytes).toEqual(frame(0x1, Buffer.from(text)))
      expect(bytes.length).toBe(size + (size < 126 ? 2 : size < 65536 ? 4 : 10))
      expect(bytes.subarray(bytes.length - size).toString()).toBe(text)
    }
  })

  const handshake = 'GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
  const serve = async (onConn: (conn: NonNullable<ReturnType<typeof acceptWebSocket>>, socket: import('node:stream').Duplex) => void) => {
    const { createServer } = await import('node:http')
    const server = createServer().on('upgrade', (req, socket, head) => {
      const conn = acceptWebSocket(req, socket, head)
      if (conn) onConn(conn, socket)
    })
    const port = await listen(server)
    const sock = netConnect(port, '127.0.0.1')
    await new Promise((r) => sock.once('connect', r))
    sock.write(handshake)
    let response = ''
    for await (const chunk of sock.iterator({ destroyOnReturn: false })) {
      response += chunk.toString()
      if (response.includes('\r\n\r\n')) break
    }
    expect(response).toContain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
    return { server, sock }
  }

  it('reads fragmented, masked messages, answers pings, and sends long messages whole', async () => {
    const got: string[] = []
    const { server, sock } = await serve((conn) => conn.onMessage((t) => {
      got.push(t)
      conn.send('x'.repeat(70_000))
    }))
    let data = Buffer.alloc(0)
    sock.on('data', (c: Buffer) => (data = Buffer.concat([data, c])))
    const masked = (opcode: number, fin: boolean, text: string | Buffer) => {
      const payload = typeof text === 'string' ? Buffer.from(text) : text
      const mask = Buffer.from([1, 2, 3, 4])
      const body = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]!))
      return Buffer.concat([Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | payload.length]), mask, body])
    }
    const split = Buffer.from('hello ü')
    const whole = Buffer.concat([masked(0x1, false, split.subarray(0, -1)), masked(0x9, true, 'p'), masked(0x0, true, split.subarray(-1))])
    // Byte by byte: frames arrive split anywhere.
    for (const b of whole) sock.write(Buffer.from([b]))
    await until(() => got.length === 1 && data.length >= 3 + 10 + 70_000)
    expect(got).toEqual(['hello ü'])
    // The pong for the ping, then the long message with a 64-bit length.
    expect(data.subarray(0, 3)).toEqual(Buffer.from([0x8a, 0x01, 'p'.charCodeAt(0)]))
    const long = data.subarray(3)
    expect(long[0]).toBe(0x81)
    expect(long[1]).toBe(127)
    expect(Number(long.readBigUInt64BE(2))).toBe(70_000)
    sock.destroy()
    server.close()
  })
  // REMOTE-3: upgraded sockets are half open; a peer's FIN left ours open for good.
  it('ends its side when the peer ends its own without a close frame', async () => {
    let socket: import('node:stream').Duplex | undefined
    let closes = 0
    const { sock, server } = await serve((conn, s) => {
      socket = s
      conn.onClose(() => closes++)
    })
    sock.end()
    await until(() => socket?.destroyed === true)
    expect(closes).toBe(1)
    server.close()
  })

  // REMOTE-9: joined chunk by chunk, an 8 MB message took a third of a second.
  it('reads a big message that comes in many small chunks', async () => {
    const got: string[] = []
    const { server, sock } = await serve((conn) => conn.onMessage((t) => got.push(t)))
    const text = 'abcdefgh'.repeat(512 * 1024)
    const payload = Buffer.from(text)
    const mask = Buffer.from([9, 8, 7, 6])
    const head = Buffer.alloc(14)
    head[0] = 0x81
    head[1] = 0x80 | 127
    head.writeBigUInt64BE(BigInt(payload.length), 2)
    mask.copy(head, 10)
    const whole = Buffer.concat([head, Buffer.from(payload.map((b, i) => b ^ mask[i & 3]!))])
    for (let i = 0; i < whole.length; i += 16 * 1024) sock.write(whole.subarray(i, i + 16 * 1024))
    await until(() => got.length === 1, 10_000)
    expect(got[0] === text).toBe(true)
    sock.destroy()
    server.close()
  })
})

describe('a page far behind', () => {
  // REMOTE-1: a catch-up past what a connection may hold cut it off mid-hello, and the page stayed
  // listed with a listener on the log that nothing took away.
  it('is told to reload rather than sent more than its connection holds, and leaves nothing behind', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tomo-behind-'))
    const log = makeSyncLog({ epoch: 'e1' })
    let listening = 0
    const counted: SyncLog = {
      ...log,
      listen: (l) => {
        listening++
        const stop = log.listen(l)
        return () => {
          listening--
          stop()
        }
      }
    }
    const port = await freePort()
    const base = `http://127.0.0.1:${port}`
    const remote = makeRemote({ invoke: async () => ({ ok: true, value: 1 }), log: counted, attachment: async () => null, artifact: () => undefined, page: { dir: home }, home, providers: [] })
    await remote.apply({ remotePort: port, remoteTailscale: false, remoteCloudflare: false, remoteLan: false, remoteUrls: [`${base}/`] })
    const code = normalizeCode((await remote.status()).code)
    const cookie = ((await fetch(`${base}/pair?code=${code}`, { redirect: 'manual' })).headers.get('set-cookie') ?? '').split(';')[0]!
    // Three million characters fit the limit in JS, but nine MiB on the wire do not.
    for (let i = 0; i < 3; i++) log.publish('chat:event', { text: '界'.repeat(1024 * 1024) })
    const ws = new (pagedSocket(cookie, base))(`ws://127.0.0.1:${port}/api/sync`)
    const got: Array<{ t: string; reset?: string | null }> = []
    let closeCode = 0
    ws.onmessage = (e) => got.push(JSON.parse(String(e.data)))
    ws.onclose = (e) => (closeCode = e.code)
    await new Promise((r) => (ws.onopen = r))
    ws.send(JSON.stringify({ t: 'hello', client: 'phone-0123456789', epoch: 'e1', seq: 0 }))
    await until(() => got.some((m) => m.t === 'welcome'))
    expect(got.filter((m) => m.t === 'ev')).toHaveLength(0)
    expect(got.find((m) => m.t === 'welcome')?.reset).toBe('behind')
    expect(remote.devices()).toHaveLength(1)
    ws.close()
    await until(() => remote.devices().length === 0 && listening === 0)
    expect(closeCode).not.toBe(1013)
    await remote.close()
    rmSync(home, { recursive: true, force: true })
  })
})
