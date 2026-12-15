import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import type { Decision } from '../../src/main/computer/decision'
import { makeDispatch, type Delivery, type Input } from '../../src/main/computer/dispatch'
import type { Platform, UiElement } from '../../src/main/computer/platform/types'
import { fakePlatform } from './fakes'

const window = { process: 'gallery', title: 'Albums', id: 'w1' }
const button = { id: 7, nativeId: 'b1', name: 'Shuffle photos', type: 'Button', x: 10, y: 20, width: 100, height: 30 }
const hit = { ...button, hitId: 'hit-1', enabled: true, modal: false, actions: ['invoke'] }
const focus = { id: button.nativeId, name: button.name, type: button.type }
const center = { x: 60, y: 35 }
const invoke: Input = { kind: 'invoke', id: button.id, expected: button }
const click: Input = { kind: 'click', x: 25, y: 28, button: 'left', count: 1, modifiers: [] }
const enter: Input = { kind: 'keys', combo: 'enter' }

async function run(op: Input, overrides: Partial<Platform> = {}) {
  const decisions: Decision[] = []
  const sent: Delivery[] = []
  const { p } = fakePlatform({
    foreground: async () => window,
    elementState: async () => button,
    focused: async () => focus,
    pointAt: async () => ({ window, control: hit }),
    uiTree: async () => ({ window, elements: [button] }),
    ...overrides
  })
  const dispatch = makeDispatch(p, () => Effect.die('Unexpected approval'), Date.now, d => decisions.push(d))
  await Effect.runPromise(Effect.result(dispatch(window, op, () => true, async delivery => sent.push(delivery))))
  expect(decisions).toHaveLength(1)
  return { decision: decisions[0]!, sent }
}

test('an unfamiliar button outside a toolbar or sensitive form allows a verified click or invocation', async () => {
  for (const op of [click, invoke]) {
    const { decision, sent } = await run(op)
    expect(decision).toMatchObject({ reason: 'routine', outcome: 'allowed', inspections: 1 })
    expect(sent).toEqual([{ hitId: hit.hitId, expectedForm: [button], ...(op.kind === 'invoke' && { point: center }) }])
  }
})

test('keyboard activation binds the focused button to its native hit in one inspection', async () => {
  for (const combo of ['enter', 'return', 'space']) {
    const { decision, sent } = await run({ kind: 'keys', combo })
    expect(decision).toMatchObject({ reason: 'routine', outcome: 'allowed', inspections: 1 })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.keyCheck).toMatchObject({ focusId: focus.id, hitId: hit.hitId, point: center, expectedForm: [button] })
  }
})

test('a different native button with the same name and bounds cannot receive the action', async () => {
  for (const op of [invoke, enter]) {
    const { decision, sent } = await run(op, {
      pointAt: async () => ({ window, control: { ...hit, nativeId: 'b2' } })
    })
    expect(decision).toMatchObject({ reason: 'target_changed', outcome: 'blocked' })
    expect(sent).toEqual([])
  }
})

test('a reused list ID cannot redirect a retained invocation or text entry to a replacement control', async () => {
  const field = { ...button, type: 'Edit', name: 'Caption', value: '' }
  for (const live of [button, field]) {
    const expected = { ...live, nativeId: 'previous' }
    const op: Input = live === button
      ? { kind: 'invoke', id: live.id, expected }
      : { kind: 'entry', id: live.id, expected, text: 'Summer' }
    const { decision, sent } = await run(op, { elementState: async () => live })
    expect(decision).toMatchObject({ reason: 'target_changed', outcome: 'blocked' })
    expect(sent).toEqual([])
  }
})

test('changing focus after the hit check blocks activation', async () => {
  let current = focus
  const { decision, sent } = await run(enter, {
    focused: async () => current,
    pointAt: async () => {
      current = { ...focus, id: 'b2' }
      return { window, control: hit }
    }
  })
  expect(decision).toMatchObject({ reason: 'target_changed', outcome: 'blocked' })
  expect(sent).toEqual([])
})

test('an unfamiliar button cannot bypass approval in a sensitive form', async () => {
  for (const name of ['Recipient', 'Recipient *', 'Ontvanger', 'Amount', 'Target file', 'Password', 'Password (required)']) {
    const field: UiElement = { id: 8, name, type: 'Edit', x: 10, y: 70, width: 100, height: 30 }
    for (const op of [click, invoke, enter]) {
      const { decision, sent } = await run(op, { uiTree: async () => ({ window, elements: [field, button] }) })
      expect(decision).toMatchObject({ reason: 'approval_required', outcome: 'blocked', inspections: 1 })
      expect(sent).toEqual([])
    }
  }
})

test('a partial inspection cannot rule out a sensitive form', async () => {
  const { decision, sent } = await run(click, {
    uiTree: async () => ({ window, elements: [button], truncated: true })
  })
  expect(decision).toMatchObject({ reason: 'budget_exhausted', outcome: 'blocked' })
  expect(sent).toEqual([])
})

test('toolbar placement cannot exempt a possible submit button from inspecting its form', async () => {
  const control = { ...hit, ancestors: [{ type: 'ToolBar', name: 'Actions' }] }
  const field = { ...button, id: 8, type: 'Edit', name: 'Recipient' }
  const { decision, sent } = await run(click, {
    pointAt: async () => ({ window, control }),
    uiTree: async () => ({ window, elements: [field, button] })
  })
  expect(decision.reason).toBe('approval_required')
  expect(sent).toEqual([])
})

test('a secure field blocks an unfamiliar action even without a readable label or value', async () => {
  for (const marker of [{ type: 'Password', disabled: true }, { type: 'Edit', sensitive: true }]) {
    const field = { ...button, ...marker, id: 8, name: '' }
    const { decision, sent } = await run(click, { uiTree: async () => ({ window, elements: [field, button] }) })
    expect(decision.reason).toBe('approval_required')
    expect(sent).toEqual([])
  }
})
