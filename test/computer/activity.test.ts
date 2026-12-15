import { afterEach, expect, test } from 'bun:test'
import type { ComputerDoing } from '@shared/computer'
import { makeAgent } from '../../src/main/agent/driver'
import { query } from '../../src/main/agent/runtime'
import { call, fakeApi, httpError, text } from '../fakeResponses'
import { disposeAll, fakeShot, harness, until } from './fakes'

afterEach(disposeAll)

test('slow inference, retry and failed verification reach both surfaces without extra requests', async () => {
  const h = await harness({ focused: async () => ({ type: 'Edit', name: 'Private field', value: 'Private value' }) })
  const first = Promise.withResolvers<Response>()
  const last = Promise.withResolvers<Response>()
  const api = fakeApi(
    () => first.promise,
    call('ToolSearch', { query: 'select:mcp__computer__press_keys' }),
    call('mcp__computer__press_keys', { combo: 'tab', expect: { focus: 'Private target' } }),
    () => last.promise
  )
  const agent = makeAgent({ query, fetch: api.fetch, sessionsDir: '.', cwd: '.', clientApp: 'test', chatgptToken: async () => '' })
  const events: (ComputerDoing | null)[] = []
  const retries: number[] = []
  h.cu.onDoing(({ doing }) => events.push(doing))
  const reply = agent.reply({
    sessionId: 's', messageId: 'm', model: 'gpt-6.2-sol', effort: 'low', instructions: '', profile: '',
    prompt: [{ type: 'text', text: 'Private request' }], auth: { kind: 'apiKey', key: 'fake' },
    session: { id: 'test', baseCost: 0, resume: null, persist: false },
    modules: [(ctx) => h.cu.module(ctx, { mode: h.mode })]
  }, { text() {}, step: async () => {}, checkpoint() {}, attach: async () => {}, retry: n => retries.push(n) }, new AbortController().signal)
  await until(() => api.requests.length === 1)
  expect(events.at(-1)?.phase).toBe('planning')
  expect(h.overlay.last().activity?.text).toBe(events.at(-1)?.label)
  first.resolve(httpError(500, { code: null, message: 'Private error', type: 'server_error' }, { 'retry-after': '0.01' }))
  await until(() => api.requests.length === 4, 3000)
  expect(events.at(-1)?.label).toBe('Check failed · Replanning')
  expect(h.overlay.last().activity?.text).toBe(events.at(-1)?.label)
  last.resolve(text('Private answer'))
  const result = await reply
  expect(retries).toEqual([1, 0])
  expect(events.map(e => e?.phase)).toEqual(['planning', 'retry', 'planning', 'execution', 'planning', 'execution', 'verification', 'recovery', 'writing', undefined])
  const labels = h.overlay.shown.map(s => s.activity?.text)
  for (const event of events) expect(labels).toContain(event?.label)
  expect(JSON.stringify([events, labels])).not.toContain('Private')
  expect(h.overlay.last().activity).toBeNull()
  expect(api.requests).toHaveLength(4)
  expect(result.usage?.requests).toBe(3)
})

test('a delayed UI shows waiting, then checking, and Stop prevents a late capture reviving activity', async () => {
  const shot = Promise.withResolvers<typeof fakeShot>()
  const h = await harness({ screenshot: () => shot.promise }, { settleMs: 150 })
  const r = await h.reply()
  const events: (ComputerDoing | null)[] = []
  h.cu.onDoing(({ doing }) => events.push(doing))
  const press = r.tool('press_keys', { combo: 'tab' })
  await until(() => events.at(-1)?.phase === 'waiting')
  expect(h.overlay.last().activity?.text).toBe('Waiting for the app')
  await until(() => events.at(-1)?.phase === 'verification')
  expect(h.overlay.last().activity?.text).toBe('Checking the screen')
  await h.run(h.cu.stopReply(r.ctx.messageId))
  expect(events.at(-1)).toBeNull()
  expect(h.overlay.last().activity).toBeNull()
  shot.resolve(fakeShot)
  await press
  r.mod.activity!({ kind: 'writing' })
  expect(events.at(-1)).toBeNull()
  expect(h.overlay.last().activity).toBeNull()
})

test('another chat cannot replace the holder’s activity and a reconnect restores the current task', async () => {
  const h = await harness()
  const a = await h.reply()
  const b = await h.reply()
  await a.tool('look_at_screen')
  a.mod.activity!({ kind: 'tool', name: 'mcp__browser__navigate' })
  b.mod.activity!({ kind: 'tool', name: 'mcp__private__sensitive' })
  expect(h.overlay.last().activity?.text).toBe('Waiting for the page')
  a.mod.activity!({ kind: 'retry' })
  expect(h.overlay.last().activity?.text).toBe('Reconnecting')
  a.mod.activity!({ kind: 'connected' })
  expect(h.overlay.last().activity?.text).toBe('Waiting for the page')
  await a.mod.end!()
  expect(h.overlay.last().activity?.text).toBe('Running a tool')
  await b.mod.end!()
  expect(h.overlay.last().activity).toBeNull()
})
