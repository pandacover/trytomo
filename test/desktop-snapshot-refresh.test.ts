import { expect, test } from 'bun:test'
import { query, type SDKUserMessage } from '../src/main/agent/runtime'
import { EARLIER_OBSERVATION } from '../src/main/agent/runtime/desktopContext'
import { collect, fakeApi, opts, text } from './fakeResponses'

const image = (id: string) => ({
  type: 'image' as const,
  source: { type: 'base64' as const, media_type: 'image/png', data: Buffer.from(id).toString('base64') }
})
const snapshot = (revision: number) => [
  { type: 'text' as const, text: 'Historical pre-edit reference' }, image('source-' + revision),
  { type: 'text' as const, text: 'Current screenshot' }, image('view-' + revision)
]

test('a steering refresh carries the previous live view and only the newly requested reference', async () => {
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    yield { type: 'user', message: { role: 'user', content: snapshot(0) }, parent_tool_use_id: null }
  }
  const api = fakeApi(text('obsolete'), text('obsolete'), text('current'))
  let revision = 0
  let changed = false
  const messages = await collect(query({ prompt: prompt(), options: opts(api.fetch, {
    onDiagnostic(event) {
      if (event.event === 'model.end' && revision < 2) changed = true
    },
    steering: {
      concurrent: true, minimal: true, changed: () => changed,
      async refresh() { changed = false; return snapshot(++revision) },
      async prepareSteer() { throw new Error('Unexpected native steer') },
      answer() {}
    }
  }) }))
  expect(messages.at(-1)).toMatchObject({ result: 'current' })
  expect(api.requests).toHaveLength(3)
  for (const i of [1, 2]) {
    const input = api.requests[i]!.body.input
    expect(input).toHaveLength(2)
    expect(input[0].content[0].text).toBe(EARLIER_OBSERVATION)
    const images = input.flatMap((item: { content: { image_url?: string }[] }) =>
      item.content.flatMap(part => part.image_url ? [part.image_url] : []))
    expect(images).toEqual(['view-' + (i - 1), 'source-' + i, 'view-' + i]
      .map(id => 'data:image/png;base64,' + image(id).source.data))
  }
})
