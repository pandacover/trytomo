import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { sanitizeResolve } from '../../scripts/resolve-fixture'
import { makeDispatch, type Input } from '../../src/main/computer/dispatch'
import type { Decision } from '../../src/main/computer/decision'
import { DesktopInputError, type DesktopTarget, type UiElement } from '../../src/main/computer/platform/types'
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
  const fields: UiElement[] = [
    { ...box, type: control.type, name: control.name, id: 1, nativeId: control.nativeId },
    { ...box, id: 2, y: 100, type: 'Edit', name: 'Target file', value: 'A.mov' },
    { ...box, id: 3, y: 160, type: 'Edit', name: 'New content', value: 'synthetic blue frame' }
  ]
  const state = {
    hovered: control.hitId, onHover: () => {}, expectedForm: undefined as readonly UiElement[] | undefined,
    presses: 0, scans: 0, cards: [] as string[], approve: () => false
  }
  const decisions: Decision[] = []
  const { p } = fakePlatform({
    name: platform, foreground: async () => window, restoreFocus: async () => window,
    pointAt: async () => ({ window, control }),
    uiTree: async () => {
      state.scans++
      return { window, elements: structuredClone(fields) }
    },
    click: async (_x, _y, _button, _count, _modifiers, id, form) => {
      state.expectedForm = form
      state.onHover()
      if (!id || id !== state.hovered || ((form || control.name === 'Overwrite') && JSON.stringify(form) !== JSON.stringify(fields)))
        throw new DesktopInputError('target_changed')
      state.presses++
    }
  })
  const dispatch = makeDispatch(p, (title, detail) => Effect.sync(() => {
    state.cards.push(title + ' ' + detail)
    return state.approve()
  }), Date.now, d => decisions.push(d))
  const run = async () => {
    await Effect.runPromise(Effect.result(dispatch(window, click, () => true, ({ hitId, expectedForm, editorEvidence }) =>
      p.click(click.x, click.y, 'left', 1, undefined, hitId, expectedForm, editorEvidence))))
    return decisions.at(-1)!
  }
  return { fields, run, state, decisions }
}

for (const os of ['windows', 'macos', 'linux'] as const) {
  const panelButton = ({
    windows: { actions: ['invoke', 'toggle'], property: 'checked' },
    macos: { actions: ['Press'], property: 'selected' },
    linux: { actions: ['invoke'], property: 'expanded' }
  } as const)[os]

  function mediaPool() {
    const fixture = replay(os, { name: 'Media Pool', actions: panelButton.actions })
    fixture.fields.splice(1) // No overwrite fields in the editing panel.
    fixture.fields[0]![panelButton.property] = false
    return fixture
  }

  test(os + ' inactive panel button carries its state through the pre-press check', async () => {
    const { run, state, fields } = mediaPool()
    expect(await run()).toMatchObject({ reason: 'routine', outcome: 'allowed', inspections: 1 })
    expect(state.expectedForm).toEqual(fields)
    expect(state.scans).toBe(1)
    expect(state.presses).toBe(1)
    expect(state.cards).toEqual([])
  })

  test(os + ' a sibling button cannot supply the panel button state', async () => {
    const { run, state, fields } = mediaPool()
    fields.push({ ...fields[0]!, id: 2, nativeId: 'n2', x: 550 })
    delete fields[0]![panelButton.property]
    expect(await run()).toMatchObject({ reason: 'ambiguous', outcome: 'blocked', inspections: 1 })
    expect(state.presses).toBe(0)
    expect(state.cards).toEqual([])
  })

  test(os + ' a panel button whose state changes on hover stops before the press', async () => {
    const { run, state, fields } = mediaPool()
    state.onHover = () => { fields[0]![panelButton.property] = true }
    expect(await run()).toMatchObject({ reason: 'target_changed', outcome: 'blocked', inspections: 1 })
    expect(state.expectedForm?.[0]?.[panelButton.property]).toBe(false)
    expect(fields[0]![panelButton.property]).toBe(true)
    expect(state.presses).toBe(0)
    expect(state.cards).toEqual([])
  })

  test(os + ' synthetic Resolve routine edits press once without a handoff', async () => {
    for (const patch of [{}, { name: 'Inspecteur', panel: 'Chronologie' },
      { name: 'Timeline', type: os === 'macos' ? 'Group' : 'Custom', actions: [], ancestors: [] },
      { name: 'Zoom', type: 'Slider', actions: os === 'macos' ? ['Increment', 'Decrement'] : ['range'],
        ancestors: [{ name: 'Transform', type: { windows: 'DataItem', macos: 'Row', linux: 'Row' }[os] }] }]) {
      const { run, state } = replay(os, patch)
      expect(await run()).toMatchObject({ platform: os, reason: 'routine', outcome: 'allowed' })
      expect(state.presses).toBe(1)
      expect(state.cards).toEqual([])
    }
  })

  const surface = { name: '', type: os === 'macos' ? 'Group' : 'Custom', panel: '', actions: [], ancestors: [] }
  test(os + ' inert timeline points need no panel name or selected tool', async () => {
    const { run, state } = replay(os, surface)
    expect(await run()).toMatchObject({ reason: 'routine', outcome: 'allowed', inspections: 0 })
    expect(state.scans).toBe(0)
    expect(state.presses).toBe(1)
    expect(state.cards).toEqual([])
  })

  test(os + ' unknown actions do not establish an inert timeline point', async () => {
    const { run, state } = replay(os, { ...surface, actions: undefined })
    expect(await run()).toMatchObject({ reason: 'ambiguous', outcome: 'blocked' })
    expect(state.presses).toBe(0)
  })

  test(os + ' synthetic Resolve overlay, modal and hover replacement stop before input', async () => {
    for (const [patch, reason] of [
      [{ name: '', type: 'Group', panel: '', selectedTool: '', ancestors: [] }, 'ambiguous'],
      [{ modal: true }, 'unsafe_ancestor'],
      [{ ...surface, modal: true }, 'unsafe_ancestor'],
      [surface, 'target_changed'],
      [{}, 'target_changed']
    ] as const) {
      const { state, run } = replay(os, patch)
      if (reason === 'target_changed') state.hovered = 'hit-2'
      expect(await run()).toMatchObject({ reason, outcome: 'blocked' })
      expect(state.presses).toBe(0)
      expect(state.cards).toEqual([])
    }
  })

  test(os + ' synthetic Resolve overwrite requires a new exact decision', async () => {
    const { state, run, fields, decisions } = replay(os, { name: 'Overwrite', ancestors: [] })
    expect(await run()).toMatchObject({ reason: 'approval_denied' })
    expect(state.presses).toBe(0)
    fields[1]!.value = 'B.mov'
    state.approve = () => { fields[2]!.value = 'synthetic red frame'; return true }
    expect(await run()).toMatchObject({ reason: 'target_changed' })
    expect(state.presses).toBe(0)
    state.approve = () => true
    expect(await run()).toMatchObject({ reason: 'approval_required', outcome: 'approved' })
    expect(state.cards[2]).toContain('B.mov')
    expect(state.cards[2]).toContain('synthetic red frame')
    expect(await run()).toMatchObject({ reason: 'repeat_blocked' })
    expect(state.cards).toHaveLength(3)
    expect(state.presses).toBe(1)
    expect(JSON.stringify(decisions)).not.toMatch(/\.mov|frame/)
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
