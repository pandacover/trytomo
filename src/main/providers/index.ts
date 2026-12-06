// Every way of reaching Tomo from another device, in the order Settings › Devices shows them.
import { makeCloudflare } from './cloudflare'
import { makeCustom } from './custom'
import { makeLan } from './lan'
import { makeTailscale } from './tailscale'
import type { MakeProvider } from './types'

export const defaultProviders = (): MakeProvider[] => [makeTailscale(), makeCloudflare(), makeLan(), makeCustom()]
export type { MakeProvider, Provider, ProviderEnv, ProviderReport } from './types'
