import { execFile } from 'node:child_process'
import { win32 } from 'node:path'

// AppIDs stay in the host. Neither names nor identifiers become script text.
const query = String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = $PSHOME + '\Modules'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$apps = @(Get-StartApps | Select-Object Name, AppID)
[Console]::Write((ConvertTo-Json -InputObject $apps -Compress))
`

// Let Windows resolve the Start registration, including packaged apps. Shell
// activation returns after dispatch without waiting for the GUI process to exit.
const activate = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$id = [Console]::ReadLine()
if (!$id) { throw 'Missing app ID' }
$info = [System.Diagnostics.ProcessStartInfo]::new()
$info.UseShellExecute = $true
$info.FileName = 'shell:AppsFolder\' + $id
[void][System.Diagnostics.Process]::Start($info)
`

const unavailable = 'Windows app discovery unavailable.'

// AUMIDs can also start with a known-folder GUID and have path components.
// Never accept an absolute filesystem path, a URL or a traversal component.
function validId(id: string) {
  if (!id || id.length > 512 || id.trim() !== id) return false
  if (!id.includes('\\')) return /^[\p{L}\p{N}_][\p{L}\p{N}._!-]*$/u.test(id)
  return /^\{[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\}\\/i.test(id) &&
    !/[\p{C}\p{Zl}\p{Zp}/:"<>|?*]/u.test(id) &&
    id.split('\\').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part))
}

export function parseStartApps(output: string): { name: string; id: string }[] {
  // A JSON parse error can include the user's app names. Discard the details.
  let apps: unknown
  try { apps = JSON.parse(output) }
  catch { throw new Error(unavailable) }
  if (!Array.isArray(apps)) throw new Error(unavailable)
  return apps.flatMap(app => {
    if (typeof app?.Name !== 'string' || typeof app.AppID !== 'string') throw new Error(unavailable)
    return validId(app.AppID) ? [{ name: app.Name, id: app.AppID }] : []
  })
}

function powershell(script: string, input = '', signal?: AbortSignal): Promise<string> {
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root || !/^[a-z]:[\\/]/i.test(root)) throw new Error(unavailable)
  const binary = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const env: NodeJS.ProcessEnv = { SystemRoot: root, WINDIR: root }
  for (const key of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramData', 'TEMP', 'TMP']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  signal?.throwIfAborted()
  return new Promise<string>((resolve, reject) => {
    const proc = execFile(binary, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 3000, maxBuffer: 512 * 1024, encoding: 'utf8', env, signal
    }, (error, text) => error ? reject(new Error(unavailable)) : resolve(text))
    proc.stdin?.on('error', () => {}).end(input)
  })
}

export async function windowsApps() {
  return parseStartApps(await powershell(query))
}

export async function requestWindowsApp(id: string, signal: AbortSignal, run = powershell) {
  if (!validId(id)) throw new Error('Invalid app ID.')
  signal.throwIfAborted()
  await run(activate, id + '\n', signal)
}
