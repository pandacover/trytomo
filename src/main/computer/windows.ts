import { readFileSync } from 'node:fs'
import { openNative } from './native'

// Send the helper source once over stdin, so WSL doesn't need a shared file path.
// Subsequent lines are data only. EOF tells the helper to stop and release input.
const bootstrap = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
$source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing,System.Windows.Forms,System.Web.Extensions,UIAutomationClient,UIAutomationTypes,WindowsBase
[TomoDesktop]::Run()
`

export async function openWindows(takeover: (shortcut?: string) => void) {
  const source = readFileSync(new URL('./windows.cs', import.meta.url), 'base64')
  return openNative('windows', 'powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', bootstrap], source, takeover)
}
