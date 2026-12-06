// Settings › Devices, for main and the page alike: whether any way of reaching Tomo is on, and an
// address the user typed in its clean form.
import type { Settings } from './types'

export type RemoteConfig = Pick<Settings, 'remotePort' | 'remoteTailscale' | 'remoteCloudflare' | 'remoteLan' | 'remoteUrls'>

/** The server runs while some way of reaching it is on. */
export const remoteOn = (s: RemoteConfig): boolean => s.remoteTailscale || s.remoteCloudflare || s.remoteLan || s.remoteUrls.length > 0

/**
 * An address of the user's own, as Tomo keeps it: http(s), a host, a path ending in /, nothing
 * after it. "tomo.example.com" means https. Undefined when it isn't one.
 */
export const cleanUrl = (typed: string): string | undefined => {
  const t = typed.trim()
  if (!t) return undefined
  let u: URL
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`)
  } catch {
    return undefined
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname || u.username || u.password) return undefined
  const path = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`
  return `${u.protocol}//${u.host}${path}`
}
