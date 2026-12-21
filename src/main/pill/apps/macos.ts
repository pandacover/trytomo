import { lstat, opendir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'

// Index bundle names only. Never read Info.plist, enter an app or launch a helper.
export async function macAppNames(roots: readonly string[] = [
  '/Applications', '/System/Applications', join(homedir(), 'Applications')
]): Promise<string[]> {
  const names: string[] = []
  // Search breadth first with a separate budget per root so a large shared
  // folder cannot crowd out Utilities or apps installed for just this user.
  for (const root of roots) {
    const folders = [{ path: root, depth: 0 }]
    let remaining = 4096
    for (const { path, depth } of folders) {
      if (!remaining) break
      try {
        if (!(await lstat(path)).isDirectory()) continue
        for await (const entry of await opendir(path)) {
          if (!remaining) break
          remaining--
          const name = entry.name
          if (!entry.isDirectory() || name.startsWith('.')) continue
          const suffix = extname(name).toLowerCase()
          if (suffix === '.app') {
            names.push(name.slice(0, -4))
          } else if (depth < 3 && folders.length < 128 &&
            (!suffix || suffix === '.localized' || /^\.\d+$/.test(suffix))) {
            // Include Chrome Apps.localized and Python 3.13, skip other packages.
            folders.push({ path: join(path, name), depth: depth + 1 })
          }
        }
      } catch {
        // User Applications may be absent and bundles can move during discovery.
      }
    }
  }
  return names
}
