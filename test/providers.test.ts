// The ways of reaching Tomo from other devices (main/providers/): each provider's decisions with
// stand-ins for tailscale, cloudflared and the network, and the server listening where the Wi-Fi
// provider asks.
import { describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import type { ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type RemoteConfig, cleanUrl, remoteKey, remoteOn, urlProblem } from '@shared/devices'
import { makeCloudflare, tunnelArgs, tunnelUrl } from '../src/main/providers/cloudflare'
import { makeCustom } from '../src/main/providers/custom'
import { isPrivate, makeLan, privateAddresses } from '../src/main/providers/lan'
import { type Tailnet, makeTailscale } from '../src/main/providers/tailscale'
import type { ProviderEnv } from '../src/main/providers/types'
import { makeRemote, normalizeCode } from '../src/main/remote'
import { makeSyncLog } from '../src/main/syncLog'

const config = (more: Partial<RemoteConfig> = {}): RemoteConfig => ({ remotePort: 8138, remoteTailscale: false, remoteCloudflare: false, remoteLan: false, remoteUrls: [], ...more })
const env = (more: Partial<ProviderEnv> = {}): ProviderEnv => ({ port: 8138, listening: true, bound: [], hostErrors: {}, ...more })
const tick = () => new Promise((r) => setTimeout(r, 10))
const waitFor = async (ok: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms
  while (!(await ok())) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await tick()
  }
}

describe('settings', () => {
  it('runs the server while any way is on', () => {
    expect(remoteOn(config())).toBe(false)
    for (const on of [{ remoteTailscale: true }, { remoteCloudflare: true }, { remoteLan: true }, { remoteUrls: ['https://x/'] }]) expect(remoteOn(config(on))).toBe(true)
  })
  it('cleans a typed address', () => {
    expect(cleanUrl(' tomo.example.com ')).toBe('https://tomo.example.com/')
    expect(cleanUrl('http://10.0.0.5:8138')).toBe('http://10.0.0.5:8138/')
    expect(cleanUrl('https://host/?x=1#y')).toBe('https://host/')
    for (const bad of ['', 'ftp://host', 'https://user:pw@host', 'not a url']) expect(cleanUrl(bad)).toBeUndefined()
  })
  it('turns down an address with a path, and says why: Tomo answers only at the root', () => {
    // Its page asks for /api/sync and /pair, never /tomo/api/sync.
    for (const path of ['https://host/tomo', 'https://host/tomo/?x=1']) {
      expect(cleanUrl(path)).toBeUndefined()
      expect(urlProblem(path)).toContain('/tomo')
    }
    expect(urlProblem('not a url')).toContain('isn’t a web address')
    expect(urlProblem('tomo.example.com')).toBeUndefined()
  })
  it('tells a change to remote access from one that leaves it alone', () => {
    expect(remoteKey(config())).toBe(remoteKey({ ...config(), remoteUrls: [] }))
    for (const more of [{ remoteLan: true }, { remotePort: 9000 }, { remoteUrls: ['https://x/'] }]) expect(remoteKey(config(more))).not.toBe(remoteKey(config()))
  })
})

describe('Wi-Fi', () => {
  it('takes only private IPv4 addresses, not the tailnet or link-local', () => {
    for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.20']) expect(isPrivate(ip)).toBe(true)
    for (const ip of ['100.101.1.2', '169.254.1.1', '172.32.0.1', '8.8.8.8', '127.0.0.1']) expect(isPrivate(ip)).toBe(false)
    const ifaces = {
      wifi: [
        { address: '192.168.1.20', family: 'IPv4', internal: false },
        { address: 'fe80::1', family: 'IPv6', internal: false }
      ],
      ts: [{ address: '100.64.0.7', family: 'IPv4', internal: false }],
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }]
    } as unknown as Parameters<typeof privateAddresses>[0]
    expect(privateAddresses(ifaces)).toEqual(['192.168.1.20'])
  })
  it('asks to listen on the address while on, and gives its link once listening there', async () => {
    const lan = makeLan({ addresses: () => ['192.168.1.20'] })(() => {})
    expect(lan.hosts!(config())).toEqual([])
    expect(lan.hosts!(config({ remoteLan: true }))).toEqual(['192.168.1.20'])
    await lan.apply(config({ remoteLan: true }), env())
    expect((await lan.report(env())).state).toBe('starting')
    expect(await lan.report(env({ bound: ['192.168.1.20'] }))).toMatchObject({ state: 'ready', urls: [{ url: 'http://192.168.1.20:8138/', label: 'Wi-Fi' }] })
    expect(await lan.report(env({ hostErrors: { '192.168.1.20': 'Port 8138 is taken; pick another.' } }))).toMatchObject({ state: 'error', note: 'Port 8138 is taken; pick another.' })
    expect(lan.owns('192.168.1.20')).toBe(true)
  })
})

describe('Tailscale', () => {
  const fake = (t: Partial<Tailnet>) => {
    const runs: string[] = []
    let now: Tailnet = { found: true, running: true, host: 'desk.ts.net', ...t }
    const provider = makeTailscale({
      ask: async () => now,
      serve: (port) => {
        runs.push(`serve ${port}`)
        now = { ...now, url: 'https://desk.ts.net:8443/', busy: false, target: port }
        const r = Promise.resolve({ ok: true, output: '' })
        return { first: r, done: r }
      },
      unserve: async () => void runs.push('unserve')
    })(() => {})
    return { provider, runs, set: (t: Partial<Tailnet>) => (now = { ...now, ...t }) }
  }
  it('serves Tomo when turned on, once', async () => {
    const { provider, runs } = fake({})
    await provider.apply(config({ remoteTailscale: true }), env())
    await provider.apply(config({ remoteTailscale: true }), env())
    expect(runs).toEqual(['serve 8138'])
    expect(await provider.report(env())).toMatchObject({ state: 'ready', urls: [{ url: 'https://desk.ts.net:8443/', label: 'Tailscale' }] })
  })
  it('leaves something else at :8443 alone until asked, then replaces it', async () => {
    const { provider, runs } = fake({ busy: true, target: 3000 })
    await provider.apply(config({ remoteTailscale: true }), env())
    expect(runs).toEqual([])
    expect(await provider.report(env())).toMatchObject({ state: 'action', retry: 'Replace it' })
    await provider.retry(env())
    expect(runs).toEqual(['serve 8138'])
  })
  it('moves its own serve with the port', async () => {
    const { provider, runs, set } = fake({})
    await provider.apply(config({ remoteTailscale: true }), env())
    // Now :8443 points at the old port, which is "something else" to the new one.
    set({ url: undefined, busy: true, target: 8138 })
    await provider.apply(config({ remoteTailscale: true, remotePort: 9000 }), env({ port: 9000 }))
    expect(runs).toEqual(['serve 8138', 'serve 9000'])
  })
  it("takes away only Tomo's own serve when turned off", async () => {
    const a = fake({})
    await a.provider.apply(config({ remoteTailscale: true }), env())
    await a.provider.apply(config(), env())
    expect(a.runs).toEqual(['serve 8138', 'unserve'])
    const b = fake({ busy: true, target: 3000 })
    await b.provider.apply(config({ remoteTailscale: true }), env())
    await b.provider.apply(config(), env())
    expect(b.runs).toEqual([])
  })
  it("says what's missing", async () => {
    const missing = fake({ found: false, running: false })
    await missing.provider.apply(config({ remoteTailscale: true }), env())
    expect(await missing.provider.report(env())).toMatchObject({ state: 'unavailable', openUrl: 'https://tailscale.com/download' })
    const asleep = fake({ running: false })
    await asleep.provider.apply(config({ remoteTailscale: true }), env())
    expect(missing.runs.concat(asleep.runs)).toEqual([])
    expect(await asleep.provider.report(env())).toMatchObject({ state: 'unavailable' })
  })
})

describe('Cloudflare', () => {
  it('finds the address cloudflared prints', () => {
    expect(tunnelUrl('INF |  https://quiet-river-sun-moon.trycloudflare.com  |')).toBe('https://quiet-river-sun-moon.trycloudflare.com')
    expect(tunnelUrl('INF Starting tunnel')).toBeUndefined()
    expect(tunnelArgs(8138)).toEqual(['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:8138'])
  })

  const child = () => {
    const c = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; exitCode: number | null; kill: () => void; killed: boolean }
    c.stdout = new EventEmitter()
    c.stderr = new EventEmitter()
    c.exitCode = null
    c.killed = false
    c.kill = () => {
      c.killed = true
      c.exitCode = 0
      c.emit('exit', 0)
    }
    return c
  }
  it('runs a tunnel while on, ready once Tomo answers at its address, and stops it when off', async () => {
    const started: Array<{ args: string[]; c: ReturnType<typeof child> }> = []
    let answers = false
    const cf = makeCloudflare({
      spawn: (args) => {
        const c = child()
        started.push({ args, c })
        return c as unknown as ChildProcess
      },
      reaches: async () => answers
    })(() => {})
    await cf.apply(config({ remoteCloudflare: true }), env({ listening: false }))
    expect(started).toHaveLength(0)
    await cf.apply(config({ remoteCloudflare: true }), env())
    expect(started.map((s) => s.args)).toEqual([tunnelArgs(8138)])
    expect((await cf.report(env())).state).toBe('starting')
    answers = true
    started[0]!.c.stderr.emit('data', Buffer.from('INF |  https://a-b-c.trycloudflare.com  |\n'))
    await tick()
    expect(await cf.report(env())).toMatchObject({ state: 'ready', urls: [{ url: 'https://a-b-c.trycloudflare.com/', label: 'Cloudflare' }] })
    expect(cf.owns('a-b-c.trycloudflare.com')).toBe(true)
    await cf.apply(config(), env())
    expect(started[0]!.c.killed).toBe(true)
    expect((await cf.report(env())).state).toBe('off')
  })
  it('says cloudflared is missing', async () => {
    const cf = makeCloudflare({
      spawn: () => {
        const c = child()
        setTimeout(() => c.emit('error', Object.assign(new Error('spawn cloudflared ENOENT'), { code: 'ENOENT' })), 1)
        return c as unknown as ChildProcess
      },
      reaches: async () => false
    })(() => {})
    await cf.apply(config({ remoteCloudflare: true }), env())
    await tick()
    expect(await cf.report(env())).toMatchObject({ state: 'unavailable', retry: 'Try again' })
    await cf.close()
  })
})

describe('your own address', () => {
  it("tries each address, and says which reach Tomo", async () => {
    const answers: Record<string, boolean> = { 'https://good.example/': true, 'https://bad.example/': false }
    let changes = 0
    const custom = makeCustom({ reaches: async (u) => answers[u] ?? false })(() => changes++)
    expect((await custom.report(env())).state).toBe('off')
    await custom.apply(config({ remoteUrls: ['https://good.example/', 'https://bad.example/'] }), env())
    await tick()
    expect(changes).toBe(2)
    expect(await custom.report(env())).toMatchObject({
      state: 'ready',
      urls: [
        { url: 'https://good.example/', label: 'good.example', reaches: true },
        { url: 'https://bad.example/', label: 'bad.example', reaches: false }
      ]
    })
    await custom.apply(config({ remoteUrls: ['https://bad.example/'] }), env())
    expect((await custom.report(env())).state).toBe('action')
    expect(custom.owns('bad.example')).toBe(true)
    expect(custom.owns('good.example')).toBe(false)
  })
})

describe('the server, by the Wi-Fi', () => {
  const freePort = () =>
    new Promise<number>((resolve) => {
      const s = createNetServer().listen(0, '127.0.0.1', () => {
        const port = (s.address() as { port: number }).port
        s.close(() => resolve(port))
      })
    })
  // 127.0.0.2 stands for the Wi-Fi's address: another address of this computer. macOS has only 127.0.0.1.
  it.skipIf(process.platform === 'darwin')('listens on the address the Wi-Fi provider asks for too, and stops when it goes off', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tomo-lan-'))
    const remote = makeRemote({ invoke: async () => ({ ok: true, value: null }), log: makeSyncLog(), attachment: async () => null, artifact: () => undefined, page: { dir: home }, home, providers: [makeLan({ addresses: () => ['127.0.0.2'] })] })
    const port = await freePort()
    await remote.apply(config({ remotePort: port, remoteLan: true }))
    const s = await remote.status()
    expect(s.listening).toBe(true)
    expect(s.providers[0]).toMatchObject({ id: 'lan', state: 'ready' })
    expect(s.providers[0]!.links[0]!.pairUrl).toStartWith(`http://127.0.0.2:${port}/pair?code=`)
    expect((await fetch(`http://127.0.0.2:${port}/api/ping`)).headers.get('x-tomo-server')).toBe('1')
    await remote.apply(config({ remotePort: port }))
    expect((await remote.status()).on).toBe(false)
    expect(await fetch(`http://127.0.0.2:${port}/api/ping`).catch(() => 'refused')).toBe('refused')
    expect(await fetch(`http://127.0.0.1:${port}/api/ping`).catch(() => 'refused')).toBe('refused')
    await remote.close()
    rmSync(home, { recursive: true, force: true })
  })

  // REMOTE-2: Node's closeAllConnections leaves upgraded sockets open.
  it.skipIf(process.platform === 'darwin')('cuts off a device on the Wi-Fi when the Wi-Fi goes off, while another way stays on', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tomo-lan-off-'))
    const port = await freePort()
    const remote = makeRemote({ invoke: async () => ({ ok: true, value: null }), log: makeSyncLog(), attachment: async () => null, artifact: () => undefined, page: { dir: home }, home, providers: [makeLan({ addresses: () => ['127.0.0.2'] })] })
    // Your own address keeps the server up on 127.0.0.1.
    const both = config({ remotePort: port, remoteLan: true, remoteUrls: [`http://127.0.0.1:${port}/`] })
    await remote.apply(both)
    const lan = `http://127.0.0.2:${port}`
    const code = normalizeCode((await remote.status()).code)
    const cookie = ((await fetch(`${lan}/pair?code=${code}`, { redirect: 'manual' })).headers.get('set-cookie') ?? '').split(';')[0]!
    const ws = new WebSocket(`ws://127.0.0.2:${port}/api/sync`, { headers: { cookie, origin: lan } } as unknown as string[])
    await new Promise((r) => (ws.onopen = r))
    ws.send(JSON.stringify({ t: 'hello', client: 'phone-0123456789', epoch: null, seq: 0 }))
    await waitFor(() => remote.devices().length === 1)
    const closed = new Promise((r) => (ws.onclose = r))
    await remote.apply({ ...both, remoteLan: false })
    await closed
    expect(ws.readyState).toBe(WebSocket.CLOSED)
    await waitFor(() => remote.devices().length === 0)
    expect((await remote.status()).listening).toBe(true)
    await remote.close()
    rmSync(home, { recursive: true, force: true })
  })

  // REMOTE-7: the address was only looked at again while Settings was open.
  it.skipIf(process.platform === 'darwin')('listens on a new Wi-Fi address by itself, and "Try again" listens again where it failed', async () => {
    const home = mkdtempSync(join(tmpdir(), 'tomo-lan-move-'))
    const port = await freePort()
    let addresses = ['127.0.0.2']
    const remote = makeRemote({ invoke: async () => ({ ok: true, value: null }), log: makeSyncLog(), attachment: async () => null, artifact: () => undefined, page: { dir: home }, home, providers: [makeLan({ addresses: () => addresses })], addressCheckMs: 30 })
    // Something else has the port at the next address.
    const blocker = createNetServer().listen(port, '127.0.0.3')
    await new Promise((r) => blocker.once('listening', r))
    await remote.apply(config({ remotePort: port, remoteLan: true }))
    expect(await fetch(`http://127.0.0.2:${port}/api/ping`).then(() => 'answers')).toBe('answers')
    // Another network: no one opened Settings.
    addresses = ['127.0.0.3']
    await waitFor(async () => (await fetch(`http://127.0.0.2:${port}/api/ping`).catch(() => 'refused')) === 'refused')
    expect((await remote.status()).providers[0]).toMatchObject({ state: 'error', retry: 'Try again' })
    await new Promise((r) => blocker.close(r))
    const s = await remote.retry('lan')
    expect(s.providers[0]).toMatchObject({ state: 'ready' })
    expect(await fetch(`http://127.0.0.3:${port}/api/ping`).then(() => 'answers')).toBe('answers')
    await remote.close()
    rmSync(home, { recursive: true, force: true })
  })
})
