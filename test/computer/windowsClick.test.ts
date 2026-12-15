import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOST_CS } from '../../src/main/computer/platform/hostSource'

// Compile the host's actual lookup and dispatch code against an in-memory UIA
// tree and input recorder. No native imports or calls to the running host.
function section(start: string, end: string) {
  const from = HOST_CS.indexOf(start)
  const to = HOST_CS.indexOf(end, from)
  if (from < 0 || to <= from) throw new Error(`Missing Windows host section starting at ${start}`)
  return HOST_CS.slice(from, to)
}

test.skipIf(process.platform !== 'win32')('Windows resolves topmost clicks and rechecks them after hover (simulated input)', () => {
  const methods = [
    section('    static object Click(', '    // Invoked by a fresh helper'),
    section('    static readonly HashSet<ControlType> Interactive', '    static Condition treeCondition'),
    section('    // Chromium exposes', '    static Dictionary<string, object> Expected('),
    section('    static Dictionary<string, object> Rect(', '\n}')
  ].join('\n')
  const fixture = readFileSync(join(import.meta.dir, 'windowsClick.cs'), 'utf8').replace('// HOST_METHODS', () => methods)
  expect(fixture).not.toMatch(/DllImport|static extern/)
  const dir = mkdtempSync(join(tmpdir(), 'tomo-click-'))
  try {
    const script = join(dir, 'test.ps1')
    writeFileSync(script, `\uFEFF$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Web.Extensions
Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase, System.Web.Extensions -TypeDefinition @'
${fixture}
'@
[ClickFixture]::Test()
`)
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      timeout: 20000, encoding: 'utf8'
    })
    if (r.error) throw r.error
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 25000)
