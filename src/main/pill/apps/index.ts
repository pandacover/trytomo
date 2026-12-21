import { macAppNames } from './macos'
import { windowsAppNames } from './windows'

// Treat names as untrusted vocabulary. Keep the local config bounded and avoid
// passing paths, control characters or entire descriptions into the tokenizer.
export function appIndex(names: readonly string[]): string[] {
  const apps = new Map<string, string>()
  for (const raw of names) {
    const name = raw.normalize('NFC').trim().replace(/\p{Zs}+/gu, ' ')
    if (name.length > 64 || !/\p{L}/u.test(name) || /[\p{C}\p{Zl}\p{Zp}/\\:]/u.test(name)) continue
    const key = name.toLowerCase()
    if (!apps.has(key)) apps.set(key, name)
    if (apps.size === 512) break
  }
  return [...apps.values()]
}

export async function discoverApps(platform = process.platform,
  sources = { win32: windowsAppNames, darwin: macAppNames }): Promise<string[]> {
  if (platform !== 'darwin' && platform !== 'win32') return []
  try {
    return appIndex(await sources[platform]())
  } catch {
    // Indexing is optional. Never log discovery output or error details.
    return []
  }
}
