import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { browserAuthorization, guardedBrowser } from '../src/main/agent/browserApproval'
import type { Verdict } from '../src/shared/rules'
import { connectTools } from './toolKit'
import type { BrowserApi, BrowserGuards, BrowserProposal } from '../src/main/services/Browser'

const draft = { account: 'Work', recipient: 'alex@test.invalid', content: 'Project update' }
const send: BrowserProposal = {
  send: draft,
  action: 'click', label: 'Send', role: 'button', url: 'https://mail.test/draft?token=sensitive', submits: true,
  context: 'Account: Work · To: alex@test.invalid · Subject: Draft · Amount: 12'
}
const enter: BrowserProposal = { ...send, submits: false, action: 'press', role: 'textbox', label: 'Body', keys: 'Ctrl+Enter' }
const signal = new AbortController().signal

test('a browser approval shows the real destination and covers only one dispatch, across equivalent gestures', async () => {
  const cards: string[] = []
  const approve = browserAuthorization(async (_, detail) => {
    cards.push(detail)
    return true
  })
  expect(await approve(send, signal)).toBe(true)
  expect(await approve(enter, signal)).toBe(false)
  expect(await approve(send, signal)).toBe(false)
  expect(cards).toHaveLength(1)
  expect(cards[0]).toContain('https://mail.test/draft')
  expect(cards[0]).not.toContain('sensitive')
  expect(cards[0]).toContain('Click “Send”')
  expect(cards[0]).toContain(send.context)
  expect(cards[0]).toContain(draft.content)
  for (const changes of [{ account: 'Home' }, { recipient: 'pat@test.invalid' }, { content: 'Revised draft' }])
    expect(await approve({ ...send, send: { ...draft, ...changes } }, signal)).toBe(true)
  expect(cards).toHaveLength(4)
})

test('a known endpoint and button label alone cannot authorize a send', async () => {
  let prompts = 0
  const approve = browserAuthorization(async () => { prompts++; return true })
  for (const evidence of [null, undefined, ...Object.keys(draft).map(key => ({ ...draft, [key]: ' ' }))]) {
    expect(await approve({ ...send, context: 'Submit: Send · Destination: https://mail.test/send', send: evidence }, signal)).toBe(false)
  }
  expect(prompts).toBe(0)
})

test('reviewing two Next buttons does not consume a submission or permit retry by keyboard', async () => {
  for (const decision of [true, false]) {
    let prompts = 0
    const approve = browserAuthorization(async () => ++prompts <= 2 || decision)
    const next: BrowserProposal = { action: 'click', role: 'button', label: 'Next', context: '', url: send.url }
    expect(await approve(next, signal)).toBe(true)
    expect(await approve(next, signal)).toBe(true)
    expect(await approve(send, signal)).toBe(decision)
    expect(await approve({ ...enter, context: 'Re-rendered form' }, signal)).toBe(false)
    expect(prompts).toBe(3)
  }
})

test('a non-submitting Compose and selection inside a verified editor need no extra card', async () => {
  let prompts = 0
  const approve = browserAuthorization(async () => { prompts++; return true })
  const compose: BrowserProposal = { action: 'click', role: 'button', label: 'Compose', submits: false, context: '', url: send.url }
  const select: BrowserProposal = { ...enter, send: undefined, keys: 'Ctrl+A', editable: true }
  expect(await approve(compose, signal)).toBe(true)
  expect(await approve(select, signal)).toBe(true)
  expect(await approve({ ...select, keys: 'Meta+A' }, signal)).toBe(true)
  expect(prompts).toBe(0)
  expect(await approve(enter, signal)).toBe(true)
  expect(prompts).toBe(1)
  expect(await approve({ ...select, editable: false }, signal)).toBe(true)
  expect(await approve({ ...compose, submits: true, context: 'Submit: Compose' }, signal)).toBe(true)
  expect(prompts).toBe(3)
})

test('typing a draft does not submit, but type-and-submit, Enter and send all require approval', async () => {
  for (const action of [enter, { ...enter, keys: 'Spacebar' }, { ...enter, keys: 'Enter+' }, send, { ...send, action: 'type' as const, submit: true }]) {
    let cards = 0
    const approve = browserAuthorization(async () => { cards++; return false })
    expect(await approve({ ...send, action: 'type', submit: false }, signal)).toBe(true)
    expect(await approve(action, signal)).toBe(false)
    expect(await approve(action, signal)).toBe(false)
    expect(cards).toBe(1)
  }
})

test('a late answer, Stop or incomplete destination cannot release a send', async () => {
  const controller = new AbortController()
  const timeout = browserAuthorization(async () => { await Bun.sleep(20); return true }, 2)
  expect(await timeout(send, signal)).toBe(false)
  expect(await timeout(send, signal)).toBe(false)
  const stop = browserAuthorization(async () => { controller.abort(); return true })
  expect(await stop(enter, controller.signal)).toBe(false)
  const unknown = browserAuthorization(async () => true)
  expect(await unknown({ ...send, context: '' }, signal)).toBe(false)
  expect(await unknown({ ...send, context: 'x'.repeat(2000) }, signal)).toBe(false)
  expect(await unknown({ ...send, label: '' }, signal)).toBe(false)
})

const fixture = async (ttlMs?: number) => {
  const state = {
    clickProposal: send, canSubmit: true, act: 'allow' as Verdict, read: 'allow' as Verdict, interrupted: null as string | null,
    intervention: new AbortController(), prompts: 0, dispatched: 0, approved: false,
    afterCard: async () => {}
  }
  const attempt = (guards?: BrowserGuards, proposal?: BrowserProposal) => Effect.gen(function* () {
    if (proposal) {
      state.approved = yield* Effect.promise(async signal => await guards!.authorize!(proposal, signal))
      if (!state.approved) return yield* Effect.fail({ message: 'Rejected.' })
    }
    yield* Effect.promise(state.afterCard)
    const reason = guards!.beforeInput!()
    if (reason) return yield* Effect.fail({ message: reason })
    state.dispatched++
    return { title: 'Private page', url: 'https://private.test/', elements: '', text: 'Private contents', scroll: { y: 0, height: 1, viewport: 1 } }
  })
  const api = {
    status: () => Effect.void,
    release: () => Effect.void,
    click: (_: unknown, guards?: BrowserGuards) => attempt(guards, state.clickProposal),
    scroll: (_: number, guards?: BrowserGuards) => attempt(guards),
    press: (_: string, __: string, guards?: BrowserGuards) => attempt(guards, enter)
  } as unknown as BrowserApi
  const tools = await connectTools(guardedBrowser(api, {
    gate: {
      decide: tool => {
        const read = tool.endsWith('__scroll') || tool.endsWith('__snapshot')
        return { rule: read ? 'browser.read' : 'browser.act', verdict: read ? state.read : state.act, title: 'Check', detail: '' }
      },
      ask: async () => { state.prompts++; return true }
    },
    allowsSubmission: () => state.canSubmit,
    interrupted: () => state.interrupted,
    intervention: () => state.intervention.signal
  }, ttlMs))
  const call = async (tool: string, args: Record<string, unknown>) => {
    const decision = await tools.module.canUseTool!('mcp__browser__' + tool, args, signal)
    expect(decision?.behavior).toBe('allow')
    return tools.call(tool, args)
  }
  return { state, call, [Symbol.asyncDispose]: tools[Symbol.asyncDispose] }
}

for (const change of ['block', 'ask', 'revoked', 'takeover', 'correction', 'expired']) {
  test('dispatch rechecks browser approval after the card and glide: ' + change, async () => {
    await using t = await fixture(change === 'expired' ? 10 : undefined)
    t.state.afterCard = async () => {
      if (change === 'block' || change === 'ask') t.state.act = change
      if (change === 'revoked') t.state.canSubmit = false
      if (change === 'correction') t.state.interrupted = 'New instructions arrived.'
      if (change === 'takeover') {
        t.state.intervention.abort()
        t.state.intervention = new AbortController()
      }
      if (change === 'expired') await Bun.sleep(25)
    }
    const result = await t.call('press', { keys: 'Ctrl+Enter', observation: 'first' })
    expect(t.state.approved).toBe(true)
    expect(result.isError).toBe(true)
    expect(t.state.dispatched).toBe(0)
  })
}

test('scroll checks the explicit read permission, independent of click permission', async () => {
  await using t = await fixture()
  t.state.act = 'block'
  t.state.read = 'ask'
  expect((await t.call('scroll', { direction: 'down' })).text).toContain('Private contents')
  expect(t.state.prompts).toBe(1)
  t.state.afterCard = async () => { t.state.read = 'block' }
  expect((await t.call('scroll', { direction: 'down' })).isError).toBe(true)
  expect(t.state.dispatched).toBe(1)
})

test('allowed browser actions do not grant a page read', async () => {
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

test('an explicit browser Ask rule still requires one decision for Compose', async () => {
  await using t = await fixture()
  t.state.act = 'ask'
  t.state.clickProposal = { action: 'click', label: 'Compose', role: 'button', submits: false, context: '', url: send.url }
  await t.call('click', { ref: 'e1' })
  expect(t.state.prompts).toBe(1)
  expect(t.state.dispatched).toBe(1)
})

test('an overwrite link, ambiguous button or implicit submission cannot use a page URL as the file', async () => {
  let cards = 0
  const authorize = browserAuthorization(async () => { cards++; return true })
  for (const label of ['Overwrite', 'Replace file']) {
    const base: BrowserProposal = { url: send.url, label, context: 'Destination: https://mail.test/replace', role: 'link', action: 'click' }
    for (const proposal of [base, { ...base, role: 'button' }, { ...base, action: 'press' as const, keys: 'Enter' },
      { ...base, action: 'type' as const, submit: true, label: 'Content', replacement: null }])
      expect(await authorize(proposal, signal)).toBe(false)
  }
  expect(cards).toBe(0)
})

test('overwrite grants bind the exact file, account and content once across equivalent gestures', async () => {
  const replacement = { account: 'Work', file: 'assets/example.txt', content: 'Example content' }
  const proposal: BrowserProposal = {
    url: send.url, action: 'click', label: 'Overwrite', role: 'button', submits: true,
    context: 'Submit: Overwrite', replacement
  }
  const cards: string[] = []
  const authorize = browserAuthorization(async (_, detail) => { cards.push(detail); return true })
  for (const field of Object.keys(replacement))
    expect(await authorize({ ...proposal, replacement: { ...replacement, [field]: '' } }, signal)).toBe(false)
  expect(await authorize(proposal, signal)).toBe(true)
  expect(await authorize({ ...proposal, action: 'press', label: 'Content', role: 'textbox', keys: 'Enter' }, signal)).toBe(false)
  expect(await authorize({ ...proposal, action: 'type', label: 'Content', role: 'textbox', submit: true }, signal)).toBe(false)
  expect(cards).toHaveLength(1)
  for (const value of Object.values(replacement)) expect(cards[0]).toContain(value)
  expect(await authorize({ ...proposal, replacement: { ...replacement, file: 'assets/other.txt' } }, signal)).toBe(true)
  expect(cards).toHaveLength(2)
})
