import { expect, test } from 'bun:test'
import { browserAuthorization } from '../src/main/agent/browserApproval'
import type { BrowserProposal } from '../src/main/services/Browser'

const send: BrowserProposal = {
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
  for (const [from, to] of [['Work', 'Home'], ['alex', 'pat'], ['12', '24']] as const)
    expect(await approve({ ...send, context: send.context.replace(from, to) }, signal)).toBe(true)
  expect(cards).toHaveLength(4)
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
