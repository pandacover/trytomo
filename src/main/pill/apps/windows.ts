import { execFile } from 'node:child_process'
import { win32 } from 'node:path'

// Keep the command fixed. Only display names cross the pipe, never AppIDs.
const query = String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = $PSHOME + '\Modules'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$names = @(Get-StartApps | Select-Object -ExpandProperty Name)
[Console]::Write((ConvertTo-Json -InputObject $names -Compress))
`

const unavailable = 'Windows app discovery unavailable.'

export function parseStartApps(output: string): string[] {
  // A JSON parse error can include the user's app names. Discard the details.
  let names: unknown
  try { names = JSON.parse(output) }
  catch { throw new Error(unavailable) }
  if (!Array.isArray(names) || !names.every(name => typeof name === 'string')) throw new Error(unavailable)
  return names
}

export async function windowsAppNames(): Promise<string[]> {
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root || !win32.isAbsolute(root)) throw new Error(unavailable)
  const binary = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const env: NodeJS.ProcessEnv = { SystemRoot: root, WINDIR: root }
  for (const key of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramData', 'TEMP', 'TMP']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const output = await new Promise<string>((resolve, reject) => {
    execFile(binary, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', query], {
      windowsHide: true, timeout: 3000, maxBuffer: 512 * 1024, encoding: 'utf8', env
    }, (error, text) => error ? reject(new Error(unavailable)) : resolve(text))
  })
  return parseStartApps(output)
}
