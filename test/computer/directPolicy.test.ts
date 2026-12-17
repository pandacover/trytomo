// Direct computer access is intentionally narrower than the normal computer module.
import { afterEach, describe, expect, test } from 'bun:test'
import type { ModuleOptions } from '../../src/main/computer'
import { disposeAll, harness, textOf, until } from './fakes'

const modules: Array<{ end?: () => Promise<void> | void }> = []
afterEach(async () => {
  for (const mod of modules.splice(0)) await mod.end!()
  await disposeAll()
})

const directReply = async (over: Parameters<typeof harness>[0] = {}, policy?: ModuleOptions['decide']) => {
  const h = await harness(over)
  const controller = new AbortController()
  const r = await h.reply({ direct: { revision: 1 }, intervention: () => controller.signal, ...(policy ? { decide: policy } : {}) })
  modules.push(r.mod)
  return { h, r, mod: r.mod, client: r.client, tool: r.tool, rawTool: r.rawTool }
}

const signal = () => new AbortController().signal

describe('direct computer policy', () => {
  test('exposes only guarded input, observation, and approval tools', async () => {
    const { mod, client } = await directReply()
    expect(mod.builtins).toEqual([])
    const listed = await client.listTools()
    const names = listed.tools.map((t) => t.name).sort()
    expect(names).toEqual(['ask_approval', 'click', 'drag', 'list_windows', 'look_at_screen', 'move_mouse', 'pointer_path', 'press_keys', 'scroll', 'type_text', 'ui_elements', 'wait'].sort())
    for (const denied of ['focus_window', 'open', 'find_files', 'reveal_file', 'remember', 'teach_step']) {
      expect(names).not.toContain(denied)
      expect(await mod.canUseTool!(`mcp__computer__${denied}`, {}, signal())).toMatchObject({ behavior: 'deny' })
    }
    for (const denied of ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebSearch', 'mcp__browser__click', 'mcp__unknown__run']) {
      expect(await mod.canUseTool!(denied, {}, signal())).toMatchObject({ behavior: 'deny' })
    }
    await client.close()
  })

  test('honors allow, ask, and block rules for exposed tools', async () => {
    const { h, mod, tool, rawTool } = await directReply({}, (name) => name.endsWith('__look_at_screen') || name.endsWith('__click')
      ? { verdict: 'allow', title: 'Click', detail: 'button' }
      : name.endsWith('__type_text')
        ? { verdict: 'ask', title: 'Type', detail: 'text' }
        : { verdict: 'block', title: 'Blocked', detail: 'reason', reason: 'Blocked by rule.' })
    expect(textOf(await tool('look_at_screen'))).toContain('Screenshot')
    expect(await mod.canUseTool!('mcp__computer__click', { x: 10, y: 10 }, signal())).toMatchObject({ behavior: 'allow' })
    const ask = mod.canUseTool!('mcp__computer__type_text', { text: 'hello' }, signal())
    await until(() => h.cu.waiting()?.kind === 'approval')
    expect(h.cu.waiting()).toMatchObject({ title: 'Type', detail: 'text' })
    await h.run(h.cu.approve(h.cu.waiting()!.id, true))
    expect(await ask).toMatchObject({ behavior: 'allow', approved: true })
    const typed = await rawTool('type_text', { text: 'hello' })
    expect(typed.isError).not.toBe(true)
    expect(h.calls).toContain('type hello')
    expect(textOf(await rawTool('type_text', { text: 'hello' }))).toContain('This call requires your approval.')
    expect(h.calls.filter(c => c === 'type hello')).toHaveLength(1)
    expect(await mod.canUseTool!('mcp__computer__scroll', { x: 1, y: 1, amount: 1 }, signal())).toMatchObject({ behavior: 'deny', message: 'Blocked by rule.' })
  })

  test('a deputy cannot auto-approve a direct action', async () => {
    const { h, mod, tool } = await directReply({}, (name) => ({ verdict: name.endsWith('__click') ? 'ask' : 'allow', rule: 'computer.act', title: 'Click', detail: 'button' }))
    let deputyCalls = 0
    h.cu.setDeputy(async () => { deputyCalls++; return { approved: true, note: 'deputy approved' } })
    expect(textOf(await tool('look_at_screen'))).toContain('Screenshot')
    const pending = mod.canUseTool!('mcp__computer__click', { x: 10, y: 10 }, signal())
    await until(() => h.cu.waiting()?.kind === 'approval')
    expect(h.cu.waiting()?.kind).toBe('approval')
    await h.run(h.cu.approve(h.cu.waiting()!.id, false))
    expect(await pending).toMatchObject({ behavior: 'deny' })
    expect(deputyCalls).toBe(0)
  })

  test('requires a successful foreground observation before any action', async () => {
    const { h, mod } = await directReply()
    const action = await mod.canUseTool!('mcp__computer__click', { x: 10, y: 10 }, signal())
    expect(action).toMatchObject({ behavior: 'deny' })
    expect(h.calls.some((c) => c.startsWith('click '))).toBe(false)
  })

  test('blocked screen access prevents action even when action rules allow it', async () => {
    const { h, mod, tool, rawTool } = await directReply({}, (name) => name.endsWith('__look_at_screen')
      ? { verdict: 'block', title: 'Look', detail: 'screen', reason: 'Screen access blocked.' }
      : { verdict: 'allow', title: 'Action', detail: 'click' })
    expect(await mod.canUseTool!('mcp__computer__look_at_screen', {}, signal())).toMatchObject({ behavior: 'deny', message: 'Screen access blocked.' })
    expect(textOf(await rawTool('look_at_screen'))).toContain('Screen access blocked.')
    expect(await mod.canUseTool!('mcp__computer__click', { x: 10, y: 10 }, signal())).toMatchObject({ behavior: 'deny' })
    expect(h.calls.some((c) => c.startsWith('click '))).toBe(false)
  })

  test('a successful ui_elements or screen observation enables an action', async () => {
    for (const observation of ['ui_elements', 'look_at_screen']) {
      const { h, tool, client } = await directReply()
      const read = await tool(observation, {})
      expect(textOf(read)).toContain(observation === 'ui_elements' ? '7 Edit "Search"' : 'Screenshot')
      const action = observation === 'ui_elements'
        ? await tool('press_keys', { combo: 'tab' })
        : await tool('click', { x: 10, y: 10 })
      expect(textOf(action)).toContain(observation === 'ui_elements' ? 'Pressed.' : 'Clicked')
      expect(h.calls.some((c) => c.startsWith(observation === 'ui_elements' ? 'keys tab' : 'click '))).toBe(true)
      await client.close()
    }
  })
})
