import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createSdkMcpServer, sessionFile, tool } from '../src/main/agent/runtime'
import { IMAGE_OMITTED, KEEP_IMAGES, withRecentImages, type Item } from '../src/main/agent/runtime/sessions'
import { call, fakeApi, opts, run, text } from './fakeResponses'
import { useTempDirs } from './kit'

const shot = (n: number): Item => ({
  type: 'function_call_output',
  call_id: `c${n}`,
  output: [
    { type: 'input_text', text: `shot ${n}` },
    { type: 'input_image', image_url: `data:image/png;base64,${n}`, detail: 'auto' }
  ]
})
const imagesIn = (items: Item[]) => items.filter((i) => Array.isArray(i.output) && (i.output as Item[]).some((p) => p.type === 'input_image')).map((i) => i.call_id)

describe('withRecentImages', () => {
  test('prunes only tool images and leaves cached session entries intact', () => {
    const user: Item = { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,u' }] }
    const items = [user, ...Array.from({ length: 9 }, (_, i) => shot(i))]
    const out = withRecentImages(items)
    expect(out[0]).toBe(user)
    expect(items[1]).toEqual(shot(0))
    expect(out[1]!.output).toEqual([
      { type: 'input_text', text: 'shot 0' },
      { type: 'input_text', text: IMAGE_OMITTED }
    ])
    expect(imagesIn(out)).toEqual(['c4', 'c5', 'c6', 'c7', 'c8'])
  })

  test('what was sent before changes only once every K images (the prompt cache keeps the rest)', () => {
    const sent = (n: number) => withRecentImages(Array.from({ length: n }, (_, i) => shot(i)))
    const changed: number[] = []
    for (let n = 2; n <= 4 * KEEP_IMAGES; n++) if (JSON.stringify(sent(n).slice(0, n - 1)) !== JSON.stringify(sent(n - 1))) changed.push(n)
    expect(changed).toEqual([2 * KEEP_IMAGES, 3 * KEEP_IMAGES, 4 * KEEP_IMAGES])
  })
})

describe('a computer-use run', () => {
  const { tempDir } = useTempDirs('tomo-images-')

  test('sends only the newest screenshots each call; the session file has them all', async () => {
    const dir = tempDir()
    const STEPS = 12
    const api = fakeApi(...Array.from({ length: STEPS }, () => call('mcp__pc__look', {})), text('done'))
    const pc = createSdkMcpServer({ name: 'pc', tools: [tool('look', 'Takes a screenshot', {}, async () => ({ content: [{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }] }))] })
    await run('look around', opts(api.fetch, { persistSession: true, sessionsDir: dir, sessionId: 's', mcpServers: { pc } }))
    const sent = api.requests.map((r) => imagesIn(r.body.input).length)
    expect(sent).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 4, 5, 6, 7, 4])
    expect(readFileSync(sessionFile(dir, 's'), 'utf8').match(/input_image/g)).toHaveLength(STEPS)
  })
})
