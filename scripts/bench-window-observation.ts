// bun scripts/bench-window-observation.ts --native
// Isolated native adapter test. No user desktop, model, transport, input or chat.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOST_CS } from '../src/main/computer/platform/hostSource'

if (process.platform !== 'win32' || process.argv[2] !== '--native')
  throw Error('Use bun scripts/bench-window-observation.ts --native on Windows')

const dir = mkdtempSync(join(tmpdir(), 'tomo-window-'))
try {
  const fixture = readFileSync(join(import.meta.dir, '../test/computer/windowsObservation.cs'), 'utf8')
  const source = HOST_CS.trimEnd().slice(0, -1)
    .replace('static IntPtr TargetWindow()', 'static IntPtr TargetWindow() { return fixture; } static IntPtr UnusedTargetWindow()')
    .replace(/g\.CopyFromScreen\(.*?;/g, 'throw new Exception("Desktop reads disabled");')
  if (source.includes('CopyFromScreen') || !source.includes('static IntPtr TargetWindow() { return fixture; }'))
    throw Error('Fixture isolation failed')
  const script = join(dir, 'fixture.ps1')
  const libs = 'UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing,System.Data,System.Web.Extensions,System.Windows.Forms'
  writeFileSync(script, `\uFEFFparam([int]$Interval)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName ${libs}
Add-Type -ReferencedAssemblies ${libs} -TypeDefinition @'
${source}
${fixture}
}
'@
[ChatV2Host]::TestObservation($Interval)
`)
  for (const interval of [800, 80, 80, 800]) {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, String(interval)], {
      timeout: 45000, encoding: 'utf8'
    })
    if (r.error) throw r.error
    if (r.status !== 0) throw Error(r.stderr || 'Native fixture failed')
    const result = JSON.parse(r.stdout)
    const times = result.captureMs as number[]
    times.sort((a, b) => a - b)
    console.log(JSON.stringify({ cpu: cpus()[0]?.model, ...result, captureMs: undefined, n: times.length,
      median: (times[times.length / 2 - 1]! + times[times.length / 2]!) / 2, p95: times[Math.ceil(times.length * 0.95) - 1] }))
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
