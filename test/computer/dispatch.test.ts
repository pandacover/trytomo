import { afterEach, describe, expect, test } from 'bun:test'
import { Effect } from 'effect'
import { makeControl } from '../../src/main/computer/control'
import { makeDispatch } from '../../src/main/computer/dispatch'
import type { DesktopTarget, UiElement } from '../../src/main/computer/platform/types'
import { disposeAll, fakePlatform, fakeShot, harness, textOf, until } from './fakes'

afterEach(disposeAll)

test('key sequences cannot hide an activation inside ordinary navigation chords', async () => {
  const sent: string[] = []
  const { p } = fakePlatform({ name: 'linux', focused: async () => null, keys: async combo => { sent.push(combo) } })
  const control = makeControl(p)
  for (const combo of ['ctrl+z ctrl+k', 'ctrl+k ctrl+y', 'tab Ctrl + Shift + Z tab', 'opt+s', 'tab option+s',
    'Shift+D tab', 'tab alt+s tab', 'ctrl+k enter', 'space tab', 'ctrl+k del']) {
    expect((await Effect.runPromise(Effect.result(control.keys(combo))))._tag).toBe('Failure')
  }
  for (const combo of ['ctrl+k ctrl+s', 'shift+tab tab', 'page down']) await Effect.runPromise(control.keys(combo))
  expect(sent).toEqual(['ctrl+k ctrl+s', 'shift+tab tab', 'page down'])
})

const compose = (payment = false) => {
  const window = { process: 'example', title: 'Compose', id: 'window-1' }
  const control = (id: number, name: string, value?: string): UiElement => ({
    id, nativeId: String(id), name, type: value == null ? 'Button' : 'Edit', x: 10, y: id * 30, width: 90, height: 20,
    ...(value != null ? { value } : {})
  })
  const account = control(1, 'Account', 'work@example.test')
  const to = control(2, 'To', 'alex@example.test')
  const body = payment ? control(3, 'Amount', '$123.45') : control(3, 'Message', 'Private draft')
  const send = control(4, payment ? 'Pay' : 'Send')
  const fields = [account, to, body, send]
  const state = { focus: body, hit: send, truncated: false, timeout: false, scans: 0 }
  const sent: string[] = []
  const deliver = async (gesture: string) => {
    sent.push(gesture)
    if (state.timeout) throw Error('timed out sending ' + body.value)
  }
  const platform = {
    restoreFocus: async () => ({ ...window }),
    foreground: async () => ({ ...window }),
    screenshot: async () => ({ ...fakeShot, window: { ...window } }),
    focused: async () => ({ ...state.focus, id: String(state.focus.id) }),
    elementState: async (id: number) => fields.find(f => f.id === id) ?? null,
    elementRect: async (id: number) => fields.find(f => f.id === id)!,
    pointAt: async () => ({ window: { ...window }, control: { ...state.hit, hitId: 'live', enabled: true } }),
    uiTree: async () => {
      const offset = 10 * ++state.scans
      return { window: { ...window }, elements: fields.map(f => ({ ...f, id: offset + f.id })), truncated: state.truncated }
    },
    invoke: async (id: number) => { await deliver('invoke ' + id); return 'invoked' },
    click: async (x: number, _y: number, _button: string, _count: number, _mods?: readonly string[], hitId?: string, form?: readonly UiElement[]) => {
      if (hitId !== 'live' || !form?.length) throw Error('Missing verified form')
      return deliver(x === 55 ? 'guarded click 4' : 'click')
    },
    keys: deliver,
    type: async (t: string) => { body.value = (body.value ?? '') + t }
  }
  return { window, fields, account, to, body, send, state, sent, platform }
}
const click = { element: 4, screenshot: false }
const enter = { combo: 'enter', screenshot: false }
const start = async (payment = false) => {
  const form = compose(payment)
  const h = await harness(form.platform)
  const r = await h.reply()
  const pending = async () => {
    await until(() => h.cu.waiting()?.kind === 'approval')
    const card = h.cu.waiting()
    if (card?.kind !== 'approval') throw Error('missing card')
    return card
  }
  const answer = async (yes = true) => h.run(h.cu.approve((await pending()).id, yes))
  return { ...form, h, r, pending, answer }
}

describe('desktop submission approval', () => {
  for (const drift of ['recipient', 'amount', 'account', 'body', 'window', 'button', 'focus', 'incomplete']) {
    test('rejects changed ' + drift + ' without exposing the draft', async () => {
      const f = await start(drift === 'amount')
      const result = drift === 'focus' ? f.r.tool('press_keys', enter) : f.r.tool('click', click)
      const card = await f.pending()
      expect(card.title).toContain(f.send.name)
      for (const value of [f.to.value, f.body.value, f.account.value, 'Compose']) expect(card.detail).toContain(value!)
      switch (drift) {
        case 'recipient': f.to.value = 'other@example.test'; break
        case 'account': f.account.value = 'personal@example.test'; break
        case 'amount': f.body.value = '$1,000'; break
        case 'body': f.body.value += '!'; break
        case 'window': f.window.title = 'Other tab'; break
        case 'button': f.send.name = 'Refresh'; break
        case 'focus': f.state.focus = f.to; break
        case 'incomplete': f.state.truncated = true; break
      }
      await f.answer()
      const res = await result
      expect(res).toMatchObject({ isError: true })
      expect(f.sent).toEqual([])
      expect(JSON.stringify([f.r.steps, res])).not.toMatch(/@example|Private draft|123\.45/)
    })
  }

  for (const gesture of ['click', 'pixel', 'enter', 'ctrl+return', 'space', 'type']) {
    test('approves the exact ' + gesture + ' once and rejects equivalent retries', async () => {
      const f = await start()
      if (gesture === 'space') f.state.focus = f.send
      if (gesture === 'pixel') await f.r.tool('look_at_screen')
      if (gesture === 'type') f.body.value = ''
      const result = gesture === 'click' ? f.r.rawTool('click', click)
        : gesture === 'pixel' ? f.r.tool('click', { x: 10, y: 65, screenshot: false })
        : gesture === 'type' ? f.r.tool('type_text', { text: 'Private draft', submit: true, screenshot: false })
        : f.r.tool('press_keys', { ...enter, combo: gesture })
      const card = await f.pending()
      expect(card.detail).toContain(gesture === 'pixel' ? '(20, 130)' : gesture === 'click' ? 'element 4' : 'Press ' + (gesture === 'type' ? 'enter' : gesture))
      expect(card.detail).toContain('Private draft')
      expect(f.sent).toEqual([])
      await f.answer()
      expect(await result).not.toHaveProperty('isError')
      expect(f.sent).toEqual([gesture === 'click' ? 'guarded click 4' : gesture === 'pixel' ? 'click' : gesture === 'type' ? 'enter' : gesture])
      expect(JSON.stringify(f.r.steps)).not.toContain('Private draft')
      expect(textOf(await f.r.tool('click', click))).toContain('Do not retry')
      expect(textOf(await f.r.tool('press_keys', enter))).toContain('Do not retry')
      expect(f.sent).toHaveLength(1)
    })
  }

  test('an element with no native identity cannot fall back to an unguarded invocation', async () => {
    const f = await start()
    delete f.send.nativeId
    expect(textOf(await f.r.tool('click', click))).toContain('missing_identity')
    expect(f.sent).toEqual([])
    expect(f.h.cu.waiting()).toBeNull()
  })

  test('a separate model-authored approval cannot authorize a payment', async () => {
    const f = await start(true)
    const ask = f.r.tool('ask_approval', { action: 'Pay', detail: 'A different amount' })
    const previous = await f.pending()
    await f.answer()
    await ask
    const payment = f.r.tool('click', click)
    const card = await f.pending()
    expect(card.id).not.toBe(previous.id)
    expect(card.detail).toContain('$123.45')
    expect(card.detail).not.toContain('A different amount')
    expect(f.sent).toEqual([])
    await f.answer()
    await payment
    expect(f.sent).toEqual(['guarded click 4'])
  })

  test('unreadable and unlabelled controls never trigger an input', async () => {
    for (const target of [null, { name: 'Unknown', type: 'Custom' }, { name: '', type: 'Button' }]) {
      const h = await harness({ focused: async () => target, elementState: async () => null, pointAt: async () => null })
      const r = await h.reply()
      await r.tool('look_at_screen')
      expect(await r.tool('press_keys', enter)).toMatchObject({ isError: true })
      expect(await r.tool('click', click)).toMatchObject({ isError: true })
      expect(await r.tool('click', { x: 1, y: 2 })).toMatchObject({ isError: true })
      expect(h.calls.filter(c => c !== 'remember')).toEqual([])
    }
  })

  test('a failed native dispatch is uncertain even when the form subsequently changes', async () => {
    const f = await start()
    f.state.timeout = true
    const first = f.r.tool('click', click)
    await f.answer()
    const res = textOf(await first)
    expect(res).not.toContain('Private draft')
    expect(res).toContain('Do not retry')
    f.state.timeout = false
    f.to.value = 'elsewhere'
    expect(textOf(await f.r.tool('press_keys', enter))).toContain('Do not retry')
    expect(f.sent).toEqual(['guarded click 4'])
  })

  for (const cancel of ['deny', 'stop', 'abort', 'steer', 'teach']) test(cancel + ' invalidates the pending decision', async () => {
    const f = await start()
    const result = f.r.tool('click', click)
    const card = await f.pending()
    if (cancel === 'deny') await f.answer(false)
    if (cancel === 'stop') await f.h.run(f.h.cu.stop)
    if (cancel === 'abort') f.r.abort.abort()
    if (cancel === 'steer') await f.h.run(f.h.cu.userTurn)
    if (cancel === 'teach') { f.h.setMode('teach'); f.h.cu.modeChanged(f.r.ctx.messageId, 'teach') }
    await f.h.run(f.h.cu.approve(card.id, true))
    expect(await result).toMatchObject({ isError: true })
    expect(f.sent).toEqual([])
    expect(f.h.cu.waiting()).toBeNull()
  })

  test('expired approval cannot be spent, including by a new dispatcher', async () => {
    const f = compose()
    const { p } = fakePlatform(f.platform)
    let now = 0
    const run = (ok: boolean) => {
      const dispatch = makeDispatch(p, () => Effect.sync(() => { now += 61_000; return ok }), () => now)
      return Effect.runPromise(Effect.result(dispatch(f.window, { kind: 'invoke', id: 4 }, () => true, () => p.invoke(4))))
    }
    expect((await run(true))._tag).toBe('Failure')
    expect((await run(false))._tag).toBe('Failure')
    expect(f.sent).toEqual([])
  })

  test('a cancelled MCP call cannot leave a usable card behind', async () => {
    const f = await start()
    const abort = new AbortController()
    const result = f.r.client.callTool({ name: 'click', arguments: click }, undefined, { signal: abort.signal }).catch(() => null)
    const card = await f.pending()
    abort.abort()
    await result
    await until(() => f.h.cu.waiting() === null)
    await f.h.run(f.h.cu.approve(card.id, true))
    expect(f.sent).toEqual([])
  })

  test('a concurrent equivalent request cannot dismiss the original card', async () => {
    const f = await start()
    const result = f.r.tool('click', click)
    const card = await f.pending()
    expect(textOf(await f.r.tool('press_keys', enter))).toContain('Do not retry')
    expect(f.h.cu.waiting()).toEqual(card)
    await f.answer()
    await result
    expect(f.sent).toEqual(['guarded click 4'])
  })

  test('pauses on incomplete controls and compound submissions', async () => {
    const f = await start()
    f.state.truncated = true
    expect(await f.r.tool('click', click)).toMatchObject({ isError: true })
    f.state.truncated = false
    f.body.valueTruncated = true
    expect(await f.r.tool('press_keys', enter)).toMatchObject({ isError: true })
    f.body.valueTruncated = false
    for (const combo of ['tab enter', 'enter+enter', 'enter ctrl+s'])
      expect(await f.r.tool('press_keys', { combo })).toMatchObject({ isError: true })
    expect(await f.r.tool('click', { ...click, double: true })).toMatchObject({ isError: true })
    expect(await f.r.tool('type_text', { text: 'x\n' })).toMatchObject({ isError: true })
    expect(await f.r.tool('type_text', { element: 4, text: 'x' })).toMatchObject({ isError: true })
    f.fields.push({ ...f.to, id: 9 })
    expect(await f.r.tool('click', click)).toMatchObject({ isError: true })
    f.fields.splice(0, 1)
    f.fields.pop()
    expect(await f.r.tool('click', click)).toMatchObject({ isError: true })
    expect(f.sent).toEqual([])
    expect(f.h.cu.waiting()).toBeNull()
  })

  test('search, navigation and draft editing remain usable in the same window', async () => {
    const f = await start()
    f.fields.push({ ...f.send, id: 5, name: 'Refresh' })
    await f.r.tool('click', { ...click, element: 5 })
    await f.r.tool('click', { ...click, element: 3 })
    await f.r.tool('press_keys', { ...enter, combo: 'tab' })
    await f.r.tool('type_text', { text: '!', screenshot: false })
    f.state.focus = { ...f.body, name: 'Search' }
    await f.r.tool('press_keys', enter)
    expect(f.body.value).toBe('Private draft!')
    expect(f.sent).toEqual(['invoke 5', 'invoke 3', 'tab', 'enter'])
    expect(f.h.cu.waiting()).toBeNull()
  })
})

test('unknown and localized buttons cannot activate via id, key or pixels', async () => {
  const f = await start()
  f.state.focus = f.send
  await f.r.tool('look_at_screen')
  for (const label of ['Enviar', '送信', 'Custom action', 'Find and Enviar']) {
    f.send.name = label
    expect(await f.r.tool('click', click)).toMatchObject({ isError: true })
    expect(await f.r.tool('press_keys', enter)).toMatchObject({ isError: true })
    expect(await f.r.tool('click', { x: 10, y: 65 })).toMatchObject({ isError: true })
  }
  expect(f.sent).toEqual([])
  expect(f.h.cu.waiting()).toBeNull()
})

describe('desktop drawing clicks', () => {
  const window = { process: 'chrome', title: 'Whiteboard', id: 'editor' }
  const rectangle = { type: 'RadioButton', name: 'Rectangle — R or 2', x: 729, y: 95, width: 36, height: 36, hitId: 'label' }
  const canvas = { type: 'Canvas', name: 'Drawing canvas', x: 208, y: 75, width: 1318, height: 732, hitId: 'surface', nativeId: 'canvas', enabled: true, actions: [], modal: false }
  const swatch = {
    type: 'Button', name: '#1971c2', x: 314, y: 188, width: 22, height: 22, hitId: 'blue',
    enabled: true, actions: ['invoke'], panel: 'Whiteboard', ancestors: [{ type: 'ToolBar', name: 'Stroke' }]
  }
  const setup = async () => {
    let current = { x: 0, y: 0 }
    const state = { front: window, hit: { ...rectangle } as DesktopTarget }
    const sent: unknown[] = []
    const h = await harness({
      restoreFocus: async () => window,
      foreground: async () => state.front,
      screenshot: async () => ({ ...fakeShot, window }),
      cursor: async () => current,
      pointAt: async (_x, _y, _budget, purpose) => purpose === 'click' ? { window, control: state.hit } : null,
      click: async (x, y, _button, _count, _mods, hitId) => {
        current = { x, y }
        sent.push([x, y, hitId])
      }
    })
    const r = await h.reply()
    await r.tool('look_at_screen')
    const click = (x: number, y: number, extra = {}) => r.tool('click', { x, y, screenshot: false, ...extra })
    return { h, r, state, sent, click }
  }

  test('binds the outer tool label and canvas to distinct native hits, then picks a color', async () => {
    const { h, state, sent, click } = await setup()
    // The icon centre is outside the 13px radio input at x=734.
    expect(await click(375, 56)).not.toHaveProperty('isError')
    state.hit = canvas
    expect(await click(400, 200)).not.toHaveProperty('isError')
    state.hit = swatch
    expect(await click(162, 99)).not.toHaveProperty('isError')
    expect(sent).toEqual([[750, 112, 'label'], [800, 400, 'surface'], [324, 198, 'blue']])
    expect(h.cu.waiting()).toBeNull()
  })

  test('a passive native surface need not have a particular role or label', async () => {
    const { state, sent, click } = await setup()
    for (const hit of [{ ...canvas, type: 'Image' }, { ...canvas, name: 'Screenshot' }, { ...canvas, type: 'Custom', name: '' }]) {
      state.hit = hit
      expect(await click(400, 200)).not.toHaveProperty('isError')
    }
    expect(sent).toEqual(Array(3).fill([800, 400, 'surface']))
  })

  test('rejects ambiguous surfaces, changed focus, dangerous labels and compound clicks', async () => {
    const { state, sent, click } = await setup()
    for (const hit of [
      { ...canvas, hitId: undefined }, { ...canvas, type: 'Image', actions: ['open'] }, { ...canvas, name: 'Send' },
      { ...canvas, actions: ['invoke'] }, { ...canvas, enabled: false }, { ...canvas, nativeId: undefined },
      { ...canvas, modal: true }, { ...canvas, name: 'Screenshot', actions: ['invoke'] },
      { ...rectangle, name: 'Delete' }, { ...rectangle, type: 'Button' }, { ...rectangle, x: 751 },
      { ...swatch, x: 740, y: 100, name: '#1971c2 Enviar' }
    ]) {
      state.hit = hit
      expect(await click(375, 56)).toMatchObject({ isError: true })
    }
    state.hit = canvas
    for (const extra of [{ double: true }, { button: 'right' }, { modifiers: ['ctrl'] }])
      expect(await click(400, 200, extra)).toMatchObject({ isError: true })
    state.front = { ...window, title: 'New tab' }
    expect(await click(400, 200)).toMatchObject({ isError: true })
    expect(sent).toEqual([])
  })
})

describe('approval evidence is specific to the action', () => {
  for (const [verb, names, allowed] of [
    ['Transfer', ['Account', 'Target file', 'Amount'], false],
    ['Send', ['Account', 'File path', 'Message'], false],
    ['Send', ['Account', 'To', 'Amount'], false],
    ['Send', ['Account', 'To', 'Replacement content'], false],
    ['Overwrite', ['Target file', 'Comment'], false],
    ['Overwrite', ['To', 'New content'], false],
    ['Transfer', ['Account', 'Payee', 'Amount'], true],
    ['Send', ['Account', 'Recipient', 'Message'], true],
    ['Overwrite', ['Target path', 'Replacement content'], true]
  ] as const) test(verb + ' with ' + names.join(', '), async () => {
    const f = compose()
    f.send.name = verb
    f.fields.splice(0, 3, ...names.map((name, i) => ({ ...f.account, id: i + 1, name, value: 'value-' + i })))
    const {p} = fakePlatform(f.platform)
    const cards: string[] = []
    const dispatch = makeDispatch(p, (_, detail) => Effect.sync(() => { cards.push(detail); return true }))
    const result = await Effect.runPromise(Effect.result(dispatch(f.window, { kind: 'invoke', id: 4 }, () => true,
      ({hitId, expectedForm}) => p.click(55, 130, 'left', 1, undefined, hitId, expectedForm))))
    expect(cards).toHaveLength(allowed ? 1 : 0)
    expect(f.sent).toEqual(allowed ? ['guarded click 4'] : [])
    expect(result._tag).toBe(allowed ? 'Success' : 'Failure')
    if (allowed) names.forEach((name, i) => expect(cards[0]).toContain(name + '  "value-' + i + '"'))
  })
})
