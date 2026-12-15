import { afterEach, describe, expect, test } from 'bun:test'
import { Effect } from 'effect'
import { decide, DEFAULT_ACCESS } from '../../src/main/agent/rules'
import { CLICK_STEP, decideMode, handsOver } from '../../src/main/computer'
import { makeControl } from '../../src/main/computer/control'
import { compareState, ready, verify } from '../../src/main/computer/verification'
import { visualChange } from '../../src/main/computer/visual'
import { zoomText } from '../../src/main/computer/tools'
import { calls, fakeApi, opts, run, text, toolResults } from '../fakeResponses'
import { disposeAll, fakePlatform, fakeShot, harness, sleep, textOf, until } from './fakes'

afterEach(disposeAll)
const tab = { combo: 'tab', screenshot: false }
const entry = { type: 'Edit', name: 'Search' }
const owner = { sessionId: 's', messageId: 'm' }
const ctx = () => ({ ...owner, step: async () => {}, attach: async () => {}, signal: new AbortController().signal })

describe('taking control', () => {
  test('negative and quoted answers never hand over a lesson', () => {
    for (const phrase of ["Don't do it for me, show me how", 'Do not just do it', 'What does “just do it” mean?', 'Please continue', 'I didn’t say ‘just do it’']) {
      expect(handsOver(phrase)).toBe(false)
      expect(decideMode(phrase, 'teach')).toBe('teach')
    }
    expect(handsOver('Okay, just do it for me.')).toBe(true)
    for (const gesture of ['Right-click Save', 'Double-click Edit', 'Click Save twice', 'Click Save while holding Ctrl']) expect(CLICK_STEP.test(gesture)).toBe(false)
  })

  test('takeover stays latched across further calls and drops the old frame', async () => {
    const h = await harness()
    const r = await h.reply()
    await r.tool('look_at_screen')
    await r.tool('click', { x: 2, y: 3, screenshot: false })
    h.moveMouse(800, 450)
    for (let i = 0; i < 3; i++) expect(textOf(await r.tool('press_keys', tab))).toContain('taken over')
    r.mod.activity!({ kind: 'planning' })
    expect(h.overlay.last().activity?.text).toBe('You have control')
    expect(h.calls).not.toContain('keys tab')
    expect(r.steps.filter(s => s.tool === 'computer_takeover')).toHaveLength(1)
    await h.run(h.cu.userTurn)
    expect(textOf(await r.tool('click', { x: 3, y: 8 }))).toContain('look_at_screen')
    await r.tool('press_keys', tab)
    expect(h.calls.at(-1)).toBe('keys tab')
  })

  test('stop of the holder preserves another owner’s approval', async () => {
    const h = await harness()
    const r = await h.reply()
    await r.tool('look_at_screen')
    const answer = h.run(h.cu.ask(owner, 'Test', 'Other thread'))
    await until(() => h.cu.waiting() != null)
    const w = h.cu.waiting()!
    await h.run(h.cu.stopReply(r.ctx.messageId))
    expect(h.cu.waiting()).toEqual(w)
    await h.run(h.cu.approve(w.id, true))
    expect(await answer).toBe(true)
  })

  test('switching to guidance revokes pending input even if mode changes back', async () => {
    const h = await harness()
    const m = h.cu.module(ctx(), { mode: h.mode, decide: () => ({ verdict: 'ask', rule: 'computer.act', title: 'Approve', detail: '' }) })
    const pending = m.canUseTool!('mcp__computer__press_keys', tab, new AbortController().signal)
    await until(() => h.cu.waiting() != null)
    const id = h.cu.waiting()!.id
    h.setMode('teach')
    h.cu.modeChanged('m', 'teach')
    h.setMode('do')
    await h.run(h.cu.approve(id, true))
    expect((await pending)?.behavior).toBe('deny')
    expect(h.cu.waiting()).toBeNull()
    await m.end!()
  })

  for (const drift of ['window', 'field', 'pointer', 'mode']) {
    test('interrupts long typing before remaining chunks and Enter on ' + drift + ' change', async () => {
      let typed = 0
      const h = await harness({
        type: async () => {
          typed++
          if (drift === 'pointer') h.moveMouse(100, 100)
          if (drift === 'mode') { h.setMode('teach'); h.cu.modeChanged('m1', 'teach') }
        },
        actualForeground: async () => drift === 'window' && typed ? { title: 'Dialog', process: 'other' } : fakeShot.window,
        focused: async () => ({ ...entry, id: drift === 'field' && typed ? 'changed' : 'initial' })
      })
      const r = await h.reply()
      const result = await r.tool('type_text', { text: 'x'.repeat(33), submit: true })
      expect(result).toMatchObject({ isError: true })
      expect(typed).toBe(1)
      expect(h.calls).not.toContain('keys enter')
    })
  }
})

describe('the observed frame', () => {
  test('a pre-started reply cannot inherit another holder’s frame', async () => {
    const h = await harness()
    const a = await h.reply(), b = await h.reply()
    await a.tool('look_at_screen')
    await a.mod.end!()
    expect(textOf(await b.tool('click', { x: 3, y: 6 }))).toContain('look_at_screen')
    expect(h.calls.some(c => c.startsWith('click'))).toBe(false)
  })

  test('all pixel tools reject out-of-frame targets including either drag endpoint', async () => {
    const h = await harness({ screenshot: async () => ({ ...fakeShot, screen: { ...fakeShot.screen, x: -2048 } }) })
    const r = await h.reply()
    await r.tool('look_at_screen')
    for (const name of ['click', 'move_mouse', 'scroll', 'teach_step']) {
      h.setMode(name === 'teach_step' ? 'teach' : 'do')
      const result = await r.tool(name, { x: 1024, y: -1, amount: 1, step: 1, total: 1, instruction: 'Click Save' })
      expect(textOf(result)).toContain('outside')
    }
    h.setMode('do')
    for (const x of ['from_x', 'to_x']) {
      const result = await r.tool('drag', { from_x: 1, from_y: 2, to_x: 5, to_y: 6, [x]: -1 })
      expect(textOf(result)).toContain('outside')
    }
    await r.tool('click', { x: 1023.99, y: 0, screenshot: false })
    expect(h.calls.at(-1)).toBe('click -1,0')
  })

  test('window changes and failed captures invalidate pixel input', async () => {
    let changed = false, fail = false
    const h = await harness({
      restoreFocus: async () => changed ? { title: 'Dialog', process: 'other' } : fakeShot.window,
      screenshot: async () => { if (fail) throw Error('no capture'); return fakeShot }
    })
    const r = await h.reply()
    await r.tool('look_at_screen')
    changed = true
    expect(textOf(await r.tool('click', { x: 1, y: 1 }))).toContain('changed')
    changed = false
    await r.tool('look_at_screen')
    fail = true
    await r.tool('press_keys', { combo: 'tab' })
    expect(textOf(await r.tool('click', { x: 1, y: 1 }))).toContain('look_at_screen')
    expect(h.calls.some(c => c.startsWith('click'))).toBe(false)
  })

  test('a narrow zoom maps its center with independent scales', () => {
    expect(zoomText({ area: { x: 0, y: 0, width: 8, height: 576 }, scale: 11/8, shot: { ...fakeShot, imageWidth: 11, imageHeight: 768 } })).toContain('is 4,288.')
  })

  test('regional changes ignore thin carets and noise', () => {
    const a = { width: 32, height: 32, pixels: Buffer.alloc(4096) }
    const b = { ...a, pixels: Buffer.alloc(4096, 7) }
    for (let i = 0; i < 32; i++) b.pixels.fill(255, i*128, i*128+8)
    expect(visualChange(a,b)).toBe(false)
    b.pixels.fill(255, 0, 256)
    expect(visualChange(a,b)).toBe(true)
  })
})

describe('verified sequences', () => {
  test('a local check waits for delayed state and rejects clipped or absent values', async () => {
    const window = fakeShot.window
    for (const f of [null, entry, { ...entry, value: 'test', valueTruncated: true }]) {
      expect(compareState({ value: 'test' }, window, f, null)).toBe('unknown')
    }
    let n = 0
    const c = makeControl(fakePlatform({ elementState: async id => ({ ...entry, id, x: 1, y: 1, width: 3, height: 3, checked: ++n > 1 }) }).p)
    expect(await Effect.runPromise(verify(c, { element: 1, checked: true }, window))).toBe('verified')
    expect(n).toBe(2)
  })

  for (const drift of ['field', 'window']) test('recheck verified ' + drift + ' after the next permission check', async () => {
    let moved = false
    const h = await harness({
      focused: async () => ({ ...entry, id: moved && drift === 'field' ? 'other' : 'search' }),
      restoreFocus: async () => moved && drift === 'window' ? { title: 'Chat', process: 'chat' } : fakeShot.window
    })
    const m = h.cu.module(ctx(), { mode: h.mode })
    const api = fakeApi(calls([
      { id: 'a', name: 'mcp__computer__press_keys', args: { ...tab, expect: { focus: 'Search' } } },
      { id: 'b', name: 'mcp__computer__type_text', args: { text: 'draft' } }
    ]), text('Check again'))
    const messages = await run('test', opts(api.fetch, {
      mcpServers: { computer: m.server },
      canUseTool: async (n, i, o) => {
        if (n.endsWith('type_text')) moved = true
        return (await m.canUseTool!(n, i, o.signal))!
      }
    }))
    expect(h.calls).not.toContain('type draft')
    expect(textOf(toolResults(messages)[1])).toContain('verified target changed')
    await m.end!()
  })

  test('readiness requires a changed field to stay stable for two readings', async () => {
    let reads = 0
    const c = makeControl(fakePlatform({ focused: async () => ({ ...entry, id: ++reads === 1 ? 'loading' : 'final' }) }).p)
    await Effect.runPromise(ready(c, entry, 1000))
    expect(reads).toBe(3)
  })

  test('macOS focus changes can shorten capture without verifying the action', async () => {
    let reads = 0
    const h = await harness({
      name: 'macos',
      focused: async () => ({ ...entry, id: ++reads === 1 ? 'before' : 'after' })
    }, { productionTiming: true })
    const r = await h.reply()
    const result = await r.tool('press_keys', { combo: 'tab', screenshot: true })
    expect(reads).toBe(4) // baseline, stable pair, screenshot caption
    expect(result).not.toHaveProperty('_meta.tomo/verified')
    expect('content' in result && Array.isArray(result.content) && result.content.some(b => b.type === 'image')).toBe(true)
  })

  test('a switch waits for two readings of the requested native window, even without a field reader', async () => {
    const target = { ...fakeShot.window, id: 'requested' }
    let reads = 0
    const h = await harness({
      name: 'linux', controls: false,
      focusWindow: async () => target,
      actualForeground: async () => ({ ...target, id: ++reads === 2 ? 'same-title' : target.id }),
      screenshot: async () => ({ ...fakeShot, window: target })
    }, { productionTiming: true })
    const r = await h.reply()
    const result = await r.tool('focus_window', { title: target.title })
    expect(reads).toBe(4)
    expect(result).not.toHaveProperty('_meta.tomo/verified')
  })

  test('a modal outside the requested crop forces a fresh full observation', async () => {
    const modal = { title: 'Confirm', process: 'other' }
    const sizes: string[] = []
    let window = fakeShot.window
    const h = await harness({
      foreground: async () => window,
      keys: async () => { window = modal },
      screenshot: async (_, options) => {
        sizes.push(options?.region ? (options.cursor === false ? 'crop' : 'cursor') : 'full')
        return { ...fakeShot, window }
      }
    })
    const r = await h.reply()
    await r.tool('look_at_screen')
    const result = await r.tool('press_keys', { combo: 'enter', inspect: { x: 12, y: 18, width: 20, height: 30 } })
    expect(textOf(result)).toContain('Confirm')
    expect(sizes).toEqual(['full', 'crop', 'full'])
    expect(h.overlay.protect).toEqual([true, false, true, false, true, false])
  })

  for (const matches of [false, true]) test('only a verified result permits queued input, match=' + matches, async () => {
    let shots = 0
    const h = await harness({ focused: async () => matches ? entry : { ...entry, name: 'Wrong' }, screenshot: async () => { shots++; return fakeShot } })
    const m = h.cu.module(ctx(), { mode: h.mode })
    const plan = calls([
      { id: 'a', name: 'mcp__computer__press_keys', args: { ...tab, expect: { focus: 'Search' } } },
      { id: 'b', name: 'mcp__computer__type_text', args: { text: 'cats' } }
    ], true)
    const api = fakeApi(plan, text('done'))
    const result = await run('test', opts(api.fetch, { mcpServers: { computer: m.server }, canUseTool: async (n,i,o) => (await m.canUseTool!(n,i,o.signal))! }))
    expect(h.calls.includes('type cats')).toBe(matches)
    expect(shots).toBe(1)
    expect(toolResults(result)).toHaveLength(2)
    expect(api.requests).toHaveLength(2)
    await m.end!()
  })

  for (const permission of ['ask','block'] as const) test('no implicit screen access with permission ' + permission, async () => {
    let inspections = 0
    const h = await harness({ focused: async () => { inspections++; return entry }, screenshot: async () => { inspections++; return fakeShot } })
    const m = h.cu.module(ctx(), { mode: h.mode, decide: (n,i) => decide({ ...DEFAULT_ACCESS, rules: { 'computer.look': permission } }, n, i) })
    const api = fakeApi(calls([{ id: 'a', name: 'mcp__computer__press_keys', args: { combo: 'tab' } }]), text('done'))
    await run('test', opts(api.fetch, { mcpServers: { computer: m.server }, canUseTool: async (n,i,o) => (await m.canUseTool!(n,i,o.signal))! }))
    expect(inspections).toBe(0)
    expect(h.calls).toContain('keys tab')
    await m.end!()
  })

  test('Stop during capture protection suppresses the pending native capture', async () => {
    let taken = false
    const h = await harness({ screenshot: async () => { taken = true; return fakeShot } }, { protectMs: 100 })
    const r = await h.reply()
    const reading = r.tool('look_at_screen')
    await until(() => h.overlay.protect.at(-1) === true)
    await h.run(h.cu.stop)
    expect(textOf(await reading)).toContain('stopped')
    await until(() => h.overlay.protect.at(-1) === false)
    expect(taken).toBe(false)
  })

  test('Stop interrupts an in-progress check without taking a fallback screenshot', async () => {
    let started = false, shots = 0
    const h = await harness({ focused: async () => { started = true; await sleep(50); return null }, screenshot: async () => { shots++; return fakeShot } })
    const r = await h.reply()
    const checking = r.tool('press_keys', { ...tab, expect: { focus: 'Search' } })
    await until(() => started)
    await h.run(h.cu.stop)
    expect(textOf(await checking)).toContain('stopped')
    expect(shots).toBe(0)
  })
})

describe('repeating an action with an explicit goal', () => {
  const toggle = { id: 7, type: 'CheckBox', name: 'Grid', x: 90, y: 150, width: 20, height: 20 }
  for (const state of ['checked', 'selected', 'expanded'] as const) {
    for (const goal of [true, false]) test(`repeated ${state}=${goal} clicks send one action`, async () => {
      let value = !goal, invoked = 0
      const h = await harness({
        elementState: async () => ({ ...toggle, [state]: value }),
        invoke: async () => { invoked++; value = !value; return 'toggled' }
      })
      const r = await h.reply()
      const args = { element: toggle.id, expect: { element: toggle.id, [state]: goal }, screenshot: false }
      expect(textOf(await r.tool('click', args))).toContain('Local check: verified')
      for (let i = 0; i < 4; i++) {
        const result = await r.tool('click', args)
        expect(textOf(result)).toContain('No click sent')
        expect(result).toMatchObject({ _meta: { 'tomo/verified': true } })
      }
      expect(invoked).toBe(1)
      expect(value).toBe(goal)
    })
  }

  test('a missing, mixed, unrelated or disabled state never permits a blind toggle', async () => {
    let invoked = 0
    for (const current of [null, toggle, { ...toggle, checked: 'mixed' as const }, { ...toggle, id: 20, checked: false }, { ...toggle, disabled: true, checked: true }]) {
      const h = await harness({
        elementState: async () => current,
        invoke: async () => { invoked++; return 'toggled' }
      })
      const r = await h.reply()
      const result = await r.tool('click', { element: toggle.id, expect: { element: toggle.id, checked: true } })
      expect(result).toMatchObject({ isError: true })
      expect(textOf(result)).toContain('No click was sent')
    }
    expect(invoked).toBe(0)
  })

  test('button clicks with no matching goal and intentional repeated text still run', async () => {
    let invoked = 0
    const h = await harness({
      elementState: async id => id === 10 ? { ...toggle, id, type: 'Button', name: 'Refresh' } : { ...toggle, checked: true },
      invoke: async () => { invoked++; return 'invoked' },
      focused: async () => ({ ...entry, value: 'a' })
    })
    const r = await h.reply()
    for (let n = 0; n < 2; n++) {
      await r.tool('click', { element: 10, expect: { element: toggle.id, checked: true }, screenshot: false })
      await r.tool('type_text', { text: 'a', screenshot: false })
    }
    expect(invoked).toBe(2)
    expect(h.calls.filter(c => c === 'type a')).toHaveLength(2)
  })

  test('a full field goal cannot append the same text twice, or type into a different field', async () => {
    let value = '', name = entry.name
    const h = await harness({
      focused: async () => ({ ...entry, name, value }),
      type: async text => { value += text }
    })
    const r = await h.reply()
    const args = { text: 'cats', expect: { focus: entry.name, value: 'cats' }, screenshot: false }
    expect(textOf(await r.tool('type_text', args))).toContain('Local check: verified')
    expect(textOf(await r.tool('type_text', args))).toContain('No typing needed')
    expect(value).toBe('cats')
    await r.tool('look_at_screen')
    name = 'Address bar'
    expect(textOf(await r.tool('type_text', args))).toContain('does not have focus')
    expect(value).toBe('cats')
  })

  test('an explicit field goal never appends to a partial or unreadable draft', async () => {
    for (const current of [{ value: 'ca' }, {}, { value: 'cats', valueTruncated: true }]) {
      const h = await harness({ focused: async () => ({ ...entry, ...current }) })
      const r = await h.reply()
      const result = await r.tool('type_text', { text: 'cats', expect: { focus: entry.name, value: 'cats' }, submit: true })
      expect(result).toMatchObject({ isError: true })
      expect(h.calls.filter(c => c !== 'remember')).toEqual([])
    }
  })

  for (const byId of [false, true]) test('a repeated full-value submission leaves Enter to a separate decision, by id=' + byId, async () => {
    let value = byId ? 'ca' : ''
    const h = await harness({
      focused: async () => ({ ...entry, value }),
      elementState: async id => ({ ...toggle, ...entry, id, value }),
      type: async text => { value += text },
      setValue: async (_, text) => { value = text; return 'set' }
    })
    const r = await h.reply()
    const args = {
      text: 'cats', submit: true, screenshot: false,
      ...(byId ? { element: 7, expect: { element: 7, value: 'cats' } } : { expect: { focus: entry.name, value: 'cats' } })
    }
    expect(textOf(await r.tool('type_text', args))).toContain('Local check: verified')
    expect(textOf(await r.tool('type_text', args))).toContain('Enter was not pressed')
    expect(h.calls.filter(c => c === 'keys enter')).toHaveLength(1)
    expect(value).toBe('cats')
  })

  test('a dropped final character blocks Enter even if focus has not changed', async () => {
    let value = ''
    const h = await harness({
      focused: async () => ({ ...entry, value }),
      type: async () => { value = 'cat' }
    })
    const r = await h.reply()
    const result = await r.tool('type_text', { text: 'cats', submit: true, expect: { focus: entry.name, value: 'cats' } })
    expect(textOf(result)).toContain('Enter was not pressed')
    expect(h.calls).not.toContain('keys enter')
  })

  for (const target of ['same field value', 'element value', 'checkbox state', 'same window title']) {
    test('rechecks a changed ' + target + ' before Enter, without exposing its value', async () => {
      let moved = false
      const win = () => ({ ...fakeShot.window, id: 'same-window', title: moved && target === 'same window title' ? 'Other tab' : 'Editor' })
      const field = () => ({ ...entry, id: 'same-field', value: moved ? 'new private contents' : 'cats' })
      const h = await harness({
        restoreFocus: async () => win(), foreground: async () => win(),
        focused: async () => field(),
        elementState: async () => ({ ...toggle, value: field().value, checked: !moved })
      })
      const r = await h.reply()
      const goal = target === 'same field value' ? { focus: 'Search', value: 'cats' } :
        target === 'element value' ? { element: toggle.id, value: 'cats' } :
        target === 'checkbox state' ? { element: toggle.id, checked: true } : { window: 'Editor' }
      expect(textOf(await r.tool('press_keys', { ...tab, expect: goal }))).toContain('Local check: verified')
      moved = true
      const next = textOf(await r.tool('press_keys', { combo: 'enter' }))
      expect(next).toContain('verified target changed')
      expect(next).not.toContain('new private contents')
      expect(h.calls).not.toContain('keys enter')
    })
  }

  for (const key of ['\t', '\n']) test('Windows rechecks focus after ' + JSON.stringify(key) + ' before entering the rest', async () => {
    let typed = ''
    const h = await harness({
      type: async text => { typed += text },
      focused: async () => ({ ...entry, id: typed.includes(key) ? 'another field' : 'original field' })
    })
    const r = await h.reply()
    const result = await r.tool('type_text', { text: 'abc' + key + 'def', submit: true })
    expect(textOf(result)).toContain('Focus changed')
    expect(typed).toBe('abc' + key)
    expect(h.calls).not.toContain('keys enter')
  })
})
