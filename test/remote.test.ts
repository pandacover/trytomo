import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { freePort, listen } from './socketKit'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import type { IpcResult } from '@shared/types'
import { CALLS } from '@shared/calls'
import type { RemoteConfig } from '@shared/devices'
import { deviceName, makeRemote, normalizeCode, type RemoteAccess, showCode } from '../src/main/remote'
import { enableLink, serveArgs, servedUrl, servesOther } from '../src/main/providers/tailscale'
import type { MakeProvider } from '../src/main/providers/types'
import { normalizeSettings } from '../src/main/services/SettingsStore'
import { CHANNELS, SYNCED, commandRefusal, echoes, refusal } from '../src/main/remoteChannels'
import type { McpServerView } from '@shared/mcp'
import { makeSyncLog } from '../src/main/syncLog'

const config = (port: number, more: Partial<RemoteConfig> = {}): RemoteConfig => ({ remotePort: port, remoteTailscale: true, remoteCloudflare: false, remoteLan: false, remoteUrls: [], ...more })
const off = (port: number) => config(port, { remoteTailscale: false })
/** A provider that is ready at one address while Tomo listens: Tailscale, as the tests see it. */
const fakeTailnet: MakeProvider = () => {
  let on = false
  return {
    id: 'tailscale',
    name: 'Tailscale',
    apply: async (c) => void (on = c.remoteTailscale),
    report: async (env) => ({ id: 'tailscale', on, state: on && env.listening ? 'ready' : 'off', note: '', urls: on && env.listening ? [{ url: 'https://desk.ts.net:8443/', label: 'Tailscale' }] : [] }),
    retry: async () => {},
    close: async () => {},
    owns: (h) => h.endsWith('.ts.net')
  }
}

describe("tailscale serve's config", () => {
  const bg = JSON.stringify({ TCP: { '443': { HTTPS: true } }, Web: { 'desk.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8137' } } }, 'desk.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8138' } } } } })
  it('names the https address that forwards to our port, beside zero', () => {
    expect(servedUrl(bg, 8138)).toBe('https://desk.ts.net:8443/')
    expect(servedUrl(bg, 8137)).toBe('https://desk.ts.net/')
    expect(servedUrl(bg, 9000)).toBeUndefined()
    expect(servedUrl('not json', 8138)).toBeUndefined()
  })
  it("knows Tomo's tailnet port is taken by something else, and not by zero on 443", () => {
    expect(servesOther(bg, 8138)).toBe(false)
    expect(servesOther(bg, 9000)).toBe(true)
    const zeroOnly = JSON.stringify({ Web: { 'desk.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8137' } } } } })
    expect(servesOther(zeroOnly, 8138)).toBe(false)
    expect(servesOther('junk', 8138)).toBe(false)
  })
  it('serves on 8443, leaving 443 to zero', () => {
    expect(serveArgs(8138)).toEqual(['serve', '--bg', '--https=8443', 'http://127.0.0.1:8138'])
  })
  it('finds the link Tailscale gives to turn HTTPS on', () => {
    expect(enableLink('To enable, visit:\n\n   https://login.tailscale.com/f/serve?node=n1\n')).toBe('https://login.tailscale.com/f/serve?node=n1')
    expect(enableLink('error')).toBeUndefined()
  })
})

describe('codes and devices', () => {
  it('reads a typed code however it was typed', () => {
    expect(normalizeCode(' AB2c-DEF3 ghj4 ')).toBe('ab2cdef3ghj4')
    expect(showCode('ab2cdef3ghj4')).toBe('ab2c-def3-ghj4')
  })
  it('names a device by its browser', () => {
    expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1')).toBe('Safari on iPhone')
    expect(deviceName('curl/8.0')).toBe('A device')
  })
})

describe('what a paired device may call', () => {
  // Every handler main has must be decided on: a call added later can't reach a phone by default.
  const source = readFileSync(join(import.meta.dir, '../src/main/ipc.ts'), 'utf8')
  const point = readFileSync(join(import.meta.dir, '../src/main/computer/point.ts'), 'utf8')
  const handlers = [
    ...source.matchAll(/^ {2}'([a-zA-Z]+:[a-zA-Z]+)':/gm),
    ...source.matchAll(/^handlers\['([a-zA-Z]+:[a-zA-Z]+)'\]/gm),
    ...source.matchAll(/ipcMain\.handle\('([a-zA-Z]+:[a-zA-Z]+)'/g),
    ...point.matchAll(/ipcMain\.handle\('([a-zA-Z]+:[a-zA-Z]+)'/g)
  ].map((m) => m[1]!)
  it('covers all forwarded calls and requires a remote policy for every handler', () => {
    expect(handlers.filter((c) => !(c in CHANNELS))).toEqual([])
    const calls = Object.entries(CALLS).flatMap(([ns, methods]) => Object.keys(methods).map((m) => `${ns}:${m}`))
    expect(calls.filter((c) => !handlers.includes(c))).toEqual([])
  })
  it('refuses what only works at the computer, and anything it does not know', () => {
    for (const c of ['skills:demonstrate', 'browser:attach', 'browser:setPanelSession', 'sessions:exportLog', 'computer:point', 'settings:openConfigFile', 'updates:install', 'remote:newCode', 'chatgpt:signIn', 'mcp:openFile', 'made:up'])
      expect(refusal(c)).toBeString()
    for (const c of ['chat:send', 'jobs:send', 'sessions:get', 'computer:approve', 'asks:answer']) expect(refusal(c)).toBeUndefined()
  })
  // REMOTE-10: CHANNELS['constructor'] is Object's, and looked allowed.
  it("knows no channel by an object's own names, and takes bytes over HTTP only", () => {
    for (const c of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'attachments:add', 'stt:transcribe']) expect(refusal(c)).toBeString()
    expect(echoes('constructor', [], null)).toEqual([])
  })
  // REMOTE-5: a device could define and run any command on the computer as an MCP server.
  it('lets a device add and change servers at a URL, never a command the computer runs', async () => {
    const server = (id: string, more: Partial<McpServerView>): McpServerView =>
      ({ id, name: id, note: '', enabled: true, transport: 'stdio', command: 'npx', args: ['-y', 'pkg'], url: '', env: [{ key: 'TOKEN', set: true }], headers: [], access: 'ask', toolAccess: {}, bots: 'all', tools: null, lastCheck: null, createdAt: 0, updatedAt: 0, ...more }) as McpServerView
    const servers = [server('cmd', {}), server('web', { transport: 'http', command: '', args: [], env: [], url: 'https://x/' })]
    const no = (channel: string, ...args: unknown[]) => commandRefusal(channel, args, async () => servers)
    // Adding
    expect(await no('mcp:create', { name: 'a', transport: 'http', url: 'https://y/' })).toBeUndefined()
    expect(await no('mcp:create', { name: 'a', command: 'calc' })).toBeString()
    expect(await no('mcp:create', { name: 'a', transport: 'stdio', command: 'calc' })).toBeString()
    // A kind Tomo doesn't know is dropped (ipc.ts mcpInput), leaving stdio: it counts as none.
    for (const transport of ['bogus', 0, 'HTTP']) {
      expect(await no('mcp:create', { name: 'a', transport, command: 'calc' })).toBeString()
      expect(await no('mcp:update', 'cmd', { transport, command: 'calc' })).toBeString()
    }
    expect(await no('mcp:import', JSON.stringify({ mcpServers: { a: { url: 'https://y/' } } }))).toBeUndefined()
    expect(await no('mcp:import', JSON.stringify({ mcpServers: { a: { url: 'https://y/' }, b: { command: 'calc' } } }))).toBeString()
    // Changing: the form resends the command as it was, and that's fine.
    expect(await no('mcp:update', 'cmd', { name: 'renamed', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'], env: [{ key: 'TOKEN' }] })).toBeUndefined()
    expect(await no('mcp:update', 'cmd', { enabled: false })).toBeUndefined()
    expect(await no('mcp:update', 'cmd', { command: 'calc' })).toBeString()
    expect(await no('mcp:update', 'cmd', { args: ['-y', 'other'] })).toBeString()
    expect(await no('mcp:update', 'cmd', { env: [{ key: 'TOKEN', value: 'new' }] })).toBeString()
    expect(await no('mcp:update', 'cmd', { env: [{ key: 'TOKEN' }, { key: 'NODE_OPTIONS', value: '' }] })).toBeString()
    expect(await no('mcp:update', 'cmd', { transport: 'http', url: 'https://z/' })).toBeUndefined()
    expect(await no('mcp:update', 'web', { url: 'https://w/', headers: [] })).toBeUndefined()
    expect(await no('mcp:update', 'web', { transport: 'stdio', command: 'calc' })).toBeString()
    // Testing runs the command.
    expect(await no('mcp:test', 'cmd')).toBeString()
    expect(await no('mcp:test', 'web')).toBeUndefined()
    // The list unread: nothing is known of the server, so no.
    expect(await commandRefusal('mcp:test', ['web'], async () => undefined)).toBeString()
  })
  it('echoes what a call changed to the other places Tomo is open', () => {
    expect(echoes('chat:send', [{ sessionId: 's1' }], null)).toEqual([{ type: 'thread', sessionId: 's1' }])
    for (const op of ['create', 'update', 'archive', 'newTopic']) {
      expect(echoes('groups:' + op, [], { session: { id: 'g' } })).toEqual([{ type: 'thread', sessionId: 'g' }, { type: 'sessions' }])
    }
    // A running discussion already emits its own progress to all connected devices.
    expect(echoes('groups:send', [{ sessionId: 'g' }], null)).toEqual([])
    expect(echoes('groups:changeMemory', ['g', { type: 'save', body: 'Private' }], null)).toEqual([{ type: 'group-memory', sessionId: 'g' }])
    expect(echoes('groups:memory', ['g'], null)).toEqual([])
    expect(echoes('jobs:send', [{}], { session: { id: 'p' } })).toEqual([{ type: 'thread', sessionId: 'p' }, { type: 'jobs' }])
    expect(echoes('sessions:markRead', ['s1'], null)).toEqual([{ type: 'sessions' }])
    expect(echoes('sessions:update', ['s1', { effort: 'high' }], null)).toEqual([{ type: 'thread', sessionId: 's1' }, { type: 'bots' }])
    expect(echoes('sessions:update', ['s1', { effort: null }], null)).toEqual([{ type: 'thread', sessionId: 's1' }])
    expect(echoes('sessions:get', ['s1'], null)).toEqual([])
    expect(SYNCED.has('browser:event')).toBe(false)
  })
})

describe('remote settings', () => {
  it('is off on port 8138 by default, and keeps only real ports', () => {
    expect(normalizeSettings({})).toMatchObject({ remotePort: 8138, remoteTailscale: false, remoteCloudflare: false, remoteLan: false, remoteUrls: [] })
    expect(normalizeSettings({ remoteTailscale: true, remotePort: 9100 })).toMatchObject({ remoteTailscale: true, remotePort: 9100 })
    for (const bad of [80, 70000, 8138.5, '9100']) expect(normalizeSettings({ remotePort: bad }).remotePort).toBe(8138)
  })
  it('keeps own addresses clean, once each, and drops what is not one', () => {
    expect(normalizeSettings({ remoteUrls: ['tomo.example.com', 'https://tomo.example.com/', 'http://10.0.0.2:8138', 'ftp://x', '', 'not a url', 7] }).remoteUrls).toEqual(['https://tomo.example.com/', 'http://10.0.0.2:8138/'])
    expect(normalizeSettings({ remoteUrls: 'x' }).remoteUrls).toEqual([])
  })
})

describe('the server', () => {
  const home = mkdtempSync(join(tmpdir(), 'tomo-remote-'))
  const dir = join(home, 'renderer')
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Tomo</title>')
  writeFileSync(join(dir, 'assets', 'index-abc.js'), 'console.log(1)')
  writeFileSync(join(dir, 'computer-overlay.html'), 'overlay')
  writeFileSync(join(home, 'secret.txt'), 'secret')

  const calls: Array<{ channel: string; args: unknown[]; client: string }> = []
  const invoke = async (channel: string, args: unknown[], client: string): Promise<IpcResult<unknown>> => {
    calls.push({ channel, args, client })
    return { ok: true, value: { channel, n: args.length } }
  }
  const log = makeSyncLog()
  let changes = 0
  const paired: string[] = []
  let remote: RemoteAccess
  let port = 0
  let base = ''
  let cookie = ''

  beforeAll(async () => {
    port = await freePort()
    base = `http://127.0.0.1:${port}`
    remote = makeRemote({
      invoke,
      log,
      attachment: async (id) => (id === 'pic' ? { data: new TextEncoder().encode('0123456789'), mime: 'image/png' } : null),
      artifact: (id) => (id === 'art' ? { html: '<p>hi</p>', csp: "default-src 'none'" } : undefined),
      page: { dir },
      home,
      onChange: () => changes++,
      providers: [fakeTailnet]
    })
  })
  afterAll(async () => {
    await remote.close()
    rmSync(home, { recursive: true, force: true })
  })

  const code = async () => normalizeCode((await remote.status()).code)
  const api = (path: string, init: RequestInit = {}, withCookie = true) =>
    fetch(`${base}/api/${path}`, { ...init, headers: { ...(withCookie ? { cookie } : {}), 'x-tomo': '1', ...(init.headers as Record<string, string>) } })

  it("doesn't listen while it's off", async () => {
    expect((await remote.status()).listening).toBe(false)
    expect(await fetch(base).catch(() => 'refused')).toBe('refused')
  })

  it('listens once on, and an unpaired browser gets only the pairing page', async () => {
    await remote.apply(config(port))
    const s = await remote.status()
    expect(s).toMatchObject({ on: true, listening: true, local: `${base}/` })
    const link = s.providers.find((p) => p.id === 'tailscale')!.links[0]!
    expect(link.pairUrl).toBe(`https://desk.ts.net:8443/pair?code=${await code()}`)
    expect(link.qr).toStartWith('<svg')
    expect((await fetch(`${base}/api/ping`)).headers.get('x-tomo-server')).toBe('1')
    const page = await fetch(base)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Pair with Tomo')
    expect((await api('upload', { method: 'POST', body: 'x' })).status).toBe(401)
    expect((await fetch(`${base}/assets/index-abc.js`)).status).toBe(404)
    expect((await fetch(`${base}/attachments/pic`)).status).toBe(404)
    expect(calls).toHaveLength(0)
  })

  it('refuses a wrong code, then pairs with the right one and sets the cookie', async () => {
    const wrong = await fetch(`${base}/pair`, { method: 'POST', body: new URLSearchParams({ code: 'aaaa-bbbb-cccc' }) })
    expect(wrong.status).toBe(401)
    const typed = showCode(await code()).toUpperCase()
    const right = await fetch(`${base}/pair`, { method: 'POST', body: new URLSearchParams({ code: typed }), redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile Safari/537.36', 'x-forwarded-proto': 'https' } })
    expect(right.status).toBe(303)
    const set = right.headers.get('set-cookie') ?? ''
    expect(set).toContain('HttpOnly')
    expect(set).toContain('Secure')
    cookie = set.split(';')[0]!
    expect(cookie).toStartWith('tomo_remote=')
    // A token of its own, not the code: plain-HTTP Wi-Fi can be overheard, and the code pairs anything.
    expect(cookie).not.toContain(await code())
    expect((await fetch(`${base}/api/ping`, { headers: { cookie: `tomo_remote=${await code()}` } })).status).toBe(401)
    expect(changes).toBeGreaterThan(0)
    expect((await remote.status()).paired?.device).toBe('Chrome on Android')
  })

  it('serves the page and its files to a paired browser, and nothing outside them', async () => {
    const page = await fetch(base, { headers: { cookie } })
    expect(await page.text()).toContain('<title>Tomo</title>')
    const js = await fetch(`${base}/assets/index-abc.js`, { headers: { cookie } })
    expect(js.headers.get('content-type')).toContain('javascript')
    expect(js.headers.get('cache-control')).toContain('immutable')
    for (const path of ['/..%2fsecret.txt', '/assets/..%2f..%2fsecret.txt', '/computer-overlay.html', '/.env'])
      expect((await fetch(`${base}${path}`, { headers: { cookie } })).status).toBe(404)
  })

  it('takes an upload as bytes, and hands the handler an ArrayBuffer', async () => {
    const noHeader = await fetch(`${base}/api/upload`, { method: 'POST', headers: { cookie }, body: new Uint8Array([1]) })
    expect(noHeader.status).toBe(403)
    const res = await api('upload', { method: 'POST', headers: { 'content-type': 'image/png', 'x-file-name': encodeURIComponent('pic ü.png'), 'x-tomo-client': 'phone-tab-1' }, body: new Uint8Array([1, 2, 3]) })
    expect(((await res.json()) as IpcResult<unknown>).ok).toBe(true)
    const call = calls.at(-1)!
    expect(call.channel).toBe('attachments:add')
    expect(call.client).toBe('phone-tab-1')
    const input = call.args[0] as { name: string; mime: string; data: ArrayBuffer }
    expect(input.name).toBe('pic ü.png')
    expect(input.mime).toBe('image/png')
    expect(input.data).toBeInstanceOf(ArrayBuffer)
    expect([...new Uint8Array(input.data)]).toEqual([1, 2, 3])
    await api('transcribe', { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: new Uint8Array([9]) })
    expect(calls.at(-1)!.channel).toBe('stt:transcribe')
    expect(calls.at(-1)!.args[1]).toBe('audio/webm')
  })

  it('serves attachments, ranges included, and downloads on request', async () => {
    const whole = await fetch(`${base}/attachments/pic`, { headers: { cookie } })
    expect(whole.headers.get('content-type')).toBe('image/png')
    expect(await whole.text()).toBe('0123456789')
    const part = await fetch(`${base}/attachments/pic`, { headers: { cookie, range: 'bytes=2-4' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 2-4/10')
    expect(await part.text()).toBe('234')
    const dl = await fetch(`${base}/attachments/pic?download=a%20b.png`, { headers: { cookie } })
    expect(dl.headers.get('content-type')).toBe('application/octet-stream')
    expect(dl.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''a%20b.png")
    expect((await fetch(`${base}/attachments/none`, { headers: { cookie } })).status).toBe(404)
  })

  it('serves an artifact sandboxed, under its own policy', async () => {
    const res = await fetch(`${base}/artifact/art`, { headers: { cookie } })
    expect(await res.text()).toBe('<p>hi</p>')
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox allow-scripts allow-forms allow-modals allow-pointer-lock")
  })

  it('keeps credentials consistent when a code change cannot be saved', async () => {
    const before = await code()
    const file = join(home, 'remote.json')
    const saved = readFileSync(file, 'utf8')
    mkdirSync(`${file}.${process.pid}.tmp`)
    try {
      await expect(remote.newCode()).rejects.toThrow()
      expect(await code()).toBe(before)
      expect(readFileSync(file, 'utf8')).toBe(saved)
      expect((await api('ping')).status).toBe(200)
    } finally {
      rmSync(`${file}.${process.pid}.tmp`, { recursive: true })
    }
  })

  it('signs every device out with a new code and refreshes the QR', async () => {
    const old = cookie
    const previousQr = (await remote.status()).providers[0]!.links[0]!.qr
    const next = await remote.newCode()
    expect(next.providers[0]!.links[0]!.qr).not.toBe(previousQr)
    expect((await remote.status()).providers).toEqual(next.providers)
    expect((await fetch(`${base}/api/ping`, { headers: { cookie: old } })).status).toBe(401)
    const fresh = await fetch(`${base}/pair?code=${await code()}`, { redirect: 'manual' })
    cookie = (fresh.headers.get('set-cookie') ?? '').split(';')[0]!
    expect((await fetch(`${base}/api/ping`, { headers: { cookie } })).status).toBe(200)
  })

  it('keeps its code across a restart', async () => {
    const before = await code()
    const again = makeRemote({ invoke, log, attachment: async () => null, artifact: () => undefined, page: { dir }, home, providers: [] })
    const port = await freePort()
    await again.apply(config(port))
    expect(normalizeCode((await again.status()).code)).toBe(before)
    // And its paired devices.
    expect((await fetch(`http://127.0.0.1:${port}/api/ping`, { headers: { cookie } })).status).toBe(200)
    // The QR link opened again by a paired browser keeps its token rather than adding another.
    const again2 = await fetch(`http://127.0.0.1:${port}/pair?code=${before}`, { redirect: 'manual', headers: { cookie } })
    expect(again2.status).toBe(303)
    expect(again2.headers.get('set-cookie')).toBeNull()
    await again.close()
  })

  it('says a taken port is taken', async () => {
    const blocker = makeRemote({ invoke, log, attachment: async () => null, artifact: () => undefined, page: { dir }, home, providers: [] })
    await blocker.apply(config(port))
    const s = await blocker.status()
    expect(s.listening).toBe(false)
    expect(s.error).toContain(`Port ${port} is taken`)
    await blocker.close()
  })

  it('limits wrong codes to ten a minute, and still pairs with the right one', async () => {
    for (let i = 0; i < 9; i++) await fetch(`${base}/pair?code=wrongwrong22`)
    // One wrong code earlier in this file, nine here: the next wrong one is turned away.
    expect((await fetch(`${base}/pair?code=wrongwrong22`)).status).toBe(429)
    // A stranger guessing doesn't lock the owner out.
    const owner = await fetch(`${base}/pair?code=${await code()}`, { redirect: 'manual' })
    expect(owner.status).toBe(303)
  })

  it('stops listening once off', async () => {
    await remote.apply(off(port))
    expect((await remote.status()).listening).toBe(false)
    expect(await fetch(base).catch(() => 'refused')).toBe('refused')
  })
})

// REMOTE-8: one failed apply left the queue rejected, and every later one failed with it.
describe('settings applied one after another', () => {
  it('goes on applying after one failed', async () => {
    let fail = true
    const flaky: MakeProvider = (changed) => ({
      ...fakeTailnet(changed),
      hosts: () => {
        if (!fail) return []
        fail = false
        throw new Error('no network')
      }
    })
    const home = mkdtempSync(join(tmpdir(), 'tomo-remote-queue-'))
    const remote = makeRemote({ invoke: async () => ({ ok: true, value: null }), log: makeSyncLog(), attachment: async () => null, artifact: () => undefined, page: { dir: home }, home, providers: [flaky] })
    const port = await freePort()
    await expect(remote.apply(config(port))).rejects.toThrow('no network')
    await remote.apply(config(port))
    expect((await remote.status()).listening).toBe(true)
    await remote.close()
    rmSync(home, { recursive: true, force: true })
  })
})

describe('the server in development', () => {
  it("passes the page through to electron-vite's dev server, as asked of itself", async () => {
    const seen: Array<{ url?: string; host?: string; cookie?: string }> = []
    const vite: Server = createServer((req, res) => {
      seen.push({ url: req.url, host: req.headers.host, cookie: req.headers.cookie })
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('from vite')
    })
    const vitePort = await listen(vite)
    const home = mkdtempSync(join(tmpdir(), 'tomo-remote-dev-'))
    const remote = makeRemote({ invoke: async () => ({ ok: true, value: null }), log: makeSyncLog(), attachment: async () => null, artifact: () => undefined, page: { devUrl: `http://127.0.0.1:${vitePort}/` }, home, providers: [] })
    const port = await freePort()
    await remote.apply(config(port))
    const code = normalizeCode((await remote.status()).code)
    const pairedRes = await fetch(`http://127.0.0.1:${port}/pair?code=${code}`, { redirect: 'manual' })
    const cookie = (pairedRes.headers.get('set-cookie') ?? '').split(';')[0]!
    // Unpaired, vite is never asked.
    expect(await (await fetch(`http://127.0.0.1:${port}/src/main.ts`)).text()).toContain('not found')
    const res = await fetch(`http://127.0.0.1:${port}/src/main.ts`, { headers: { cookie } })
    expect(await res.text()).toBe('from vite')
    expect(seen).toEqual([{ url: '/src/main.ts', host: `127.0.0.1:${vitePort}`, cookie: undefined }])
    await remote.close()
    vite.close()
    rmSync(home, { recursive: true, force: true })
  })
})
