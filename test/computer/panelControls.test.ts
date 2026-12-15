import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import type { Decision } from '../../src/main/computer/decision'
import { makeDispatch, type Delivery, type Input } from '../../src/main/computer/dispatch'
import type { DesktopTarget, Platform, UiElement } from '../../src/main/computer/platform/types'
import { fakePlatform } from './fakes'

const window = { id: 'w1', process: 'unfamiliar-app', title: 'Workspace' }
const button = { id: 7, nativeId: 'panel', type: 'Button', name: 'Media Pool', x: 10, y: 20, width: 80, height: 30 }
const center = { x: 50, y: 35 }
const click: Input = { kind: 'click', ...center, button: 'left', count: 1, modifiers: [] }
const invoke = (expected: UiElement): Input => ({ kind: 'invoke', id: expected.id, expected })

for (const os of ['windows', 'macos', 'linux'] as const) {
  const press = os === 'macos' ? 'Press' : 'invoke'

  async function run(element: UiElement, input: Input, hit: Partial<DesktopTarget> = {}, elements = [element]) {
    const { name, type, nativeId, x, y, width, height } = element
    // State belongs to the tree. A generic native press alone cannot establish a toggle.
    const control = {
      name, type, nativeId, x, y, width, height, hitId: 'bound', enabled: true, modal: false,
      ancestors: [{ type: 'ToolBar', name: 'Workspace' }], actions: [press], ...hit
    }
    let scans = 0
    const decisions: Decision[] = []
    const sent: Delivery[] = []
    const { p } = fakePlatform({
      name: os,
      foreground: async () => window,
      focused: async () => ({ id: nativeId, type, name }),
      elementState: async () => element,
      pointAt: async () => ({ window, control }),
      uiTree: async () => { scans++; return { window, elements } }
    })
    const dispatch = makeDispatch(p, () => Effect.die('Unexpected approval'), Date.now, d => decisions.push(d))
    await Effect.runPromise(Effect.result(dispatch(window, input, () => true, async delivery => sent.push(delivery))))
    expect(decisions).toHaveLength(1)
    const decision = decisions[0]!
    expect(decision.platform).toBe(os)
    if (decision.outcome === 'blocked') expect(sent).toEqual([])
    return { decision, scans, sent }
  }

  test(os + ' native tab, toggle and selection semantics need no tree inspection', async () => {
    for (const [type, name, action, state] of [
      ['Tab', 'Media Pool', press, {}], ['TabItem', 'Mixer', 'select', { selected: true }],
      ['ToggleButton', 'Effects', press, { checked: false }], ['ToggleButton', 'Play/Pause', 'toggle', { checked: true }],
      ['Button', 'Play/Pause', 'toggle', {}], ['Button', 'Médiathèque', 'expand', {}], ['Button', 'エフェクト', 'select', {}]
    ] as const) {
      const element = { ...button, type, name, ...state }
      for (const input of [click, invoke(element)]) {
        const { decision, scans, sent } = await run(element, input, { actions: [action] })
        expect(decision).toMatchObject({ outcome: 'allowed', reason: 'routine', inspections: 0 })
        expect(scans).toBe(0)
        expect(sent).toEqual([{ hitId: 'bound', ...(input.kind === 'invoke' && { point: center }) }])
      }
    }
  })

  test(os + ' only native expansion or selection disambiguates Sort order', async () => {
    const sort = { ...button, name: 'Sort order' }
    for (const input of [click, invoke(sort), { kind: 'keys', combo: 'space' } as const]) {
      for (const action of ['select', os === 'macos' ? 'ShowMenu' : 'expand']) {
        const { decision } = await run(sort, input, { actions: [action] })
        expect(decision.outcome).toBe('allowed')
      }
      for (const actions of [[press], [press, 'expand'], ['toggle'], []]) {
        const { decision } = await run(sort, input, { actions })
        expect(decision.outcome).toBe('blocked')
      }
    }
    for (const name of ['Purge archive', 'Wipe workspace', 'Place order', 'Sort order and pay']) {
      const { decision } = await run({ ...button, name, checked: true }, click, { actions: ['expand'] })
      expect(decision.reason).toBe('approval_required')
    }
  })

  test(os + ' a split menu state cannot authorize the primary action', async () => {
    for (const type of ['SplitButton', 'Button']) {
      for (const expanded of [false, true]) {
        const go = { ...button, type, name: 'Go', expanded, panelId: 'actions' }
        if (type === 'SplitButton') expect((await run(go, click)).decision.outcome).toBe('blocked')
        for (const input of [click, invoke(go), { kind: 'keys', combo: 'space' } as const]) {
          const mixed = await run(go, input, { actions: [press, 'expand'] })
          expect(mixed.decision.outcome).toBe('blocked')
          const menu = await run(go, input, { actions: ['expand'] })
          expect(menu.decision.outcome).toBe('allowed')
          expect(menu.scans).toBe(input.kind === 'keys' ? 1 : 0)
        }
      }
    }
  })

  test(os + ' a press-only toolbar button binds its own state after one inspection', async () => {
    for (const state of [
      { name: 'Media Pool', selected: false }, { name: 'Mixer', expanded: false },
      { name: 'Effects', checked: false }, { name: 'Play/Pause', checked: true },
      { name: 'Mezclador', expanded: true }, { name: 'メディアプール', selected: true }
    ]) {
      const element = { ...button, ...state }
      const tree = [{ ...element, id: 42 }] // New list ID, same native object.
      for (const input of [click, invoke(element), { kind: 'keys', combo: 'space' } as const]) {
        const { decision, scans, sent } = await run(element, input, {}, tree)
        expect(decision).toMatchObject({ outcome: 'allowed', reason: 'routine', inspections: 1 })
        expect(scans).toBe(1)
        expect(sent).toHaveLength(1)
        expect(sent[0]).toMatchObject({ hitId: 'bound', expectedForm: tree })
        if (input.kind === 'invoke') expect(sent[0]?.point).toEqual(center)
        if (input.kind === 'keys') expect(sent[0]?.keyCheck).toMatchObject({
          focusId: element.nativeId, hitId: 'bound', point: center, expectedForm: tree
        })
      }
    }
  })

  test(os + ' a stale, disabled, duplicate or neighboring control cannot supply toolbar state', async () => {
    const panel = { ...button, selected: true }
    for (const tree of [
      [button], [button, { ...panel, id: 8, nativeId: 'neighbor', x: 100 }],
      [{ ...panel, nativeId: 'replacement' }], [{ ...panel, x: 11 }],
      [{ ...panel, disabled: true }], [panel, { ...panel, id: 8 }]
    ]) {
      const { decision } = await run(button, click, {}, tree)
      expect(decision).toMatchObject({ outcome: 'blocked', reason: 'ambiguous', inspections: 1 })
    }
    const disabled = await run(panel, click, { enabled: false, actions: ['select'] })
    expect(disabled.decision).toMatchObject({ outcome: 'blocked', reason: 'stale_hit' })
    const stale = await run(panel, invoke({ ...panel, selected: false }), { actions: ['select'] })
    expect(stale.decision).toMatchObject({ outcome: 'blocked', reason: 'target_changed' })
  })

  test(os + ' unsupported roles, empty actions and mixed editor actions cannot become ordinary presses', async () => {
    for (const type of ['Link', 'Hyperlink', 'MenuItem', 'SplitButton']) {
      const { decision } = await run({ ...button, type }, click, { ancestors: [] })
      expect(decision.outcome).toBe('blocked')
    }
    for (const type of ['ToggleButton', 'Tab', 'TabItem']) {
      const { decision } = await run({ ...button, type }, click, { actions: [] })
      expect(decision.outcome).toBe('blocked')
    }
    const { decision } = await run({ ...button, name: 'Inspector' }, click, { panel: 'Timeline', actions: [press, 'other'] })
    expect(decision.outcome).toBe('blocked')
    for (const field of [{ type: 'Button', name: 'Recipient' }, { type: 'Edit', name: 'Recipient email' }]) {
      const go = { ...button, name: 'Go' }
      const sibling = { ...button, ...field, id: 8, nativeId: 'recipient', y: 75 }
      const result = await run(go, click, { ancestors: [] }, [go, sibling])
      expect(result.decision.reason).toBe('approval_required')
    }
  })

  test(os + ' selection state cannot override an unknown native action or a submission', async () => {
    for (const type of ['Tab', 'TabItem', 'Button', 'ToggleButton']) {
      const panel = { ...button, type, checked: true }
      const unknown = await run(panel, click, { actions: ['toggle', 'open'] })
      expect(unknown.decision).toMatchObject({ outcome: 'blocked', reason: 'ambiguous' })
    }
    const submit = await run({ ...button, name: 'Submit', checked: true }, click, { actions: ['toggle'] })
    expect(submit.decision).toMatchObject({ outcome: 'blocked', reason: 'approval_required' })
    const panel = { ...button, expanded: false }
    const unrelated = { ...button, id: 8, nativeId: 'submit', name: 'Submit', x: 100 }
    const other = await run(unrelated, invoke(unrelated), {}, [panel, unrelated])
    expect(other.decision).toMatchObject({ outcome: 'blocked', reason: 'approval_required' })
    const recipient = { ...button, id: 8, nativeId: 'field', y: 80, type: 'Edit', name: 'Recipient' }
    const possibleSubmit = await run(panel, click, {}, [panel, recipient])
    expect(possibleSubmit.decision).toMatchObject({ outcome: 'blocked', reason: 'approval_required', inspections: 1 })
  })
}
