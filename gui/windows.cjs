// Use the inbox .NET Framework compiler, just like the desktop adapter.
// Only source code crosses PowerShell. Later lines are data consumed by C#.
const { spawn } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

module.exports = function start(shortcut) {
  if (!['chord', 'f8', 'off'].includes(shortcut)) throw new Error('Invalid shortcut.')
  const source = readFileSync(join(__dirname, 'windows.cs'), 'base64')
  const bootstrap = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
Add-Type -TypeDefinition $source -ReferencedAssemblies System.Windows.Forms,System.Web.Extensions
[TomoPill]::Run(${process.pid}, '${shortcut}')
`
  const env = { ...process.env }
  delete env.OPENAI_API_KEY
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', bootstrap],
    { windowsHide: true, stdio: 'pipe', env })
  child.stdin.write(source + '\n')
  return child
}
