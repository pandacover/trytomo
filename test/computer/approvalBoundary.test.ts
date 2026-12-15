import { afterEach, expect, test } from 'bun:test'
import { calls, fakeApi, opts, run, text, toolResults } from '../fakeResponses'
import { disposeAll, fakeShot, harness, textOf, until } from './fakes'

afterEach(disposeAll)

const window = { process: 'mail', title: 'Draft', id: 'inbox-1' }
const field = (id: number, name: string, value?: string) => ({
  id, name, x: 20, y: id * 25, width: 90, height: 20,
  type: value == null ? 'Button' : 'Edit', ...(value == null ? {} : { value })
})
const target = (label: string, role = 'Edit') => ({ process: 'mail', window: 'Draft', role, label })

for (const correction of [false, true]) test('internal Send approval ends a named plan, correction=' + correction, async () => {
  const fields = [field(1, 'Account', 'Alice'), field(2, 'To', 'Bob'), field(3, 'Message', 'Hi'), field(4, 'Send')]
  const sent: number[] = []
  const h = await harness({
    restoreFocus: async () => window,
    foreground: async () => window,
    elementState: async id => fields.find(f => f.id === id) ?? null,
    uiTree: async () => ({ window, elements: fields }),
    invoke: async id => { sent.push(id); fields.push(field(5, 'Search', '')); return 'invoked' },
    setValue: async id => { sent.push(id); return 'set' }
  })
  const input = new AbortController()
  const mod = h.cu.module({
    sessionId: 's', messageId: 'm', signal: new AbortController().signal, step: async () => {}, attach: async () => {}
  }, { mode: h.mode, intervention: () => input.signal })
  const api = fakeApi(calls([
    { id: 'a', name: 'mcp__computer__click', args: { target: target('Send', 'Button'), expect: { target: target('Search') } } },
    { id: 'b', name: 'mcp__computer__type_text', args: { target: target('Search'), text: 'cats', expect: { value: 'cats' } } }
  ], true), text('Done'))
  const pending = run('test', opts(api.fetch, {
    mcpServers: { computer: mod.server }, canUseTool: async (n, i, o) => (await mod.canUseTool!(n, i, o.signal))!
  }))
  await until(() => h.cu.waiting()?.kind === 'approval')
  const card = h.cu.waiting()!
  if (correction) input.abort()
  await h.run(h.cu.approve(card.id, true))
  const results = toolResults(await pending)
  expect(sent).toEqual(correction ? [] : [4])
  expect(results[1]?.skipped).toBe(true)
  expect(textOf(results[0])).toContain(correction ? 'Skipped' : 'Completed')
  await mod.end!()
})

test('missing live targets are skipped, a lost verification after input is uncertain', async () => {
  let exists = false
  const fields = [field(1, 'Search', '')]
  const h = await harness({
    foreground: async () => window, restoreFocus: async () => window,
    uiTree: async () => ({ window, elements: exists ? fields : [] }),
    elementState: async () => fields[0]!,
    setValue: async (_, value) => { fields[0]!.value = value; return 'set' },
    screenshot: async () => ({ ...fakeShot, window: { ...window, id: 'dialog' } })
  })
  const r = await h.reply()
  const args = { target: target('Search'), text: 'cats', expect: { value: 'cats' }, screenshot: true }
  expect(textOf(await r.tool('type_text', args))).toContain('Skipped without running')
  exists = true
  const result = await r.rawTool('type_text', args)
  expect(result.isError).toBe(true)
  expect(textOf(result)).toContain('Uncertain')
  expect(r.steps.map(s => s.ok)).toEqual([false, false])
})
