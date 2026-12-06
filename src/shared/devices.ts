// Settings › Devices, for main and the page alike: whether any way of reaching Tomo is on, and an
// address the user typed in its clean form.
import type { Settings } from './types'

export type RemoteConfig = Pick<Settings, 'remotePort' | 'remoteTailscale' | 'remoteCloudflare' | 'remoteLan' | 'remoteUrls'>

/** The server runs while some way of reaching it is on. */
export const remoteOn = (s: RemoteConfig): boolean => s.remoteTailscale || s.remoteCloudflare || s.remoteLan || s.remoteUrls.length > 0

/** The remote settings as one value: two are equal when nothing remote access cares about changed. */
export const remoteKey = (s: RemoteConfig): string => JSON.stringify([s.remotePort, s.remoteTailscale, s.remoteCloudflare, s.remoteLan, s.remoteUrls])

/**
 * An address of the user's own, as Tomo keeps it: http(s) and a host, ending in /. "tomo.example.com"
 * means https. Tomo answers at the root of an address (its page asks for /api/sync, /pair…), so one
 * with a path is no good; a query or fragment is dropped. Undefined when it isn't one; `urlProblem`
 * says why.
 */
export const cleanUrl = (typed: string): string | undefined => {
  const u = parseUrl(typed)
  return u && u.pathname === '/' ? `${u.protocol}//${u.host}/` : undefined
}

/** Why `cleanUrl` turns a typed address down, in words for the person who typed it. */
export const urlProblem = (typed: string): string | undefined => {
  const u = parseUrl(typed)
  if (!u) return 'That isn’t a web address. Type one like https://tomo.example.com.'
  if (u.pathname !== '/') return `Tomo answers at the root of an address, not at ${u.pathname}. Point a whole address (or subdomain) at Tomo’s port, then add it without the path.`
  return undefined
}

const parseUrl = (typed: string): URL | undefined => {
  const t = typed.trim()
  if (!t) return undefined
  let u: URL
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`)
  } catch {
    return undefined
  }
  return (u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname || u.username || u.password ? undefined : u
}
