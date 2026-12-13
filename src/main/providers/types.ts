// Providers share a server and pairing code. Each reports its own addresses and status.
import type { RemoteConfig } from '@shared/devices'
import type { ProviderId, ProviderStatus } from '@shared/types'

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
  readonly name: string
}

/** Makes a provider; `changed` says where it stands has moved on by itself (a tunnel's address arrived). */
export type MakeProvider = (changed: () => void) => Provider
