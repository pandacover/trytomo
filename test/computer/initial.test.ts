import { afterEach, expect, test } from 'bun:test'
import { DEFAULT_ACCESS, decide } from '../../src/main/agent/rules'
import type { UiElement, WindowInfo } from '../../src/main/computer/platform/types'
import { disposeAll, fakeShot, harness } from './fakes'

afterEach(disposeAll)

async function fixture() {
  const current: WindowInfo = { ...fakeShot.window, id: 'window', screen: fakeShot.screen }
  const field = { id: 'focused', type: 'Edit', name: 'Search', value: 'private-focus' }
  const element: UiElement = { ...fakeShot.screen, id: 7, type: 'Edit', name: 'Search', value: 'private-value' }
  const state = {
    window: current, front: current, field,
    elements: [element, { ...element, id: 8, sensitive: true, name: 'private-label' },
      { ...element, id: 9, type: 'SecureTextField', name: 'private-password' },
      { ...element, id: 10, name: 'private-value' },
      { ...element, id: 12, type: 'Button', name: 'Open private-value', value: undefined },
      { ...element, id: 11, type: 'Document', name: 'private-content' }],
    reads: 0, shots: 0, restores: 0, permission: 'allow' as 'allow' | 'block' | 'ask'
  }
  const h = await harness({
    foreground: async () => { state.reads++; return state.window },
    focused: async () => { state.reads++; return state.field },
    actualForeground: async () => { state.reads++; return state.front },
    uiTree: async () => { state.reads++; return { window: state.window, elements: state.elements } },
    screenshot: async () => { state.shots++; return fakeShot },
    restoreFocus: async () => { state.restores++; return current }
  })
  const steering = new AbortController()
  const steps: unknown[] = []
  const worker = (id: string) => h.cu.module({
    messageId: id, sessionId: id, signal: new AbortController().signal,
    step: async step => { steps.push(step) }, attach: async () => {}
  }, {
    mode: h.mode, intervention: id === 'first' ? () => steering.signal : undefined,
    decide: (name, input) => decide({ ...DEFAULT_ACCESS, rules: { 'computer.look': state.permission } }, name, input)
  })
  const first = worker('first'), second = worker('second')
  const signal = new AbortController()
  return { state, h, steering, steps, first, second, signal,
    prepare: () => first.initialObservation!(signal.signal),
    other: () => second.initialObservation!(new AbortController().signal),
    finish: async () => { await first.end?.(); await second.end?.() } }
}

test('the initial desktop read supplies named controls once without pixels, private values, input or focus restoration', async () => {
  const f = await fixture()
  try {
    const ready = await f.prepare()
    expect(ready).not.toBeNull()
    expect(await f.other()).toBeNull()
    const text = await ready!.read()
    expect(text).toContain('7 Edit "Search"')
    expect(text).not.toContain('private-')
    expect(await ready!.read()).toBeNull()
    expect(await f.other()).toBeNull()
    expect(f.state.shots).toBe(0)
    expect(f.state.restores).toBe(0)
    expect(f.h.calls.filter(x => x !== 'remember')).toEqual([])
    expect(f.steps).toEqual([])
  } finally { await f.finish() }
})

for (const mode of ['ask', 'block', 'teach'] as const) test('skip initial desktop access without prompting in ' + mode, async () => {
  const f = await fixture()
  try {
    if (mode === 'teach') f.h.setMode('teach')
    else f.state.permission = mode
    expect(await f.prepare()).toBeNull()
    expect(f.state.reads).toBe(0)
    expect(f.h.cu.waiting()).toBeNull()
  } finally { await f.finish() }
})

for (const change of ['modal', 'window', 'display', 'focus', 'front', 'permission', 'steering', 'abort', 'discard'] as const)
  test('drop the initial desktop reservation before send on ' + change, async () => {
    const f = await fixture()
    try {
      const ready = await f.prepare()
      expect(ready).not.toBeNull()
      const s = f.state
      switch (change) {
        case 'modal': s.window = { ...s.window, modal: true }; break
        case 'window': s.window = { ...s.window, id: 'replacement' }; break
        case 'display': s.window = { ...s.window, screen: { ...fakeShot.screen, x: 2048 } }; break
        case 'focus': s.field = { ...s.field, id: 'other' }; break
        case 'front': s.front = { ...s.front, id: 'other' }; break
        case 'permission': s.permission = 'block'; break
        case 'steering': f.steering.abort(); break
        case 'abort': f.signal.abort(); break
        case 'discard': ready!.discard?.(); break
      }
      expect(await ready!.read()).toBeNull()
      expect(s.shots).toBe(0)
      expect(s.restores).toBe(0)
      s.permission = 'allow'
      s.window = { ...fakeShot.window, id: 'window', screen: fakeShot.screen }
      const next = await f.other()
      expect(next).not.toBeNull()
      next?.discard?.()
    } finally { await f.finish() }
  })

for (const change of ['Dialog', 'Button'] as const) test('drop an initial read after a new ' + change + ' appears in the window', async () => {
  const f = await fixture()
  try {
    const ready = await f.prepare()
    f.state.elements.push({ ...f.state.elements[0]!, id: 22, type: change, name: 'Review' })
    expect(await ready!.read()).toBeNull()
    expect(f.state.shots).toBe(0)
  } finally { await f.finish() }
})
