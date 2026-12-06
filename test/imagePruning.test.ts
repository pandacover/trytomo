// Older screenshots are left out of what each model call sends (sessions.ts withRecentImages), in
// steps, while the session file keeps them all.
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSdkMcpServer, query, sessionFile, tool, type FetchFn, type SDKUserMessage } from '../src/main/agent/runtime'
import { IMAGE_OMITTED, KEEP_IMAGES, withRecentImages, type Item } from '../src/main/agent/runtime/sessions'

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
  test('keeps between K and 2K-1 images, dropping K at a time, and only from tool results', () => {
    const user: Item = { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,u' }] }
    const kept = (n: number) => imagesIn(withRecentImages([user, ...Array.from({ length: n }, (_, i) => shot(i))])).length
    expect([1, 4, 5, 7, 8, 11, 12, 200].map(kept)).toEqual([1, 4, 5, 7, 4, 7, 4, 4])
    const out = withRecentImages([user, ...Array.from({ length: 9 }, (_, i) => shot(i))])
    // The user's own image stays; an older result keeps its text, its image replaced.
    expect(out[0]).toBe(user)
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

  test("doesn't change the items it was given (they are the session's, shared with its cache)", () => {
    const items = Array.from({ length: 9 }, (_, i) => shot(i))
    const before = JSON.stringify(items)
    withRecentImages(items)
    expect(JSON.stringify(items)).toBe(before)
  })
})

describe('a computer-use run', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  test('sends only the newest screenshots each call; the session file has them all', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tomo-images-'))
    dirs.push(dir)
    const STEPS = 12
    const frame = (e: Record<string, unknown>) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`
    const sent: number[] = []
    let n = 0
    const fetch: FetchFn = async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      sent.push(imagesIn(body.input).length)
      n++
      const item =
        n <= STEPS
          ? { type: 'function_call', id: `fc${n}`, call_id: `call_${n}`, name: 'mcp__pc__look', arguments: '{}', status: 'completed' }
          : { type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] }
      return new Response(
        [{ type: 'response.created', response: { id: `r${n}` } }, { type: 'response.completed', response: { id: `r${n}`, output: [item], usage: { input_tokens: 1, output_tokens: 1 } } }].map(frame).join(''),
        { status: 200 }
      )
    }
    const pc = createSdkMcpServer({ name: 'pc', tools: [tool('look', 'Takes a screenshot', {}, async () => ({ content: [{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }] }))] })
    const prompt = (async function* (): AsyncGenerator<SDKUserMessage> {
      yield { type: 'user', message: { role: 'user', content: 'look around' }, parent_tool_use_id: null }
    })()
    for await (const _ of query({ prompt, options: { credentials: { kind: 'apiKey', key: 'k' }, baseURL: 'http://fake/v1', fetch, sessionsDir: dir, sessionId: 's', mcpServers: { pc }, canUseTool: async () => ({ behavior: 'allow' }) } }))
      void _
    expect(sent).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 4, 5, 6, 7, 4])
    expect(readFileSync(sessionFile(dir, 's'), 'utf8').match(/input_image/g)).toHaveLength(STEPS)
  })
})
