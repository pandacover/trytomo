/**
 * A way of reaching Tomo from another device (Settings › Devices). Tomo's server (remote.ts) is
 * one, on this computer; each provider carries it somewhere a phone can get to it: the tailnet, a
 * Cloudflare tunnel, the Wi-Fi, an address the user runs. Any number can be on at once, with one
 * pairing code; each says where it stands and what address it offers, and remote.ts turns those
 * addresses into pairing links and QR codes.
 */
import type { RemoteConfig } from '@shared/devices'
import type { ProviderId, ProviderStatus } from '@shared/types'

/** What the server is doing, for the providers to work with. */
export interface ProviderEnv {
  readonly port: number
  /** The server listens on 127.0.0.1:port. */
  readonly listening: boolean
  /** The other addresses it listens on (Wi-Fi), and why one it was asked for failed. */
  readonly bound: readonly string[]
  readonly hostErrors: Readonly<Record<string, string>>
}

export interface ProviderUrl {
  readonly url: string
  readonly label: string
  readonly reaches?: boolean | null
}

export type ProviderReport = Omit<ProviderStatus, 'links'> & { urls: ProviderUrl[] }

export interface Provider {
  readonly id: ProviderId
  /** Addresses besides 127.0.0.1 the server should listen on for it (the Wi-Fi's), while on. */
  readonly hosts?: (config: RemoteConfig) => string[]
  /** Settings changed, or the app started: start, move or stop. */
  readonly apply: (config: RemoteConfig, env: ProviderEnv) => Promise<void>
  readonly report: (env: ProviderEnv) => Promise<ProviderReport>
  /** The user's "Try again" (or "Share", "Replace"). */
  readonly retry: (env: ProviderEnv) => Promise<void>
  readonly close: () => Promise<void>
  /** Whether a request for `host` came in through it (the devices list says how each came). */
  readonly owns: (host: string) => boolean
  /** The name a person knows it by. */
  readonly name: string
}

/** Makes a provider; `changed` says where it stands has moved on by itself (a tunnel's address arrived). */
export type MakeProvider = (changed: () => void) => Provider
