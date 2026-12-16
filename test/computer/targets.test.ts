import { afterEach, describe, expect, test } from 'bun:test'
import { desktopBatch } from '../../src/main/agent/runtime/batch'
import { callDetail } from '../../src/main/agent/rules'
import { disposeAll, fakeShot, harness, textOf, until } from './fakes'
import { scenarios, simulateNamed } from './namedPlans'

afterEach(disposeAll)
const target = { role: 'Edit', label: 'Search', process: 'notepad', window: 'Notepad' }
const args = { target, text: 'cats', expect: { value: 'cats' }, screenshot: false }
const field = { id: 3, type: 'Edit', name: 'Search', x: 5, y: 8, width: 80, height: 10, value: '' }
const window = fakeShot.window

describe('live desktop plans', () => {
  for (const scenario of scenarios) test(scenario + ' verifies rerendered controls in one response', async () => {
    const r = await simulateNamed(scenario, true)
    expect(r.ok).toBe(true)
    expect(r.responses).toBe(1)
    expect(r.permissions).toBe(r.verified)
    expect(r.steps).toHaveLength(r.verified)
    expect(r.steps.every(s => s.ok)).toBe(true)
    expect(JSON.stringify(r.steps)).not.toContain('a@example.org')
    expect(r.wrongTargets + r.duplicates).toBe(0)
  })

  for (const fault of ['modal', 'changed app', 'correction', 'pixels', 'ask', 'approval', 'deny', 'missing', 'duplicate', 'partial'] as const)
    test('stops the plan on ' + fault, async () => {
      const r = await simulateNamed('Compose', true, fault)
      expect(r.inputs).toEqual(fault === 'deny' ? [] : fault === 'duplicate' || fault === 'partial' ? ['Compose', 'To'] : ['Compose'])
      expect(r.wrongTargets + r.duplicates).toBe(0)
      const last = r.results.at(-1)!
      if (fault === 'duplicate') {
        expect(textOf(last)).toContain('Ambiguous')
        expect(r.permissions).toBe(3)
      } else expect(last.skipped).toBe(true)
      if (['approval', 'ask', 'pixels', 'deny'].includes(fault)) expect(r.permissions).toBe(1)
      if (fault === 'partial') {
        expect(textOf(r.results[0])).toContain('Completed')
        expect(textOf(r.results[1])).toContain('Uncertain')
        expect(textOf(last)).toContain('Skipped')
        expect(r.steps.map(s => s.ok)).toEqual([true, false])
      }
      if (fault === 'missing') expect(textOf(r.results[0])).toContain('Uncertain')
    })

  for (const fault of ['wrong focus', 'lost focus'] as const)
    test('a shortcut never releases the named fill after ' + fault, async () => {
      const r = await simulateNamed('Find shortcut', true, fault)
      expect(r.inputs).toEqual(['ctrl+f'])
      expect(r.ok).toBe(false)
      expect(r.results[1]?.is_error).toBe(true)
    })

  test('focus navigation joins named plans without changing standalone key batches', () => {
    const fill = { name: 'mcp__computer__type_text', input: args, call_id: 'a', def: undefined }
    for (const combo of ['tab', 'shift+tab', 'ctrl+f', 'cmd+f', 'enter', 'ctrl+s']) {
      const key = { name: 'mcp__computer__press_keys', input: { combo, expect: { focus: 'Search' } }, call_id: 'b', def: undefined }
      expect(desktopBatch([key])!.deadline).toBeUndefined()
      const allowed = !['enter', 'ctrl+s'].includes(combo)
      expect(desktopBatch([key, fill])!.before(key) === undefined).toBe(allowed)
      const blind = { ...key, input: { combo } }
      expect(desktopBatch([blind, fill])!.before(blind)).toBeDefined()
    }
  })

  test('approval preview identifies the named destination', () => {
    const detail = callDetail(args, 'mcp__computer__type_text')
    expect(detail).toContain('notepad')
    expect(detail).toContain('Edit “Search”')
  })

  test('limits a named response to six steps', () => {
    const call = { name: 'mcp__computer__type_text', input: args, call_id: 'a', def: undefined }
    const batch = desktopBatch([call])!
    for (let i = 0; i < 6; i++) {
      expect(batch.before(call)).toBeUndefined()
      batch.after(call, { verified: true })
    }
    expect(batch.before(call)).toContain('limit')
  })

  test('a repeated goal verifies without duplicate entry', async () => {
    let value = '', writes = 0
    const h = await harness({
      uiTree: async () => ({ window, elements: [{ ...field, value }] }),
      elementState: async () => ({ ...field, value }),
      setValue: async (_, text) => { writes++; value = text; return 'set' }
    })
    const r = await h.reply()
    for (let i = 0; i < 2; i++) expect(textOf(await r.tool('type_text', args))).toContain('Local check: verified')
    expect(writes).toBe(1)
  })

  for (const fault of ['truncated', 'disabled', 'stale', 'unreadable', 'private draft', 'switch during scan', 'tree modal', 'dialog', 'wrong title'])
    test('never types when resolution encounters ' + fault, async () => {
      const h = await harness({
        uiTree: async () => ({
          window: { ...window, modal: fault === 'tree modal' },
          elements: [{ ...field, disabled: fault === 'disabled' }, ...(fault === 'dialog' ? [{ ...field, type: 'Dialog', id: 4 }] : [])],
          truncated: fault === 'truncated'
        }),
        elementState: async () => ({ ...field, name: fault === 'stale' ? 'Other' : field.name,
          value: fault === 'unreadable' ? undefined : fault === 'private draft' ? 'private draft' : '' }),
        actualForeground: async () => fault === 'switch during scan' ? { ...window, process: 'other' } : window
      })
      const r = await h.reply()
      const out = await r.tool('type_text', fault === 'wrong title' ? { ...args, target: { ...target, window: 'Other' } } : args)
      expect(out).toMatchObject({ isError: true })
      expect(textOf(out)).not.toContain('private draft')
      expect(h.calls.some(x => /^(type|set|click|keys) /.test(x))).toBe(false)
    })

  test('rejects contradictory goals and implicit submission paths before entry', async () => {
    const h = await harness()
    const r = await h.reply()
    for (const patch of [{ expect: undefined }, { submit: true }, { element: 4 }, { expect: { value: 'dogs' } },
      { text: 'cats\n', expect: { value: 'cats\n' } }, { timeout_ms: 6000 }]) {
      expect(await r.tool('type_text', { ...args, ...patch })).toMatchObject({ isError: true })
    }
    expect(h.calls.filter(c => c !== 'remember')).toEqual([])
  })

  for (const stop of [false, true]) test('a slow scan cannot dispatch after ' + (stop ? 'Stop' : 'timeout'), async () => {
    let started = false, cancelled = false, release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const h = await harness({
      uiTree: async () => { started = true; await wait; return { window, elements: [field] } },
      elementState: async () => field,
      cancel: async () => { cancelled = true }
    })
    const r = await h.reply()
    const pending = r.tool('type_text', { ...args, timeout_ms: stop ? 3000 : 150 })
    await until(() => started)
    if (stop) await h.run(h.cu.stop)
    const result = await pending
    expect(result).toMatchObject({ isError: true })
    expect(cancelled).toBe(true)
    release()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(h.calls.some(x => x.startsWith('set '))).toBe(false)
  })
})

test('an already visible result cannot verify a click', async () => {
  let clicks = 0
  const h = await harness({
    uiTree: async () => ({ window, elements: [field, { ...field, type: 'Button', id: 4 }] }),
    invoke: async () => { clicks++; return 'invoked' }
  })
  const r = await h.reply()
  const out = await r.tool('click', { target: { ...target, role: 'Button' }, expect: { target }, screenshot: false })
  expect(textOf(out)).toContain('already visible')
  expect(clicks).toBe(0)
})

test('a named toggle checks the state on its replacement and never toggles twice', async () => {
  let checked = false, clicks = 0, id = 0
  const box = () => ({ ...field, type: 'CheckBox', id, checked })
  const h = await harness({
    uiTree: async () => { id++; return { window, elements: [box()] } },
    elementState: async () => box(),
    invoke: async () => { clicks++; checked = !checked; return 'toggled' }
  })
  const r = await h.reply()
  const checkbox = { ...target, role: 'CheckBox' }
  for (let i = 0; i < 2; i++) {
    const out = await r.tool('click', { target: checkbox, expect: { target: checkbox, checked: true }, screenshot: false })
    expect(textOf(out)).toContain('Local check: verified')
  }
  expect(clicks).toBe(1)
})

test('a window title in another process cannot steal a named switch', async () => {
  let switches = 0
  const h = await harness({
    windows: async () => [{ ...window, process: 'other' }],
    focusWindow: async () => { switches++; return window }
  })
  const r = await h.reply()
  const out = await r.tool('focus_window', { title: window.title, expect: { target } })
  expect(out).toMatchObject({ isError: true })
  expect(switches).toBe(0)
})

for (const change of [{ name: 'Subject' }, { x: 10 }, { width: 10 }, { value: 'existing draft' }, { valueTruncated: true }]) {
  test('named entry rejects dispatch-time change to ' + Object.keys(change)[0], async () => {
    let reads = 0, writes = 0
    const h = await harness({
      uiTree: async () => ({ window, elements: [field] }),
      elementState: async () => ++reads === 1 ? field : { ...field, ...change },
      setValue: async () => { writes++; return 'set' }
    })
    const r = await h.reply()
    const out = await r.tool('type_text', args)
    expect(out).toMatchObject({ isError: true })
    expect(reads).toBe(2)
    expect(writes).toBe(0)
    expect(JSON.stringify(out)).not.toContain('existing draft')
  })
}

test('named click blocks a switch between two benign buttons before dispatch', async () => {
  let reads = 0, presses = 0
  const button = { ...field, type: 'Button', name: 'Find' }
  const h = await harness({
    uiTree: async () => ({ window, elements: [button] }),
    elementState: async () => ++reads === 1 ? button : { ...button, name: 'Refresh' },
    invoke: async () => { presses++; return 'invoked' }
  })
  const r = await h.reply()
  const out = await r.tool('click', { target: { ...target, role: 'Button', label: 'Find' }, expect: { target } })
  expect(out).toMatchObject({ isError: true })
  expect(reads).toBe(2)
  expect(presses).toBe(0)
})
