/**
 * Tailscale: `tailscale serve --bg --https=8443 http://127.0.0.1:<port>` carries Tomo to
 * https://<this machine>.<tailnet>.ts.net:8443/, over HTTPS, to the user's own devices only. zero
 * has the tailnet's port 443 on the same machine, so Tomo takes 8443.
 *
 * Turned on, it runs serve unless Tomo is already served there (Tailscale keeps it across
 * restarts); turned off, it takes away the serve, if it is still Tomo's. Something else served at
 * :8443 is never replaced unasked: the user's "Replace it" does that.
 */
import { spawn } from 'node:child_process'
import type { RemoteConfig } from '@shared/devices'
import { trackChild } from '../children'
import { run, tool } from './tools'
import type { MakeProvider, ProviderEnv, ProviderReport } from './types'

/** The tailnet port Tomo is served on. zero has 443 on the same machine. */
export const TAILNET_PORT = 8443

/** What Tailscale says of this machine. */
export interface Tailnet {
  /** The tailscale CLI answered. */
  found: boolean
  /** Connected to a tailnet. */
  running: boolean
  /** This machine's name on the tailnet, e.g. desk.tail1234.ts.net. */
  host?: string
  /** Where `tailscale serve` already offers Tomo's port, e.g. https://desk.tail1234.ts.net:8443/. */
  url?: string
  /** `tailscale serve` offers something else at Tomo's tailnet port. */
  busy?: boolean
  /** The local port :8443 sends to now, when it's some 127.0.0.1 port. */
  target?: number
}

/** What `tailscale serve` said when Tomo ran it. */
export interface ServeResult {
  ok: boolean
  output: string
  /** Where to turn HTTPS on for the tailnet, when Tailscale asks for that first; serve finishes by itself once it's on. */
  enableUrl?: string
}

type ServeConfig = { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>; Foreground?: Record<string, unknown> }
const parse = (json: string): ServeConfig | undefined => {
  try {
    return JSON.parse(json) as ServeConfig
  } catch {
    return undefined
  }
}
const proxiesTo = (port: number) => new RegExp(`^(https?://)?(127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}/?$`)

/** Where `tailscale serve status --json` sends https traffic to 127.0.0.1:`port`, if anywhere. */
export const servedUrl = (serveJson: string, port: number): string | undefined => {
  const config = parse(serveJson)
  // The background config, and any foreground `tailscale serve` sessions (each a config of its own).
  const configs = [config, ...Object.values(config?.Foreground ?? {})] as Array<ServeConfig | undefined>
  const ours = proxiesTo(port)
  for (const c of configs) {
    for (const [hostPort, site] of Object.entries(c?.Web ?? {})) {
      if (!ours.test(site.Handlers?.['/']?.Proxy ?? '')) continue
      const [host, p] = hostPort.split(/:(?=\d+$)/)
      return `https://${host}${p && p !== '443' ? `:${p}` : ''}/`
    }
  }
  return undefined
}

/** Where the tailnet's :8443 (path /) sends traffic now, if anywhere. */
const tailnetTarget = (serveJson: string): string | undefined =>
  Object.entries(parse(serveJson)?.Web ?? {}).find(([hostPort]) => hostPort.endsWith(`:${TAILNET_PORT}`))?.[1].Handlers?.['/']?.Proxy

/** Whether `tailscale serve status --json` sends Tomo's tailnet port (path /) somewhere other than our port. */
export const servesOther = (serveJson: string, port: number): boolean => {
  const target = tailnetTarget(serveJson)
  return target !== undefined && !proxiesTo(port).test(target)
}

/** The link in Tailscale's words that turns something on, e.g. https://login.tailscale.com/f/serve?node=…. */
export const enableLink = (output: string): string | undefined => /https:\/\/login\.tailscale\.com\/\S+/.exec(output)?.[0]

export const serveArgs = (port: number) => ['serve', '--bg', `--https=${TAILNET_PORT}`, `http://127.0.0.1:${port}`]

/** Asks the tailscale CLI about this machine; nothing found is an answer, not an error. */
export const askTailscale = async (port: number): Promise<Tailnet> => {
  const status = await run('tailscale', ['status', '--json'])
  if (status === undefined) return { found: false, running: false }
  let running = false
  let host: string | undefined
  try {
    const s = JSON.parse(status) as { BackendState?: string; Self?: { DNSName?: string } }
    running = s.BackendState === 'Running'
    host = s.Self?.DNSName?.replace(/\.$/, '') || undefined
  } catch {}
  const serve = running ? await run('tailscale', ['serve', 'status', '--json']) : undefined
  const url = serve === undefined ? undefined : servedUrl(serve, port)
  const busy = !url && serve !== undefined && servesOther(serve, port)
  const target = Number(/:(\d+)\/?$/.exec((serve && tailnetTarget(serve)) ?? '')?.[1]) || undefined
  return { found: true, running, ...(host ? { host } : {}), ...(url ? { url } : {}), ...(busy ? { busy } : {}), ...(target ? { target } : {}) }
}

/**
 * `tailscale serve --bg --https=8443 <port>`. Done in a moment when the tailnet has HTTPS on. When
 * it hasn't, Tailscale prints a link to turn it on and waits: `first` comes back with the link at
 * once, and `done` once the command ends (it finishes by itself when HTTPS comes on; ten minutes at most).
 */
export const runServe = (port: number): { first: Promise<ServeResult>; done: Promise<ServeResult> } => {
  let output = ''
  let answer!: (r: ServeResult) => void
  let finish!: (r: ServeResult) => void
  let answered = false
  const first = new Promise<ServeResult>((r) => (answer = r))
  const done = new Promise<ServeResult>((r) => (finish = r))
  const once = (r: ServeResult) => {
    if (answered) return
    answered = true
    answer(r)
  }
  const child = trackChild(spawn(tool('tailscale'), serveArgs(port), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }))
  const kill = setTimeout(() => child.kill(), 10 * 60_000)
  const hear = (chunk: Buffer) => {
    output += chunk.toString('utf8')
    const enableUrl = enableLink(output)
    if (enableUrl) once({ ok: false, output: output.trim(), enableUrl })
  }
  child.stdout.on('data', hear)
  child.stderr.on('data', hear)
  child.on('error', (e) => {
    clearTimeout(kill)
    once({ ok: false, output: e.message })
    finish({ ok: false, output: e.message })
  })
  child.on('close', (exit) => {
    clearTimeout(kill)
    const r = { ok: exit === 0, output: output.trim() }
    once(r)
    finish(r)
  })
  return { first, done }
}

const stopServing = () => run('tailscale', ['serve', `--https=${TAILNET_PORT}`, 'off'], 8000)

export interface TailscaleDeps {
  readonly ask?: (port: number) => Promise<Tailnet>
  readonly serve?: (port: number) => { first: Promise<ServeResult>; done: Promise<ServeResult> }
  readonly unserve?: () => Promise<unknown>
}

export const makeTailscale =
  (deps: TailscaleDeps = {}): MakeProvider =>
  (changed) => {
    const ask = deps.ask ?? askTailscale
    const serve = deps.serve ?? runServe
    const unserve = deps.unserve ?? stopServing
    let on = false
    let port = 0
    /** The last serve Tomo ran, and whether it's still running (HTTPS being turned on). */
    let said: ServeResult | undefined
    let serving = false
    let host: string | undefined

    const share = async (p: number) => {
      serving = true
      const { first, done } = serve(p)
      said = await first
      void done.then((r) => {
        serving = false
        said = r
        changed()
      })
      changed()
    }

    const apply = async (config: RemoteConfig, env: ProviderEnv) => {
      const was = { on, port }
      on = config.remoteTailscale
      port = env.port
      if (!on) {
        said = undefined
        // Only Tomo's own serve is taken away.
        if (was.on) {
          const t = await ask(was.port)
          if (t.url) await unserve()
        }
        return
      }
      if (!env.listening) return
      const t = await ask(port)
      host = t.host
      if (!t.running || t.url || serving) return
      // Served before at the port Tomo had then: moved with it. Anything else at :8443 waits for the user.
      if (t.busy && !(t.target !== undefined && t.target === was.port)) return
      await share(port)
    }

    const report = async (env: ProviderEnv): Promise<ProviderReport> => {
      const command = `tailscale ${serveArgs(env.port).join(' ')}`
      const base = { id: 'tailscale' as const, on, command, urls: [] }
      if (!on) return { ...base, state: 'off', note: 'Private: only devices signed in to your tailnet reach Tomo, over HTTPS. Needs Tailscale on the phone.' }
      const t = await ask(env.port)
      host = t.host
      if (!t.found)
        return { ...base, state: 'unavailable', note: "Tailscale isn't installed here, or its command can't be found. Install it on this computer and your phone, and sign both in to one tailnet.", openUrl: 'https://tailscale.com/download', openLabel: 'Get Tailscale', retry: 'Look again' }
      if (!t.running) return { ...base, state: 'unavailable', note: "Tailscale isn't connected. Sign in on this computer, then look again.", retry: 'Look again' }
      if (t.url) return { ...base, state: 'ready', note: `Served at ${t.url} on your tailnet. Tailscale keeps serving it after restarts.`, urls: [{ url: t.url, label: 'Tailscale' }] }
      if (said?.enableUrl && serving)
        return { ...base, state: 'action', note: 'Tailscale asks you to turn on HTTPS for your tailnet, once. Tomo finishes by itself when it is on.', openUrl: said.enableUrl, openLabel: 'Turn on HTTPS' }
      if (serving) return { ...base, state: 'starting', note: 'Running tailscale serve…' }
      if (t.busy) return { ...base, state: 'action', note: `Something else is served at ${t.host ?? 'this machine'}:${TAILNET_PORT} on your tailnet. Replace it with Tomo?`, retry: 'Replace it' }
      if (said && !said.ok) return { ...base, state: 'error', note: said.output || "tailscale serve didn't say why it failed.", retry: 'Try again' }
      if (!env.listening) return { ...base, state: 'starting', note: 'Waiting for Tomo to listen on its port.' }
      return { ...base, state: 'action', note: 'Not served on your tailnet yet.', retry: 'Share on my tailnet' }
    }

    return {
      id: 'tailscale',
      name: 'Tailscale',
      apply,
      report,
      retry: async (env) => {
        const t = await ask(env.port)
        if (on && env.listening && t.running && !t.url && !serving) await share(env.port)
      },
      close: async () => {},
      owns: (h) => h.endsWith('.ts.net') || (host !== undefined && h === host)
    }
  }
