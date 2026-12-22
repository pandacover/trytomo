import { expect, test } from 'bun:test'
import { compactDesktopContext, EARLIER_OBSERVATION } from '../src/main/agent/runtime/desktopContext'
import { IMAGE_OMITTED, inputOf, type Entry, type Item } from '../src/main/agent/runtime/sessions'

const text = (text: string) => ({ type: 'input_text', text })
const image = (id: string, size = 12) => ({
  type: 'input_image', detail: 'auto', image_url: 'data:image/png;base64,' + Buffer.alloc(size, id).toString('base64')
})
const entry = (kind: Entry['kind'], item: Item): Entry => ({
  kind, uuid: kind + (item.call_id ?? ''), parentUuid: null, items: [item], cost: 0, at: ''
})
const user = (instruction: string, id: string) => entry('user', {
  type: 'message', role: 'user', content: [text(instruction), image(id)]
})

function captures(ids: string, masked = false, size?: number) {
  return Array.from(ids).flatMap((id, i) => {
    const call_id = String(i + 1)
    return [
      entry('assistant', { type: 'function_call', call_id, name: 'mcp__computer__look_at_screen',
        arguments: masked ? '"[arguments withheld]"' : '{}' }),
      entry('tools', { type: 'function_call_output', call_id,
        output: [text('Receipt ' + call_id), image(id, size)] })
    ]
  })
}

const frames = (context: Item[]) => context.flatMap(item => {
  const parts = item.content ?? item.output
  return Array.isArray(parts) ? parts.filter(p => p.type === 'input_image')
    .map(p => Buffer.from(p.image_url.split(',')[1], 'base64').toString()[0]) : []
}).join('')
const bytes = (items: Item[]) => Buffer.byteLength(JSON.stringify(items))

test('a duplicate eighth screenshot no longer evicts the transcript in the ADR 0004 replay', () => {
  const chain = captures('ABCDEFGG', true)
  const original = structuredClone(chain)
  expect(frames(inputOf(chain))).toBe('EFGG')
  const compact = inputOf(chain, compactDesktopContext)
  expect(frames(compact)).toBe('ABCDEFG')
  expect(compact.at(-1)).toEqual(chain.at(-1)!.items[0]!)
  expect(chain).toEqual(original)
  expect(inputOf(chain, compactDesktopContext)).toEqual(compact)
  expect(inputOf(captures('ABCDEFGH'), compactDesktopContext)).toEqual(inputOf(captures('ABCDEFGH')))
})

test('repeated full replays retain the latest masked receipt and send one copy of the pixels', () => {
  const chain = captures('AAAAAAAA', true, 96 * 1024)
  const original = inputOf(chain)
  const compact = inputOf(chain, compactDesktopContext)
  expect(frames(original)).toBe('AAAA')
  expect(frames(compact)).toBe('A')
  expect(bytes(compact)).toBeLessThan(bytes(original) / 3)
  expect(compact.at(-1)).toEqual(original.at(-1)!)
  expect(compact.map(item => [item.call_id, item.arguments, (item.output as Item[])?.[0]])).toEqual(
    original.map(item => [item.call_id, item.arguments, (item.output as Item[])?.[0]]))
})

test('a new snapshot supersedes only a matching placeholder and keeps instructions and receipts in order', () => {
  const old = user(EARLIER_OBSERVATION, 'A')
  const current = user('Copy line 3. Actually, line 4. Keep its timing.', 'A')
  expect(inputOf([old, current], compactDesktopContext)).toEqual(current.items)
  const first = user('Keep the formatting.', 'A')
  const chain = [first, ...captures('BA'), current]
  const compact = inputOf(chain, compactDesktopContext)
  expect(frames(compact)).toBe('BA')
  expect(compact.at(-1)).toEqual(current.items[0]!)
  expect(JSON.stringify(compact)).toMatch(/Keep the formatting.*Receipt 1.*Receipt 2.*Copy line 3.*line 4.*Keep its timing/)
  expect(frames(inputOf([old, user('Keep both views.', 'B')], compactDesktopContext))).toBe('AB')
})

test('a user reference repeated in a masked result survives the next batch eviction', () => {
  const chain = [user('Use this as the reference.', 'A'), ...captures('ABCDEFGHI', true)]
  expect(frames(inputOf(chain, compactDesktopContext))).toBe('AFGHI')
})

test('unchanged receipts still describe the capture when the preceding image is superseded or evicted', () => {
  for (const [chain, visible] of [
    [captures('AABA'), 'BA'],
    [[...captures('AAB'), user('Correction', 'A')], 'BA'],
    [captures('AABCDEFGH'), 'EFGH']
  ] satisfies [Entry[], string][]) {
    const context = inputOf(chain, compactDesktopContext)
    expect(frames(context)).toBe(visible)
    expect(context[1]!.output).toEqual([text('Receipt 1'), text(IMAGE_OMITTED)])
    expect(context[3]!.output).toEqual([text('Receipt 2'), expect.objectContaining({
      type: 'input_text', text: expect.stringMatching(/unchanged from preceding capture/i)
    })])
  }
})
