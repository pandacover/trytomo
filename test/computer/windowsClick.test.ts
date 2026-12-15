import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { makeDispatch } from '../../src/main/computer/dispatch'
import type { PointHit, UiElement } from '../../src/main/computer/platform/types'
import { fakePlatform } from './fakes'
import { HOST_CS } from '../../src/main/computer/platform/hostSource'

// Compile the host's actual lookup and dispatch code against an in-memory UIA
// tree and input recorder. No native imports or calls to the running host.
function section(start: string, end: string) {
  const from = HOST_CS.indexOf(start)
  const to = HOST_CS.indexOf(end, from)
  if (from < 0 || to <= from) throw new Error(`Missing Windows host section starting at ${start}`)
  return HOST_CS.slice(from, to)
}

test.skipIf(process.platform !== 'win32')('Windows resolves topmost clicks and rechecks them after hover (simulated input)', async () => {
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

    // Pass the actual C# hit (including ancestry and action patterns) and
    // corresponding simulated tree into the same dispatcher as the app.
    const rows: {scenario: string; hit: PointHit; elements: UiElement[]}[] =
      r.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
    expect(rows.map(r => r.scenario)).toEqual(['data', 'list', 'actionable', 'selectable', 'unknown', 'selected', 'missing', 'blade', 'cold', 'stroke'])
    for (const { scenario, hit, elements } of rows) {
      const palette = scenario === 'cold' || scenario === 'stroke'
      const window = { ...hit.window, process: palette ? 'chrome' : 'Resolve', title: 'Synthetic' }
      let presses = 0, scans = 0
      const {p} = fakePlatform({
        foreground: async () => window,
        pointAt: async () => ({ ...hit, window }),
        uiTree: async () => { scans++; return { window, elements } }
      })
      const dispatch = makeDispatch(p, () => Effect.die('Unexpected approval'))
      const result = await Effect.runPromise(Effect.result(dispatch(window, {
        kind: 'click', button: 'left', count: 1, x: 102, y: 102, modifiers: []
      }, () => true, async delivery => {
        if (!delivery.hitId || delivery.hitId !== hit.control?.hitId) throw Error('Missing hit')
        if (scenario === 'selected' && !delivery.editorEvidence?.[0]?.selected) throw Error('Missing tool')
        presses++
      })))
      const allowed = palette || ['data', 'list', 'selected', 'blade'].includes(scenario)
      expect(result._tag).toBe(allowed ? 'Success' : 'Failure')
      expect(presses).toBe(allowed ? 1 : 0)
      expect(scans).toBe(['selected', 'missing'].includes(scenario) ? 1 : 0)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 25000)
