import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { sanitizeResolve } from '../../scripts/resolve-fixture'
import { makeDispatch, type Input } from '../../src/main/computer/dispatch'
import type { Decision } from '../../src/main/computer/decision'
import { DesktopInputError, type DesktopTarget } from '../../src/main/computer/platform/types'
import { fakePlatform } from './fakes'

// Synthetic contract tests only. No Resolve build or native provider is involved.
const window = { process: 'Resolve', title: 'Synthetic', id: 'w1', bounds: { x: 0, y: 0, width: 1000, height: 1000 } }
const click: Extract<Input, { kind: 'click' }> = { kind: 'click', x: 420, y: 260, count: 1, button: 'left', modifiers: [] }
const box = { x: 400, y: 250, width: 100, height: 40 }

function replay(platform: Decision['platform'], changes: Partial<DesktopTarget> = {}) {
  const control: DesktopTarget = {
    ...box, name: 'Inspector', type: 'Button', hitId: 'hit-1', nativeId: 'n1', enabled: true,
    actions: [platform === 'macos' ? 'Press' : 'invoke'], panel: 'Timeline', modal: false,
    ancestors: [{ type: platform === 'macos' ? 'Toolbar' : 'ToolBar', name: 'Timeline tools' }], ...changes
  }
  if (platform === 'linux' && control.panel) {
    control.ancestors = [...(control.ancestors ?? []), { type: 'Group', name: control.panel }]
    delete control.panel
  }
  const state = { hovered: control.hitId, presses: 0, scans: 0 }
  const decisions: Decision[] = []
  const { p } = fakePlatform({
    name: platform, foreground: async () => window, restoreFocus: async () => window,
    pointAt: async () => ({ window, control }),
    uiTree: async () => {
      state.scans++
      return { window, elements: [] }
    },
    click: async (_x, _y, _button, _count, _modifiers, id) => {
      if (id !== state.hovered) throw new DesktopInputError('target_changed')
      state.presses++
    }
  })
  const dispatch = makeDispatch(p, Date.now, d => decisions.push(d))
  const run = async () => {
    await Effect.runPromise(Effect.result(dispatch(window, click, () => true, ({ hitId }) =>
      p.click(click.x, click.y, 'left', 1, undefined, hitId))))
    return decisions.at(-1)!
  }
  return { run, state }
}

for (const os of ['windows', 'macos', 'linux'] as const) {
  test(os + ' synthetic Resolve routine edits press once without inspecting the panel', async () => {
    for (const patch of [{}, { name: 'Inspecteur', panel: 'Chronologie' }, { name: 'Media Pool' },
      { name: '', type: 'Custom', actions: [], ancestors: [] },
      { name: 'Zoom', type: 'Slider', actions: ['range'] }]) {
      const { run, state } = replay(os, patch)
      expect(await run()).toMatchObject({ platform: os, reason: 'routine', outcome: 'allowed' })
      expect(state.presses).toBe(1)
      expect(state.scans).toBe(0)
    }
  })

  test(os + ' synthetic Resolve hover replacement stops before input', async () => {
    const { state, run } = replay(os)
    state.hovered = 'hit-2'
    expect(await run()).toMatchObject({ reason: 'target_changed', outcome: 'blocked' })
    expect(state.presses).toBe(0)
  })
}

test('Resolve sanitizer only emits normalized bounds, local aliases and known UI vocabulary', () => {
  const privateWindow = { ...window, title: 'PRIVATE', id: 'PRIVATE', bounds: { x: -800, y: 20, width: 1600, height: 800 } }
  const item = { type: 'Button', name: 'Inspector', x: 0, y: 220, width: 160, height: 80, nativeId: 'PRIVATE' }
  const fixture = sanitizeResolve({
    hit: { window: privateWindow, control: { ...item, hitId: 'PRIVATE', panel: 'PRIVATE', selectedTool: 'PRIVATE',
      actions: ['Press', 'PRIVATE'], ancestors: [{ type: 'Group', name: 'PRIVATE' }] } },
    point: { x: 80, y: 260 }, reason: 'ambiguous',
    tree: { window: privateWindow, elements: [{ ...item, id: 9000, name: 'PRIVATE', value: 'PRIVATE' }] }
  })
  expect(fixture.target).toMatchObject({ x: 500, y: 250, width: 100, height: 100, nativeId: 'n1', actions: ['Press'] })
  expect(fixture.point).toEqual({ x: 550, y: 300 })
  expect(fixture.elements[0]).toMatchObject({ id: 1, nativeId: 'n1', name: '' })
  expect(JSON.stringify(fixture)).not.toMatch(/PRIVATE|9000/)
})
