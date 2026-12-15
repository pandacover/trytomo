import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { makeControl } from '../../src/main/computer/control'
import type { Decision } from '../../src/main/computer/decision'
import { makeDispatch, type Delivery, type Input } from '../../src/main/computer/dispatch'
import { DesktopInputError, type DesktopTarget, type UiElement } from '../../src/main/computer/platform/types'
import { fakePlatform } from './fakes'

const window = { id: 'w1', process: 'unfamiliar', title: 'Workspace' }
const bounds = { x: 10, y: 20, width: 80, height: 40 }
const click: Extract<Input, { kind: 'click' }> = { kind: 'click', x: 50, y: 40, button: 'left', count: 1, modifiers: [] }
const pixel: DesktopTarget = {
  ...bounds, type: 'Unclassified', name: '', pointOnly: true, hitId: 'pixel', enabled: true, modal: false, actions: []
}
const button = { ...bounds, type: 'Button', name: 'Preview sequence', nativeId: 'b1', id: 7 }

for (const os of ['windows', 'macos', 'linux'] as const) {
  const press = os === 'macos' ? 'Press' : 'invoke'
  const toolbar: DesktopTarget = {
    ...button, actions: [press], hitId: 'command', enabled: true, modal: false,
    ancestors: [{ type: 'ToolBar', name: 'Workspace' }]
  }

  const group = (name: string) => ({ type: 'Group', name })
  const summary = 'Selected shape actions Shapes Share Library Canvas actions Blog post'
  const workspace = [group(summary), group(''), { type: 'Document', name: 'Workspace' }]
  const palette = [group(''), group(''), group('Shapes'), group(''), group(''), group(''), ...workspace]

  async function run(control: DesktopTarget | null, input: Input = click, elements: UiElement[] = [], hovered = control?.hitId) {
    const decisions: Decision[] = []
    const sent: Delivery[] = []
    let scans = 0
    const { p } = fakePlatform({
      name: os, foreground: async () => window, elementState: async id => elements.find(e => e.id === id) ?? button,
      focused: async () => ({ id: button.nativeId, type: button.type, name: button.name }),
      pointAt: async () => ({ window, control }),
      uiTree: async () => { scans++; return { window, elements } }
    })
    const dispatch = makeDispatch(p, () => Effect.die('Unexpected approval'), Date.now, d => decisions.push(d))
    const result = await Effect.runPromise(Effect.result(dispatch(window, input, () => true, async delivery => {
      sent.push(delivery)
      if (delivery.hitId !== hovered) throw new DesktopInputError('target_changed')
    })))
    expect(decisions).toHaveLength(1)
    const decision = decisions[0]!
    expect(decision.platform).toBe(os)
    expect(result._tag).toBe(decision.outcome === 'allowed' ? 'Success' : 'Failure')
    if (decision.outcome === 'blocked' && hovered === control?.hitId) expect(sent).toEqual([])
    return { decision, sent, scans }
  }

  for (const kind of ['click', 'invoke'] as const) {
    test(os + ' a document summary cannot turn a tool selection into a submission by ' + kind, async () => {
      const tool = { ...button, name: 'Draw', checked: false }
      const target = { ...toolbar, ...tool, actions: [os === 'macos' ? 'Press' : 'toggle'],
        documentMount: true, panel: os === 'linux' ? undefined : 'Shapes', ancestors: palette }
      const input = kind === 'click' ? click : { kind, id: tool.id } as const
      const { decision, sent } = await run(target, input, [tool])
      expect(decision).toMatchObject({ outcome: 'allowed', reason: 'routine' })
      expect(sent).toHaveLength(1)
      expect(sent[0]?.hitId).toBe(target.hitId)
      for (const ancestor of [group('Send message'), group(summary), group('Payment')]) {
        const nested = { ...target, ancestors: [ancestor, ...palette] }
        expect((await run(nested, input, [tool])).decision.outcome).toBe('blocked')
      }
      const submit = { ...tool, name: 'Share' }
      expect((await run({ ...target, ...submit }, input, [submit])).decision.outcome).toBe('blocked')
    })
  }

  test(os + ' a page-wide label may also be the reported panel on an unnamed surface', async () => {
    const surface = { ...pixel, documentMount: true, panel: summary, ancestors: workspace }
    expect((await run(surface)).decision.outcome).toBe('allowed')
    for (const change of [
      { documentMount: false }, { ancestors: [group(summary)] }, { name: 'Share' },
      { panel: 'Payment' }, { ancestors: [group('Send message'), ...workspace] },
      { ancestors: [group(summary), group('Submit'), { type: 'Document', name: 'Workspace' }] }
    ]) expect((await run({ ...surface, ...change })).decision.outcome).toBe('blocked')
  })

  test(os + ' a passive pixel needs no control ID or tree scan for plain or compound clicks', async () => {
    for (const change of [{}, { modifiers: ['shift'] }, { count: 2 }, { count: 3 }, { button: 'right' }]) {
      const { decision, sent, scans } = await run(pixel, { ...click, ...change })
      expect(decision).toMatchObject({ outcome: 'allowed', reason: 'routine', inspections: 0 })
      expect(sent).toEqual([{ hitId: pixel.hitId }])
      expect(scans).toBe(0)
    }
  })

  test(os + ' incomplete or contradictory point evidence cannot authorize a click', async () => {
    for (const change of [
      { pointOnly: undefined, nativeId: 'old', type: 'Row' }, { pointOnly: undefined }, { hitId: undefined }, { enabled: undefined }, { modal: undefined },
      { actions: undefined }, { actions: [press] }, { type: 'Button' }, { panel: 'Payment' }
    ]) {
      const { decision } = await run({ ...pixel, ...change })
      expect(decision).toMatchObject({ outcome: 'blocked', reason: 'ambiguous' })
    }
    expect((await run(null)).decision.reason).toBe('ambiguous')
    for (const type of ['Window', 'Document', 'WebArea']) {
      expect((await run({ ...pixel, ancestors: [{ type, name: 'Post Production' }] })).decision.outcome).toBe('allowed')
    }
    const legacy = { ...pixel, type: 'Custom', nativeId: 'old', pointOnly: undefined }
    expect((await run(legacy, { ...click, count: 2 })).decision.outcome).toBe('blocked')
  })

  test(os + ' risk, modal and enclosing actions still block point-only clicks', async () => {
    for (const [change, reason] of [
      [{ ancestors: [{ type: 'Group', name: 'Send message' }] }, 'ambiguous'],
      [{ name: 'Send', type: 'Document' }, 'approval_required'],
      [{ name: 'Submit' }, 'approval_required'], [{ modal: true }, 'unsafe_ancestor'],
      [{ ancestors: [{ type: 'Link', name: 'Open' }] }, 'unsafe_ancestor'], [{ enabled: false }, 'stale_hit']
    ] as const) {
      const { decision } = await run({ ...pixel, ...change })
      expect(decision).toMatchObject({ outcome: 'blocked', reason })
    }
  })

  test(os + ' a hover replacement rejects the original hit without retrying', async () => {
    const { decision, sent, scans } = await run(pixel, click, [], 'replacement')
    expect(decision).toMatchObject({ outcome: 'blocked', reason: 'target_changed' })
    expect(sent).toEqual([{ hitId: pixel.hitId }])
    expect(scans).toBe(0)
  })

  test(os + ' pointer takeover during a point lookup stops the press', async () => {
    const { p, calls, moveMouse } = fakePlatform({
      name: os, restoreFocus: async () => window, foreground: async () => window,
      pointAt: async () => {
        moveMouse(400, 400)
        return { window, control: pixel }
      }
    })
    const c = makeControl(p)
    await Effect.runPromise(c.move(10, 10))
    const result = await Effect.runPromise(Effect.result(c.click(click.x, click.y, 'right', 1)))
    expect(result._tag === 'Failure' && result.failure._tag).toBe('UserTookOver')
    expect(c.paused()).toBe(true)
    expect(calls).toEqual(['move 10,10'])
  })

  test(os + ' playback binds a generic toolbar press to one inspection of the same button', async () => {
    for (const combo of ['enter', 'return', 'space']) {
      const { decision, sent } = await run(toolbar, { kind: 'keys', combo }, [button])
      expect(decision.outcome).toBe('allowed')
      expect(sent[0]?.keyCheck).toMatchObject({ focusId: button.nativeId, hitId: toolbar.hitId, expectedForm: [button] })
    }
    for (const input of [click, { kind: 'invoke', id: button.id, expected: button } as const]) {
      const { decision, scans, sent } = await run(toolbar, input, [button])
      expect(decision).toMatchObject({ outcome: 'allowed', reason: 'routine', inspections: 1 })
      expect(scans).toBe(1)
      expect(sent).toEqual([{ hitId: toolbar.hitId, expectedForm: [button], ...(input.kind === 'invoke' && { point: { x: 50, y: 40 } }) }])
    }
  })

  test(os + ' playback cannot authorize submissions, form controls or unverified toolbar actions', async () => {
    for (const name of ['Start streaming', 'Merge pull request', 'Deploy to production', 'Other command']) {
      expect((await run({ ...toolbar, name }, click, [{ ...button, name }])).decision.outcome).toBe('blocked')
    }
    const submit = { ...button, name: 'Submit' }
    const sibling = { ...button, id: 8, nativeId: 'b2', y: 80 }
    const action = await run({ ...toolbar, name: submit.name }, click, [submit])
    expect(action.decision).toMatchObject({ outcome: 'blocked', reason: 'approval_required' })
    for (const elements of [
      [button, { ...sibling, type: 'Edit', name: 'Recipient' }],
      [button, { ...sibling, type: 'Edit', name: 'Caption' }],
      [button, { ...sibling, name: 'Send' }],
      [{ ...button, nativeId: 'replacement' }]
    ]) {
      const { decision } = await run(toolbar, click, elements)
      expect(decision).toMatchObject({ outcome: 'blocked', inspections: 1 })
    }
    for (const change of [{ actions: [press, 'open'] }, { panel: 'Security' }, { enabled: false }, { nativeId: undefined }]) {
      expect((await run({ ...toolbar, ...change }, click, [button])).decision.outcome).toBe('blocked')
    }
  })
}
