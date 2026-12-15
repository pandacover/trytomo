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
    section('    static void ScopePanel(', '    static CacheRequest ControlCache()'),
    section('    static bool MatchesForm(', '    // Chromium exposes'),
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
    const rows: {scenario: string; hit: PointHit; elements: UiElement[]; point?: {x: number; y: number}}[] =
      r.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
    const palettes = ['cold', 'stroke', 'fill', 'plain', 'strip']
    const passive = ['Document', 'Pane', 'Text', 'Separator', 'anonymous', 'gap']
    const web = ['shared-swatch', 'shared-canvas', 'shared-radio', 'shared-undo', 'grouped-undo',
      'draw', 'rectangle', 'group', 'image', 'custom', 'canvas', 'picker', 'grouped-picker',
      'cold-draw', 'cold-rectangle', 'cold-canvas']
    expect(rows.map(r => r.scenario)).toEqual(['play', 'compose-split', 'data', 'list', 'actionable', 'selectable', 'unknown', 'selected', 'missing', 'blade', ...palettes, 'account', ...passive, ...web])
    for (const { scenario, hit, elements, point = {x: 102, y: 102} } of rows) {
      if (scenario === 'compose-split') {
        expect(hit.control).toMatchObject({ name: 'Go', type: 'SplitButton', actions: ['invoke', 'expand'] })
        expect(elements).toMatchObject([{ nativeId: hit.control!.nativeId, expanded: false }])
      }
      const palette = palettes.includes(scenario) || scenario.endsWith('picker') || scenario === 'shared-swatch'
      const compound = scenario === 'anonymous' || scenario === 'gap'
      if (passive.includes(scenario)) expect(hit.control).toMatchObject({ pointOnly: true, enabled: true, modal: false, actions: [] })
      if (scenario === 'anonymous') expect(hit.control?.nativeId).toBeUndefined()
      if (scenario === 'shared-swatch') expect(hit.control?.ancestors?.[0]?.type).toBe('InlinePalette')
      if (scenario === 'grouped-undo') expect(hit.control).toMatchObject({ documentMount: true, type: 'Button', name: 'Undo' })
      if (scenario === 'shared-undo') expect(hit.control?.ancestors?.[0]?.type).toBe('ToolBar')
      const window = { ...hit.window, process: 'unfamiliar-editor', title: 'Synthetic' }
      let presses = 0, scans = 0
      const {p} = fakePlatform({
        foreground: async () => window,
        elementState: async id => ({ ...hit.control!, id }),
        pointAt: async () => ({ ...hit, window }),
        uiTree: async () => { scans++; return { window: palette ? {...window, modal: true} : window, elements } }
      })
      const dispatch = makeDispatch(p, () => Effect.die('Unexpected approval'))
      const result = await Effect.runPromise(Effect.result(dispatch(window, scenario === 'strip' ? {kind: 'invoke', id: 1} : {
        kind: 'click', button: compound ? 'right' : 'left', count: compound ? 2 : 1, ...point, modifiers: compound ? ['shift'] : []
      }, () => true, async delivery => {
        if (!delivery.hitId || delivery.hitId !== hit.control?.hitId) throw Error('Missing hit')
        if (scenario === 'strip') expect(delivery.point).toEqual({x:111,y:111})
        presses++
      })))
      const allowed = palette || passive.includes(scenario) || web.includes(scenario) || ['play', 'data', 'list', 'selected', 'missing', 'blade'].includes(scenario)
      expect(result._tag, scenario).toBe(allowed ? 'Success' : 'Failure')
      expect(presses).toBe(allowed ? 1 : 0)
      if (scenario === 'play' || scenario === 'compose-split') expect(scans, scenario).toBe(1)
      else if (!['draw', 'rectangle', 'cold-draw', 'cold-rectangle'].includes(scenario)) expect(scans, scenario).toBe(0)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 25000)
