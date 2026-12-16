import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { guardedBrowser } from '../src/main/agent/browserApproval'
import type { BrowserApi, BrowserGuards } from '../src/main/services/Browser'
import type { Verdict } from '../src/shared/rules'
import { connectTools } from './toolKit'

const fixture = async () => {
  const state = {
    act: 'allow' as Verdict, read: 'allow' as Verdict, interrupted: null as string | null,
    intervention: new AbortController(), prompts: 0, dispatched: 0,
    confirm: async () => true,
    beforeDispatch: async () => {}
  }
  const attempt = (guards?: BrowserGuards) => Effect.gen(function* () {
    yield* Effect.promise(state.beforeDispatch)
    const reason = guards?.beforeInput?.()
    if (reason) return yield* Effect.fail({ message: reason })
    state.dispatched++
    return { title: 'Private page', url: 'https://private.test/', elements: '', text: 'Private contents', scroll: { y: 0, height: 1, viewport: 1 } }
  })
  const api = {
    status: () => Effect.void,
    release: () => Effect.void,
    click: (_: unknown, guards?: BrowserGuards) => attempt(guards),
    scroll: (_: number, guards?: BrowserGuards) => attempt(guards),
    press: (_: string, __: string | undefined, guards?: BrowserGuards) => attempt(guards),
    type: (_: string, __: string, ___: boolean, guards?: BrowserGuards) => attempt(guards)
  } as unknown as BrowserApi
  const tools = await connectTools(guardedBrowser(api, {
    gate: {
      decide: tool => {
        const read = tool.endsWith('__scroll') || tool.endsWith('__snapshot')
        return { rule: read ? 'browser.read' : 'browser.act', verdict: read ? state.read : state.act, title: 'Check', detail: '' }
      },
      ask: async () => { state.prompts++; return state.confirm() }
    },
    interrupted: () => state.interrupted,
    intervention: () => state.intervention.signal
  }))
  const check = (tool: string, args: Record<string, unknown>) =>
    tools.module.canUseTool!('mcp__browser__' + tool, args, new AbortController().signal)
  const call = async (tool: string, args: Record<string, unknown>) => {
    expect((await check(tool, args))?.behavior).toBe('allow')
    return tools.call(tool, args)
  }
  return { state, check, call, [Symbol.asyncDispose]: tools[Symbol.asyncDispose] }
}

for (const change of ['block', 'ask', 'takeover', 'correction'] as const) {
  test('browser checks live permissions and interruptions at dispatch: ' + change, async () => {
    await using t = await fixture()
    t.state.beforeDispatch = async () => {
      if (change === 'block' || change === 'ask') t.state.act = change
      if (change === 'correction') t.state.interrupted = 'New instructions arrived.'
      if (change === 'takeover') {
        t.state.intervention.abort()
        t.state.intervention = new AbortController()
      }
    }
    expect((await t.call('press', { keys: 'Ctrl+Enter' })).isError).toBe(true)
    expect(t.state.dispatched).toBe(0)
    expect(t.state.prompts).toBe(0)
  })
}

test('scroll checks its explicit read permission independently of click permission', async () => {
  await using t = await fixture()
  t.state.act = 'block'
  t.state.read = 'ask'
  expect((await t.call('scroll', { direction: 'down' })).text).toContain('Private contents')
  expect(t.state.prompts).toBe(1)
  t.state.beforeDispatch = async () => { t.state.read = 'block' }
  expect((await t.call('scroll', { direction: 'down' })).isError).toBe(true)
  expect(t.state.dispatched).toBe(1)
})

test('allowed browser actions require separate permission for page feedback', async () => {
  for (const verdict of ['ask', 'block'] as const) {
    await using t = await fixture()
    t.state.read = verdict
    const result = await t.call('click', { ref: 'e1' })
    expect(result.isError).toBe(false)
    expect(result.text).not.toContain('Private')
    expect(result.text).toContain('separate authorized observation')
    expect(t.state.dispatched).toBe(1)
  }
})

test('allowed browser actions use the same permission for coordinates, shortcuts, and type-and-submit', async () => {
  await using t = await fixture()
  expect((await t.call('click', { x: 30, y: 50 })).isError).toBe(false)
  expect((await t.call('press', { keys: 'Ctrl+Enter' })).isError).toBe(false)
  expect((await t.call('type', { ref: 'e1', text: 'Draft', submit: true })).isError).toBe(false)
  expect(t.state.prompts).toBe(0)
  expect(t.state.dispatched).toBe(3)
})

test('an explicit browser Ask rule still prompts and respects a denial', async () => {
  await using t = await fixture()
  t.state.act = 'ask'
  expect((await t.call('click', { ref: 'e1' })).isError).toBe(false)
  t.state.confirm = async () => false
  expect((await t.check('press', { keys: 'Enter' }))?.behavior).toBe('deny')
  expect(t.state.prompts).toBe(2)
  expect(t.state.dispatched).toBe(1)
})
