import { afterEach, expect, test } from 'bun:test'
import { exchange, ResponseSockets } from '../src/main/agent/runtime/websocket'
import { within } from '../src/main/bounded'

const cleanup: (() => void)[] = []
afterEach(() => { for (const finish of cleanup.splice(0)) finish() })

async function until(condition: () => boolean) {
  const deadline = performance.now() + 1000
  while (!condition() && performance.now() < deadline) await Bun.sleep(1)
  expect(condition()).toBeTrue()
}

function fixture(timeout = 2000) {
  const pool = new ResponseSockets()
  const peers = new Set<Bun.ServerWebSocket<unknown>>()
  const headers: Headers[] = []
  const messages: string[] = []
  let sender: Bun.ServerWebSocket<unknown> | undefined
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req, server) {
      headers.push(req.headers)
      if (!server.upgrade(req)) return new Response(null, { status: 400 })
    },
    websocket: {
      open(ws) { peers.add(ws) },
      message(ws, data) { sender = ws; messages.push(String(data)) },
      close(ws) { peers.delete(ws) }
    }
  })
  const connect = () => pool.connect(`ws://127.0.0.1:${server.port}/responses`,
    { authorization: 'Bearer fixture', 'user-agent': 'tomo/test' }, true, timeout)
  cleanup.push(() => { pool.close(); void server.stop(true) })
  return { pool, peers, headers, messages, connect, sender: () => sender }
}

test('prewarm authenticates two independent sockets without sending input and replenishes once per replacement', async () => {
  const { pool, connect, peers, headers, messages } = fixture()
  const original = connect()
  await until(() => peers.size === 2 && original.readyState === WebSocket.OPEN)
  expect(connect()).toBe(original)
  expect(messages).toEqual([])
  original.send('initial')
  await until(() => messages.length === 1)
  pool.replace()
  expect(pool.current).not.toBe(original)
  expect(pool.current?.readyState).toBe(WebSocket.OPEN)
  await until(() => peers.size === 3)
  expect(messages).toEqual(['initial'])
  pool.current!.send('replacement')
  await until(() => messages.length === 2)
  expect(original.readyState).toBe(WebSocket.OPEN)
  expect(messages).toEqual(['initial', 'replacement'])
  pool.ready()
  pool.ready()
  await until(() => headers.length === 3 && peers.size === 2 && original.readyState === WebSocket.CLOSED)
  expect(headers.map(h => [h.get('authorization'), h.get('user-agent')]))
    .toEqual(Array(3).fill(['Bearer fixture', 'tomo/test']))
  pool.close()
  await until(() => !peers.size)
})

test('successive invalidations before any acknowledgement use warm sockets and retire every older generation', async () => {
  const { pool, connect, peers, headers, messages } = fixture()
  const first = connect()
  await until(() => peers.size === 2 && first.readyState === WebSocket.OPEN)
  first.send('a')
  await until(() => messages.length === 1)
  pool.replace()
  for (const message of ['b', 'c', 'd']) {
    const next = pool.current!
    await until(() => peers.size === 3 && next.readyState === WebSocket.OPEN)
    expect(connect()).toBe(next)
    next.send(message)
    await until(() => messages.at(-1) === message)
    pool.replace()
    expect(pool.current?.readyState).toBe(WebSocket.OPEN)
    expect(pool.current).not.toBe(next)
    await until(() => peers.size === 3 && headers.length === messages.length + 2)
    expect(next.readyState).toBe(WebSocket.OPEN)
  }
  expect(headers).toHaveLength(6)
  expect(messages).toEqual(['a', 'b', 'c', 'd'])
  pool.close()
  await until(() => !peers.size)
})

test('a slow refresh bounds obsolete socket lifetime and leaves the promoted spare ready', async () => {
  const { pool, connect, peers } = fixture(100)
  const old = connect()
  await until(() => peers.size === 2 && old.readyState === WebSocket.OPEN)
  const closed = Promise.withResolvers<void>()
  old.onclose = () => closed.resolve()
  pool.replace()
  await within(closed.promise, 1000, 'Retiring a stalled generation')
  expect(pool.current?.readyState).toBe(WebSocket.OPEN)
  await until(() => peers.size === 2)
  pool.close()
  await until(() => !peers.size)
})

test('a lost spare leaves the active request alone and reconnects on demand', async () => {
  const { pool, connect, peers, headers, messages, sender } = fixture()
  const old = connect()
  await until(() => peers.size === 2 && old.readyState === WebSocket.OPEN)
  old.send('old')
  await until(() => messages.length === 1)
  for (const peer of peers) if (peer !== sender()) peer.close()
  await until(() => peers.size === 1)
  old.send('still open')
  await until(() => messages.length === 2)
  pool.replace()
  expect(pool.current).toBeUndefined()
  expect(headers).toHaveLength(2)
  const fresh = connect()
  await until(() => fresh.readyState === WebSocket.OPEN && peers.size === 3)
  expect(headers).toHaveLength(4)
  pool.close()
  await until(() => !peers.size)
})

test('a successful ordinary request replenishes a lost spare without a reconnect loop', async () => {
  const { pool, connect, peers, headers, sender } = fixture()
  const current = connect()
  await until(() => peers.size === 2 && current.readyState === WebSocket.OPEN)
  current.send('active')
  await until(() => !!sender())
  for (const peer of peers) if (peer !== sender()) peer.close()
  await until(() => peers.size === 1)
  // The peer can observe close before the Bun client receives it.
  await Bun.sleep(25)
  expect(headers).toHaveLength(2)
  pool.ready()
  pool.ready()
  await until(() => peers.size === 2)
  expect(headers).toHaveLength(3)
  expect(pool.current).toBe(current)
})

test('cancelling before exchange starts cannot send or wait on connecting sockets', async () => {
  const { pool, connect, peers, messages } = fixture()
  const active = connect()
  const stop = new AbortController()
  const frames = exchange(active, 'revoked', stop.signal, 2000, 2000, () => {})
  stop.abort()
  await expect(frames.next()).rejects.toMatchObject({ name: 'AbortError' })
  pool.close()
  await until(() => active.readyState === WebSocket.CLOSED && !peers.size)
  expect(messages).toEqual([])
})
