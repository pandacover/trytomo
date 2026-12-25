import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { prewarmResponses } from '../src/main/agent/runtime/client'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask, type ComputerTaskRequest } from '../src/main/computer/run'
import { fakeApi, text, textEvents } from './fakeResponses'
import { useTempDirs } from './kit'
import { withResponsesSocket } from './loopback'
import { screen } from './visual-screen'

const { tempDir } = useTempDirs('tomo-startup-')
const task = () => createComputerTask('Inspect', { desktopMode: 'minimal', concurrent: true, continuousObservation: false })
const request = (token = async () => 'private-fixture'): Omit<ComputerTaskRequest, 'open'> => ({
  auth: { kind: 'login', account: { token, refresh: token, invalidate() {} } },
  sessionsDir: '', signal: AbortSignal.timeout(3500), checkTarget: () => true,
  permissions: { screenshots: true, input: true }
})

async function until(ready: () => boolean) {
  const deadline = performance.now() + 1500
  while (!ready() && performance.now() < deadline) await Bun.sleep(2)
  expect(ready()).toBeTrue()
}

function loopback(run: (sockets: WebSocket[], requests: string[]) => Promise<void>) {
  const sockets: WebSocket[] = []
  const requests: string[] = []
  return withResponsesSocket((send, body) => {
    requests.push(JSON.stringify(body.input))
    textEvents(['Done']).forEach(send)
  }, async () => {
    const local = globalThis.WebSocket
    globalThis.WebSocket = new Proxy(local, {
      construct(target, args) {
        const socket = Reflect.construct(target, args)
        sockets.push(socket)
        return socket
      }
    })
    try {
      await run(sockets, requests)
      await until(() => sockets.every(socket => socket.readyState === WebSocket.CLOSED))
    } finally {
      globalThis.WebSocket = local
    }
  })
}

const ready = (sockets: WebSocket[]) => sockets.length === 2 && sockets.every(s => s.readyState === WebSocket.OPEN)

test('the first desktop decision inherits both input-free handshakes and the latest confirmed guidance', () =>
  loopback(async (sockets, requests) => {
    const diagnostics = await createDiagnostics('windows', tempDir())
    const work = task()
    const frame = screen(40)
    let tokens = 0
    const state = await work.start({
      ...request(async () => { tokens++; await Bun.sleep(15); return 'private-fixture' }), diagnostics,
      async open() {
        await until(() => ready(sockets))
        expect(requests).toBeEmpty()
        work.enqueue('Check the selection')
        return {
          platform: 'windows', async close() {},
          async perform() { expect(requests).toBeEmpty(); return frame }
        }
      }
    })
    expect(state.status).toBe('returned')
    expect(tokens).toBe(1)
    expect(sockets).toHaveLength(2)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toContain('Check the selection')
    expect(requests[0]).toContain(frame.data)
    const raw = readFileSync(join(diagnostics.directory, 'events.jsonl'), 'utf8')
    expect(raw).not.toContain('private-fixture')
    expect(raw).not.toContain(frame.data)
    const sent = raw.trim().split('\n').map(line => JSON.parse(line)).find(e => e.event === 'model.request')
    expect(sent).toMatchObject({ socketReused: true, incremental: false, reuseReason: 'initial' })
    expect(sent.authMs).toBeGreaterThan(0)
    expect(sent.connectMs).toBeGreaterThanOrEqual(0)
    expect(sent.prewarmLeadMs).toBeGreaterThanOrEqual(sent.authMs)
    expect(sent.prepareMs).toBeGreaterThanOrEqual(sent.serializeMs)
  }))

for (const outcome of ['open failure', 'capture failure', 'takeover', 'pause'] as const) {
  test(outcome + ' retires unclaimed sockets with no inference', () => loopback(async (sockets, requests) => {
    const work = task()
    const result = work.start({
      ...request(),
      async open(takeover) {
        await until(() => ready(sockets))
        if (outcome === 'open failure') throw new Error(outcome)
        if (outcome === 'takeover') takeover()
        if (outcome === 'pause') work.pause()
        if (outcome !== 'capture failure') await until(() => sockets.every(s => s.readyState === WebSocket.CLOSED))
        return { platform: 'macos', async close() {}, async perform() { throw new Error('capture failure') } }
      }
    })
    if (outcome === 'open failure' || outcome === 'capture failure') await expect(result).rejects.toThrow(outcome)
    else expect((await result).status).toBe(outcome === 'pause' ? 'paused' : 'takeover')
    expect(requests).toBeEmpty()
  }))
}

test('late authentication cannot create sockets after Stop or transfer them across accounts', () =>
  loopback(async (sockets, requests) => {
    const auth = Promise.withResolvers<string>()
    const work = task()
    const result = await work.start({
      ...request(() => auth.promise),
      async open() {
        work.stop()
        return { platform: 'macos', async close() {}, async perform() { throw new Error('No observation expected') } }
      }
    })
    expect(result.status).toBe('stopped')
    const baseURL = 'http://127.0.0.1'
    const warm = prewarmResponses({ baseURL, credentials: { kind: 'apiKey', key: 'first' }, signal: new AbortController().signal })
    expect(warm.take({ baseURL, credentials: { kind: 'apiKey', key: 'second' },
      steering: { concurrent: true, changed: () => false, async refresh() { return [] }, answer() {} } })).toBeUndefined()
    auth.resolve('late')
    await Bun.sleep(0)
    expect(sockets).toBeEmpty()
    expect(requests).toBeEmpty()
  }))

test('disabled screenshots skip warmup and a target change cancels it before observation', () =>
  loopback(async (sockets, requests) => {
    let tokens = 0
    for (const screenshots of [false, true]) {
      const state = await task().start({
        ...request(async () => { tokens++; return 'private-fixture' }),
        permissions: { screenshots, input: true }, checkTarget: () => false,
        async open() {
          if (screenshots) await until(() => ready(sockets))
          return { platform: 'windows', async close() {}, async perform() { throw new Error('No observation expected') } }
        }
      })
      expect(state.status).toBe('paused')
      expect(tokens).toBe(screenshots ? 1 : 0)
      expect(requests).toBeEmpty()
    }
  }))

test('injected HTTP waits for authorization and reports authentication and encoding separately', async () => {
  const api = fakeApi(text('Done'))
  const diagnostics = await createDiagnostics('macos', tempDir())
  let tokens = 0
  await task().start({
    ...request(async () => { tokens++; return 'private-fixture' }), fetch: api.fetch, diagnostics,
    async open() {
      expect(tokens).toBe(0)
      return { platform: 'macos', async close() {}, async perform() { expect(tokens).toBe(0); return screen(30) } }
    }
  })
  expect(tokens).toBe(1)
  expect(api.requests).toHaveLength(1)
  const raw = readFileSync(join(diagnostics.directory, 'events.jsonl'), 'utf8')
  const sent = raw.trim().split('\n').map(line => JSON.parse(line)).find(e => e.event === 'model.request')
  expect(sent).toMatchObject({ transport: 'http', authMs: expect.any(Number), serializeMs: expect.any(Number) })
  expect(sent).not.toHaveProperty('connectMs')
})
