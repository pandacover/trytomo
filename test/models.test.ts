import { describe, expect, test } from 'bun:test'
import { fetchCatalog, parseCatalog } from '../src/main/agent/runtime/catalog'
import { normalizeSettings } from '../src/main/services/SettingsStore'
import { fakeApi, opts, run, text } from './fakeResponses'

describe('account model catalog', () => {
  test('preserves plan order, names and effort metadata and skips hidden, duplicate or invalid entries', () => {
    const list = parseCatalog({ models: [
      { slug: 'new-family', display_name: 'New Family', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }, { effort: 'low' }] },
      { slug: 'gpt-secret', visibility: 'hide' },
      { slug: 'gpt-unlisted' },
      { slug: 'gpt-99', visibility: 'list', supported_reasoning_efforts: [] },
      { slug: 'new-family', visibility: 'list' }, null, { slug: 'bad id', visibility: 'list' }
    ] })
    expect(list).toEqual([
      { id: 'new-family', name: 'New Family', note: '', efforts: ['low', 'high'] },
      { id: 'gpt-99', name: 'gpt-99', note: '', efforts: [] }
    ])
    expect(normalizeSettings({ defaultModel: 'new-family', effort: 'none' })).toMatchObject({ defaultModel: 'new-family', effort: 'none' })
    expect(parseCatalog({ models: [] })).toEqual([])
    expect(parseCatalog({})).toBeNull()
  })

  test('API keys keep new ids, snapshots and fine-tunes, excluding other endpoints', async () => {
    const ids = ['gpt-99', 'gpt-99-2027-04-01', 'o9', 'ft:gpt-99:org::abc', 'new-series']
    const excluded = ['text-embedding-3-large', 'dall-e-3', 'gpt-image-2', 'whisper-1', 'tts-1', 'gpt-realtime', 'gpt-4o-mini-transcribe', 'omni-moderation-latest', 'sora-2']
    const list = await fetchCatalog(opts(async (url, init) => {
      expect(url).toBe('http://fake.test/v1/models')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-test')
      return Response.json({ data: [...ids, ...excluded, 'gpt-99'].map((id) => ({ id })) })
    }))
    expect(list?.map((m) => m.id).sort()).toEqual(ids.sort())
  })

  test('a rejected ChatGPT access token refreshes once using the original credential', async () => {
    const seen: string[] = []
    const list = await fetchCatalog(opts(async (_, init) => {
      seen.push(new Headers(init?.headers).get('authorization')!)
      return seen.length === 1 ? new Response('', { status: 401 }) : Response.json({ models: [{ slug: 'gpt-99', visibility: 'list' }] })
    }, { credentials: { kind: 'chatgpt', token: async () => 'old', refresh: async (stale) => stale + '-new' } }))
    expect(seen).toEqual(['Bearer old', 'Bearer old-new'])
    expect(list?.[0]?.id).toBe('gpt-99')
  })

  test('failures leave the previous list available without exposing provider errors', async () => {
    expect(await fetchCatalog(opts(async () => { throw new Error('offline') }))).toBeNull()
    expect(await fetchCatalog(opts(async () => new Response('busy', { status: 503 })))).toBeNull()
    expect(await fetchCatalog(opts(async () => new Response('not JSON')))).toBeNull()
  })
})

test('Responses receives the chosen effort, respects model limits, and omits reasoning on non-reasoning models', async () => {
  const api = fakeApi(text('ok'), text('ok'), text('ok'), text('ok'))
  const messages = await run('hi', opts(api.fetch, { model: 'future-model', effort: 'max' }))
  expect(messages.at(-1)).toMatchObject({ type: 'result', unpriced: true })
  await run('hi', opts(api.fetch, { model: 'future-model', effort: 'max', supportedEfforts: ['low', 'high'] }))
  await run('hi', opts(api.fetch, { model: 'gpt-4.1', effort: 'high' }))
  await run('hi', opts(api.fetch, { model: 'gpt-6-luna', effort: 'none' }))
  expect(api.requests.map((r) => r.body.reasoning)).toEqual([{ effort: 'max' }, { effort: 'high' }, undefined, { effort: 'none' }])
  expect(api.requests[2]!.body.include).toBeUndefined()
})
