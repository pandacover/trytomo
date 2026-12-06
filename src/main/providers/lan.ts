/**
 * The same Wi-Fi: Tomo listens on this computer's private network address too (192.168.x.x,
 * 10.x.x.x, 172.16-31.x.x), and a phone on that network opens http://<address>:<port>/.
 *
 * Plain HTTP: anyone on the network sees the traffic and can reach the pairing page, so it's for a
 * network the user trusts. Browsers keep the microphone from plain-HTTP pages, so voice input is
 * off over it. The first time, Windows asks whether Tomo may take connections on the network.
 */
import { networkInterfaces } from 'node:os'
import type { RemoteConfig } from '@shared/devices'
import type { MakeProvider, ProviderEnv, ProviderReport } from './types'

/** Private IPv4 ranges; Tailscale's 100.64/10 and link-local 169.254/16 are not "the Wi-Fi". */
export const isPrivate = (ip: string): boolean => {
  const [a = -1, b = -1] = ip.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/** This computer's private addresses, from what the OS reports. */
export const privateAddresses = (ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] =>
  [
    ...new Set(
      Object.values(ifaces)
        .flatMap((list) => list ?? [])
        .filter((i) => i.family === 'IPv4' && !i.internal && isPrivate(i.address))
        .map((i) => i.address)
    )
  ].sort()

export interface LanDeps {
  readonly addresses?: () => string[]
}

export const makeLan =
  (deps: LanDeps = {}): MakeProvider =>
  () => {
    const addresses = deps.addresses ?? (() => privateAddresses())
    let on = false
    return {
      id: 'lan',
      name: 'Wi-Fi',
      hosts: (config: RemoteConfig) => (config.remoteLan ? addresses() : []),
      apply: async (config) => {
        on = config.remoteLan
      },
      report: async (env: ProviderEnv): Promise<ProviderReport> => {
        const base = { id: 'lan' as const, on, urls: [] }
        if (!on) return { ...base, state: 'off', note: 'For a network you trust: phones on the same Wi-Fi open Tomo directly. It’s plain HTTP: anyone else on that network could see what you send and get, and voice input is off there.' }
        const wanted = addresses()
        if (wanted.length === 0) return { ...base, state: 'unavailable', note: "This computer isn't on a network with a private address.", retry: 'Look again' }
        const failed = wanted.filter((ip) => env.hostErrors[ip])
        const up = wanted.filter((ip) => env.bound.includes(ip))
        if (up.length === 0)
          return failed.length
            ? { ...base, state: 'error', note: env.hostErrors[failed[0]!]!, retry: 'Try again' }
            : { ...base, state: 'starting', note: 'Starting…' }
        return {
          ...base,
          state: 'ready',
          note: 'Anyone on this network reaches the pairing page, and can see the traffic: use it at home. If phones can’t connect, let Tomo through the firewall.',
          urls: up.map((ip) => ({ url: `http://${ip}:${env.port}/`, label: up.length > 1 ? `Wi-Fi ${ip}` : 'Wi-Fi' }))
        }
      },
      // remote.ts listens again on an address that failed, and on one that came since.
      retry: async () => {},
      close: async () => {},
      owns: (h) => isPrivate(h)
    }
  }
