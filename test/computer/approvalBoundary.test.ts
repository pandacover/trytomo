import { afterEach, expect, test } from 'bun:test'
import { call, fakeApi, opts, run, text, toolResults } from '../fakeResponses'
import { disposeAll, fakeShot, harness, textOf, until } from './fakes'

afterEach(disposeAll)

const window = { process: 'mail', title: 'Draft', id: 'inbox-1' }
const field = (id: number, name: string, value?: string) => ({
  id, name, x: 20, y: id * 25, width: 90, height: 20,
  type: value == null ? 'Button' : 'Edit', ...(value == null ? {} : { value })
})
const target = (label: string, role = 'Edit') => ({ process: 'mail', window: 'Draft', role, label })

for (const decision of ['approve', 'deny', 'correction', 'teach', 'stop'] as const) {
  test('the explicit desktop approval resolves before Send, ' + decision, async () => {
    const send = field(4, 'Send')
    const sent: number[] = []
    const h = await harness({
      restoreFocus: async () => window, foreground: async () => window,
      screenshot: async () => ({ ...fakeShot, window }),
      elementState: async id => id === send.id ? send : null,
      invoke: async id => { sent.push(id); return 'invoked' }
    })
    const correction = new AbortController()
    const mod = h.cu.module({
      sessionId: 's', messageId: 'm', signal: new AbortController().signal, step: async () => {}, attach: async () => {}
    }, { mode: h.mode, intervention: () => correction.signal })
    const api = fakeApi(call('mcp__computer__ask_approval', { action: 'Send this message', detail: 'To Bob: Hi' }),
      ...(decision === 'approve' ? [call('mcp__computer__click', { element: 4 })] : []),
      text('Done'))
    const pending = run('test', opts(api.fetch, {
      mcpServers: { computer: mod.server }, canUseTool: async (n, i, o) => (await mod.canUseTool!(n, i, o.signal))!
    }))
    await until(() => h.cu.waiting()?.kind === 'approval')
    const card = h.cu.waiting()!
    expect(sent).toEqual([])
    if (decision === 'correction') correction.abort()
    else if (decision === 'teach') {
      h.setMode('teach')
      h.cu.modeChanged('m', 'teach')
    } else if (decision === 'stop') await h.run(h.cu.stop)
    else await h.run(h.cu.approve(card.id, decision === 'approve'))
    const results = toolResults(await pending)
    expect(sent).toEqual(decision === 'approve' ? [4] : [])
    expect(textOf(results[0])).toContain({
      approve: 'Approved', deny: 'Denied', correction: 'changed the instructions', teach: 'switched to show-me mode', stop: 'stopped'
    }[decision])
    expect(h.cu.waiting()).toBeFalsy()
    await mod.end!()
  })
}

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
