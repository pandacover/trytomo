/**
 * The user's own addresses: whatever they run that leads to Tomo's port (a named Cloudflare
 * tunnel, ngrok, ZeroTier, Caddy on a VPS, Headscale). Tomo only makes the QR codes, and tries
 * each address from this computer to say whether it reaches Tomo. (A network that won't route a
 * computer back to itself can make one look unreachable here though phones get through.)
 */
import type { RemoteConfig } from '@shared/devices'
import { answersAsTomo } from './cloudflare'
import type { MakeProvider, ProviderEnv, ProviderReport } from './types'

/** How long a try at an address stands before Settings tries again. */
const FRESH_MS = 10_000

export interface CustomDeps {
  readonly reaches?: (url: string) => Promise<boolean>
}

export const makeCustom =
  (deps: CustomDeps = {}): MakeProvider =>
  (changed) => {
    const reaches = deps.reaches ?? answersAsTomo
    let urls: string[] = []
    const tried = new Map<string, { ok: boolean; at: number }>()
    const trying = new Set<string>()

    const tryAll = (force: boolean) => {
      for (const u of urls) {
        const t = tried.get(u)
        if (trying.has(u) || (!force && t && Date.now() - t.at < FRESH_MS)) continue
        trying.add(u)
        void reaches(u).then((ok) => {
          trying.delete(u)
          const was = tried.get(u)?.ok
          tried.set(u, { ok, at: Date.now() })
          if (was !== ok) changed()
        })
      }
    }

    return {
      id: 'custom',
      name: 'Your own address',
      apply: async (config: RemoteConfig) => {
        urls = config.remoteUrls
        for (const u of [...tried.keys()]) if (!urls.includes(u)) tried.delete(u)
        tryAll(false)
      },
      report: async (env: ProviderEnv): Promise<ProviderReport> => {
        const command = `http://127.0.0.1:${env.port}`
        const base = { id: 'custom' as const, on: urls.length > 0, command }
        if (urls.length === 0) return { ...base, state: 'off', note: 'Point your own reverse proxy or VPN at Tomo’s port, then add its address here.', urls: [] }
        tryAll(false)
        const shown = urls.map((url) => ({ url, label: new URL(url).host, reaches: tried.get(url)?.ok ?? null }))
        const any = shown.some((u) => u.reaches === true)
        const unknown = shown.every((u) => u.reaches === null)
        return {
          ...base,
          state: any ? 'ready' : unknown ? 'starting' : 'action',
          note: any || unknown ? `Each leads to ${command} on this computer.` : `Tomo didn't answer at ${shown.length > 1 ? 'these addresses' : 'this address'} from this computer. Check it leads to ${command}.`,
          urls: shown,
          retry: 'Try again'
        }
      },
      retry: async () => tryAll(true),
      close: async () => {},
      owns: (h) => urls.some((u) => new URL(u).hostname === h)
    }
  }
