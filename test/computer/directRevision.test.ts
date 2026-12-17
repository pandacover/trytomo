import { afterEach, expect, test } from 'bun:test'
import type { ModuleOptions } from '../../src/main/computer'
import { calls, fakeApi, opts, run, text, toolResults } from '../fakeResponses'
import { disposeAll, fakeShot, harness, textOf, until } from './fakes'

afterEach(disposeAll)

type Harness = Awaited<ReturnType<typeof harness>>
const revision = async (h: Harness, revision: number, decide?: ModuleOptions['decide']) => {
  const attempt = new AbortController()
  const reply = await h.reply({ direct: { revision }, intervention: () => attempt.signal, decide })
  return { ...reply, attempt }
}

const askForInput: ModuleOptions['decide'] = name => ({
  title: 'Check the edit', detail: 'City', rule: 'computer.act',
  verdict: name.endsWith('__type_text') ? 'ask' : 'allow'
})

test('correction closes the gate synchronously and drains native input and cancellation before handing over to legacy', async () => {
  const sent: string[] = []
  const delivery = Promise.withResolvers<void>()
  const cancellation = Promise.withResolvers<void>()
  let cancelled = 0
  const h = await harness({
    typeChunkSize: 2,
    type: async part => { sent.push(part); await delivery.promise },
    cancel: () => { cancelled++; return cancellation.promise }
  })
  const old = await revision(h, 1)
  await old.tool('look_at_screen')
  const edit = old.tool('type_text', { text: 'Paris' })
  await until(() => sent.length > 0)
  old.attempt.abort()
  expect(cancelled).toBe(1)
  expect(h.overlay.last().acting).toBe(false)
  expect(old.ctx.signal.aborted).toBe(false)
  const cleanup = old.mod.end!()
  expect(old.mod.end!()).toBe(cleanup)
  const legacy = await h.reply()
  expect(await legacy.tool('look_at_screen')).toMatchObject({ denied: expect.stringContaining('in use') })
  cancellation.resolve()
  await edit
  expect(await legacy.tool('look_at_screen')).toMatchObject({ denied: expect.stringContaining('in use') })
  delivery.resolve()
  await cleanup
  expect(textOf(await legacy.tool('press_keys', { combo: 'tab' }))).toContain('Pressed')
  expect((await old.rawTool('type_text', { text: 'stale' })).isError).toBe(true)
  expect(sent).toEqual(['Pa'])
  expect(h.calls).toContain('keys tab')
  await legacy.mod.end!()
})

test('a direct claim cannot overtake a legacy native release', async () => {
  const delivery = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const h = await harness({ keys: async () => { entered.resolve(); await delivery.promise } })
  const legacy = await h.reply()
  const edit = legacy.tool('press_keys', { combo: 'tab' })
  await entered.promise
  legacy.abort.abort()
  const next = await revision(h, 1)
  expect(await next.tool('look_at_screen')).toMatchObject({ denied: expect.stringContaining('in use') })
  delivery.resolve()
  await Promise.all([legacy.mod.end!(), edit])
  expect(textOf(await next.tool('look_at_screen'))).toContain('Screenshot')
  await next.mod.end!()
})

test('a correction must rediscover the foreground and verify the replacement against live state', async () => {
  const field = { id: 7, type: 'Edit', name: 'City', value: '', x: 4, y: 5, width: 100, height: 30 }
  const log: string[] = []
  const h = await harness({
    otherWindows: true,
    uiTree: async () => ({ window: fakeShot.window, elements: [{ ...field }] }),
    elementState: async () => ({ ...field }),
    setValue: async (_, value) => { field.value = value; log.push(value); return 'set' }
  })
  const change = (text: string) => ({ element: 7, text, expect: { element: 7, value: text } })
  const old = await revision(h, 1)
  await old.tool('ui_elements')
  expect(textOf(await old.tool('type_text', change('Paris')))).toContain('Local check: verified')
  old.attempt.abort()
  await old.mod.end!()
  const next = await revision(h, 2)
  expect(next.ctx.sessionId).toBe(old.ctx.sessionId)
  expect(next.ctx.messageId).not.toBe(old.ctx.messageId)
  await next.tool('list_windows')
  await next.tool('ui_elements', { window: 'Other' })
  expect((await next.rawTool('type_text', change('Lyon'))).isError).toBe(true)
  expect(textOf(await next.tool('ui_elements'))).toContain('value="Paris"')
  expect(textOf(await next.tool('type_text', change('Lyon')))).toContain('Local check: verified')
  expect(field.value).toBe('Lyon')
  expect(log).toEqual(['Paris', 'Lyon'])
  await next.mod.end!()
})

test('Stop during a target lookup prevents the old result dispatching after the replacement claims', async () => {
  const lookup = Promise.withResolvers<null>()
  const entered = Promise.withResolvers<void>()
  const h = await harness({ pointAt: async () => { entered.resolve(); return lookup.promise } })
  const old = await revision(h, 1)
  await old.tool('look_at_screen')
  const click = old.tool('click', { x: 50, y: 60 })
  await entered.promise
  old.attempt.abort()
  await old.mod.end!()
  const next = await revision(h, 2)
  await next.tool('look_at_screen')
  lookup.resolve(null)
  await click
  await next.tool('press_keys', { combo: 'tab' })
  expect(h.calls.filter(c => c.startsWith('click'))).toEqual([])
  expect(h.calls).toContain('keys tab')
  await next.mod.end!()
})

for (const kind of ['policy', 'explicit'] as const) {
  test(kind + ' approval is dismissed immediately and its late answer cannot authorize the correction', async () => {
    const h = await harness()
    const ask = (reply: Awaited<ReturnType<typeof revision>>) => kind === 'policy'
      ? reply.tool('type_text', { text: 'Paris' })
      : reply.tool('ask_approval', { action: 'Send draft', detail: 'Test recipient' })
    const old = await revision(h, 1, askForInput)
    await old.tool('ui_elements')
    const pending = ask(old)
    await until(() => !!h.cu.waiting())
    const card = h.cu.waiting()!
    expect(card.messageId).toBe(old.ctx.messageId)
    old.attempt.abort()
    expect(h.cu.waiting()).toBeNull()
    await Promise.all([old.mod.end!(), pending])
    const next = await revision(h, 2, askForInput)
    await next.tool('ui_elements')
    const second = ask(next)
    await until(() => !!h.cu.waiting())
    const fresh = h.cu.waiting()!
    await h.run(h.cu.approve(card.id, true))
    expect(h.cu.waiting()?.id).toBe(fresh.id)
    await h.run(h.cu.approve(fresh.id, false))
    await second
    expect(h.calls.some(c => c.startsWith('type '))).toBe(false)
    await next.mod.end!()
  })
}

test('abort while queued behind an unrelated card never publishes a stale approval', async () => {
  const h = await harness()
  const unrelated = h.run(h.cu.ask({ sessionId: 'other', messageId: 'other' }, 'Unrelated', ''))
  await until(() => !!h.cu.waiting())
  const original = h.cu.waiting()!
  const old = await revision(h, 1, askForInput)
  await old.tool('ui_elements')
  const seen: string[] = []
  h.cu.subscribe(card => { if (card) seen.push(card.messageId) })
  const pending = old.mod.canUseTool!('mcp__computer__type_text', { text: 'Paris' }, new AbortController().signal)
  old.attempt.abort()
  await old.mod.end!()
  expect(await pending).toMatchObject({ behavior: 'deny' })
  expect(h.cu.waiting()?.id).toBe(original.id)
  await h.run(h.cu.approve(original.id, true))
  expect(await unrelated).toBe(true)
  expect(seen).toEqual([])
})

test('an already cancelled revision never claims or resets the desktop', async () => {
  const h = await harness()
  const old = await h.reply({ direct: { revision: 1 }, intervention: () => AbortSignal.abort() })
  expect((await old.rawTool('look_at_screen')).isError).toBe(true)
  expect(h.calls).toEqual([])
  await old.mod.end!()
})

test('the runtime returns the new observation to the model before any edit from the same response', async () => {
  const h = await harness()
  const attempt = new AbortController()
  const mod = h.cu.module({
    sessionId: 's1', messageId: 'rev2', signal: new AbortController().signal, step: async () => {}, attach: async () => {}
  }, { mode: h.mode, direct: { revision: 2 }, intervention: () => attempt.signal })
  const api = fakeApi(calls([
    { id: 'look', name: 'mcp__computer__ui_elements' },
    { id: 'edit', name: 'mcp__computer__type_text', args: { text: 'Paris' } }
  ]), text('Inspecting'))
  const result = await run('test', opts(api.fetch, {
    mcpServers: { computer: mod.server }, canUseTool: async (n, i, o) => (await mod.canUseTool!(n, i, o.signal))!
  }))
  expect(textOf(toolResults(result)[1])).toContain('Skipped without running')
  expect(h.calls.some(c => c.startsWith('type '))).toBe(false)
  await mod.end!()
})

test('a Point-bound correction refuses another foreground app and a lookalike window', async () => {
  const point = { process: 'forms', title: 'City form', id: 'original' }
  let front = { ...point, id: 'decoy' }
  const h = await harness({
    restoreFocus: async () => front,
    foreground: async () => front,
    screenshot: async () => ({ ...fakeShot, window: front })
  })
  const r = await h.reply({ direct: { revision: 2, window: point } })
  await r.tool('look_at_screen')
  expect(await r.tool('type_text', { text: 'Lyon' })).toMatchObject({ denied: expect.stringContaining('Point') })
  expect(await r.tool('focus_window', { title: point.title })).toMatchObject({ denied: expect.stringContaining('Point') })
  expect((await r.client.listTools()).tools.some(t => t.name === 'focus_window')).toBe(false)
  front = { ...point, process: 'other' }
  await r.tool('ui_elements')
  expect((await r.rawTool('type_text', { text: 'Lyon' })).isError).toBe(true)
  front = point
  await r.tool('ui_elements')
  expect(textOf(await r.rawTool('click', { x: 10, y: 10 }))).toContain('look_at_screen first')
  expect(h.calls.some(c => c.startsWith('click '))).toBe(false)
  expect(textOf(await r.tool('press_keys', { combo: 'tab' }))).toContain('Pressed')
  expect(h.calls.filter(c => c.startsWith('type '))).toEqual([])
  await r.mod.end!()
})

test('Point without an id matches by process and title, then pins the live id through a focus race', async () => {
  const point = { process: 'forms', title: 'City form' }
  const original = { ...point, id: 'original' }
  const decoy = { ...point, id: 'decoy' }
  let front = original
  const h = await harness({
    restoreFocus: async () => front,
    actualForeground: async () => front,
    screenshot: async () => ({ ...fakeShot, window: front })
  })
  const r = await h.reply({ direct: { revision: 1, window: point } })
  await r.tool('look_at_screen')
  expect(textOf(await r.tool('press_keys', { combo: 'tab' }))).toContain('Pressed')
  front = decoy
  expect((await r.rawTool('type_text', { text: 'wrong' })).isError).toBe(true)
  await r.tool('look_at_screen')
  expect((await r.rawTool('type_text', { text: 'still wrong' })).isError).toBe(true)
  expect(h.calls.filter(c => c.startsWith('type '))).toEqual([])
  await r.mod.end!()
  const correction = await h.reply({ direct: { revision: 2, window: point } })
  await correction.tool('look_at_screen')
  expect((await correction.rawTool('type_text', { text: 'wrong after correction' })).isError).toBe(true)
  front = original
  await correction.tool('look_at_screen')
  expect(textOf(await correction.tool('press_keys', { combo: 'tab' }))).toContain('Pressed')
  await correction.mod.end!()
})

test('a Point-bound pixel action stays inside the selected window', async () => {
  const window = { ...fakeShot.window, id: 'form', bounds: { x: 5, y: 5, width: 150, height: 150 } }
  const h = await harness({
    screenshot: async () => ({ ...fakeShot, window }), restoreFocus: async () => window, actualForeground: async () => window
  })
  const r = await h.reply({ direct: { revision: 1, window } })
  await r.tool('look_at_screen')
  expect((await r.rawTool('click', { x: 100, y: 100 })).isError).toBe(true)
  expect((await r.rawTool('move_mouse', { x: 100, y: 100 })).isError).toBe(true)
  expect(h.calls.some(c => /^(click|move)/.test(c))).toBe(false)
  await r.mod.end!()
})

test('an observation that loses permission in flight returns no pixels or usable target', async () => {
  let allowed = true
  const h = await harness({ screenshot: async () => { allowed = false; return fakeShot } })
  const r = await revision(h, 1, () => ({ verdict: allowed ? 'allow' : 'block', title: '', detail: '' }))
  const read = await r.rawTool('look_at_screen')
  expect(read.isError).toBe(true)
  expect(read.content).toEqual([{ type: 'text', text: expect.stringContaining('permission changed') }])
  allowed = true
  expect((await r.rawTool('type_text', { text: 'wrong' })).isError).toBe(true)
  await r.mod.end!()
})

test('a Point window change between typing chunks stops delivery before the next chunk', async () => {
  const window = { ...fakeShot.window, id: 'form' }
  const sent: string[] = []
  const h = await harness({
    screenshot: async () => ({ ...fakeShot, window }),
    restoreFocus: async () => window,
    actualForeground: async () => sent.length ? { ...window, id: 'decoy' } : window,
    checksTypingTarget: true,
    typeChunkSize: 2,
    type: async part => { sent.push(part) }
  })
  const r = await h.reply({ direct: { revision: 2, window } })
  await r.tool('look_at_screen')
  expect((await r.rawTool('type_text', { text: 'Lyon' })).isError).toBe(true)
  expect(sent).toEqual(['Ly'])
  await r.mod.end!()
})

test('an old element id cannot be reused after a fresh screenshot or a filtered list', async () => {
  const h = await harness()
  const old = await revision(h, 1)
  await old.tool('ui_elements')
  old.attempt.abort()
  await old.mod.end!()
  const r = await revision(h, 2)
  await r.tool('look_at_screen')
  await r.tool('ui_elements', { name: 'Another field' })
  expect((await r.rawTool('type_text', { element: 7, text: 'wrong' })).isError).toBe(true)
  expect(h.calls).not.toContain('set 7 wrong')
  await r.mod.end!()
})

test('changing an action rule during preflight stops the native send', async () => {
  let allowed = true
  const h = await harness({ restoreFocus: async () => { allowed = false; return fakeShot.window } })
  const r = await revision(h, 1, name => ({
    verdict: !allowed && name.endsWith('__type_text') ? 'block' : 'allow', title: '', detail: ''
  }))
  await r.tool('look_at_screen')
  expect((await r.rawTool('type_text', { text: 'Paris' })).isError).toBe(true)
  expect(h.calls).not.toContain('type Paris')
  await r.mod.end!()
})

test('ask-to-look grants do not silently extend to input checks, feedback or another edit', async () => {
  const h = await harness()
  const r = await revision(h, 1, name => ({
    verdict: name.endsWith('__look_at_screen') ? 'ask' : 'allow', title: 'Look?', detail: 'Screen'
  }))
  const read = r.tool('look_at_screen')
  await until(() => !!h.cu.waiting())
  await h.run(h.cu.approve(h.cu.waiting()!.id, true))
  expect(textOf(await read)).toContain('Screenshot')
  const action = { text: 'Lyon' }
  expect((await r.rawTool('type_text', action)).isError).toBe(true)
  const edit = r.tool('type_text', action)
  await until(() => !!h.cu.waiting())
  expect(h.cu.waiting()).toMatchObject({ title: 'Allow this action and screen checks?' })
  await h.run(h.cu.approve(h.cu.waiting()!.id, true))
  expect(textOf(await edit)).toContain('Typed')
  expect((await r.rawTool('type_text', action)).isError).toBe(true)
  expect(h.calls.filter(c => c === 'type Lyon')).toHaveLength(1)
  await r.mod.end!()
})
