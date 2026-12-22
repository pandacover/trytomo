import { macApps, requestMacApp } from './macos'
import { windowsApps, requestWindowsApp } from './windows'

export type AppTarget = Readonly<{ name: string; platform: 'win32' | 'darwin'; id: string }>

// Treat names as untrusted vocabulary. Keep the local config bounded and avoid
// passing paths, control characters or entire descriptions into the tokenizer.
function appName(raw: string) {
  const name = raw.normalize('NFC').trim().replace(/\p{Zs}+/gu, ' ')
  if (name.length > 64 || !/\p{L}/u.test(name) || /[\p{C}\p{Zl}\p{Zp}/\\:]/u.test(name)) return
  return name
}

export function appIndex(names: readonly string[]): string[] {
  const apps = new Map<string, string>()
  for (const raw of names) {
    const name = appName(raw)
    if (!name) continue
    const key = name.toLowerCase()
    if (!apps.has(key)) apps.set(key, name)
    if (apps.size === 512) break
  }
  return [...apps.values()]
}

interface Adapter {
  discover(): Promise<{ name: string; id: string }[]>
  launch(id: string, signal: AbortSignal): Promise<void>
}

// Only an original, immutable object from the current snapshot can dispatch.
// Adapters never see a transcript, and the speech worker receives only names.
export function appLauncher(platform: NodeJS.Platform, adapter?: Adapter) {
  let indexed = new WeakSet<AppTarget>()
  async function discoverTargets(): Promise<AppTarget[]> {
    const snapshot = new WeakSet<AppTarget>()
    indexed = snapshot
    if (!adapter || (platform !== 'darwin' && platform !== 'win32')) return []
    try {
      const found = await adapter.discover()
      const allowed = new Set(appIndex(found.map(app => app.name)).map(name => name.toLowerCase()))
      const targets: AppTarget[] = []
      const seen = new Set<string>()
      // Keep duplicate display names with different IDs, even past the vocabulary
      // limit. A collision must stay ambiguous for the command matcher.
      for (const app of found) {
        const name = appName(app.name)
        if (!name || !allowed.has(name.toLowerCase())) continue
        const key = name.toLowerCase() + '\0' + app.id
        if (seen.has(key)) continue
        seen.add(key)
        const target = Object.freeze({ name, platform, id: app.id })
        snapshot.add(target)
        targets.push(target)
      }
      return targets
    } catch {
      // Discovery errors can contain private paths or names.
      return []
    }
  }

  async function launchApp(target: AppTarget, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (!adapter || !indexed.has(target)) throw new Error('Unknown application.')
    try {
      await adapter.launch(target.id, signal)
    } catch {
      signal.throwIfAborted()
      throw new Error('Could not request application launch.')
    }
  }
  return { discoverTargets, launchApp }
}

export const { discoverTargets, launchApp } = appLauncher(process.platform,
  process.platform === 'win32' ? { discover: windowsApps, launch: requestWindowsApp } :
  process.platform === 'darwin' ? { discover: macApps, launch: requestMacApp } : undefined)
