import { execFile } from 'node:child_process'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, isAbsolute, join } from 'node:path'

// Index bundle directories. Never read Info.plist, enter an app or launch a helper.
export async function macApps(roots: readonly string[] = [
  '/Applications', '/System/Applications', join(homedir(), 'Applications')
]) {
  const apps: { name: string; id: string }[] = []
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
            apps.push({ name: name.slice(0, -4), id: join(path, name) })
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
  return apps
}

function openBundle(path: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    execFile('/usr/bin/open', [path], {
      env: { HOME: homedir() }, timeout: 3000, maxBuffer: 8192, signal
    }, error => error ? reject(new Error('Application unavailable.')) : resolve())
  })
}

export async function requestMacApp(id: string, signal: AbortSignal, run = openBundle) {
  // The bundle may have moved or become a symlink since discovery.
  signal.throwIfAborted()
  if (!isAbsolute(id) || extname(id).toLowerCase() !== '.app' ||
    !(await lstat(id)).isDirectory() || await realpath(id) !== id) throw new Error('Application unavailable.')
  signal.throwIfAborted()
  await run(id, signal)
}
