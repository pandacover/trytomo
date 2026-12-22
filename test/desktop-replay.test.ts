import { expect, test } from 'bun:test'
import { createResponseStream } from '../src/main/agent/runtime/client'
import { compactDesktopContext } from '../src/main/agent/runtime/desktopContext'
import { hasImage, inputOf, KEEP_IMAGES, type Entry, type Item } from '../src/main/agent/runtime/sessions'
import { withResponsesSocket } from './loopback'

const image = (value: number) => ({
  type: 'input_image', detail: 'auto', image_url: 'data:image/png;base64,' + Buffer.alloc(4096, value).toString('base64')
})
const prompt = { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Copy the transcript.' }, image(1)] }
const look = (call_id: string) => ({ type: 'function_call', name: 'mcp__computer__look_at_screen', call_id, arguments: '{}' })
const result = (call_id: string, value: number) => ({
  type: 'function_call_output', call_id, output: [{ type: 'input_text', text: 'Receipt ' + call_id }, image(value)]
})
const entry = (kind: Entry['kind'], item: Item): Entry => ({
  uuid: String(item.call_id ?? 'first') + kind, parentUuid: null, kind, items: [item], cost: 0, at: ''
})

type Request = { input: Item[]; previous_response_id?: string }
async function replay(outputs: Item[], exercise: (send: (socket: number, input: Item[]) => Promise<Request>) => Promise<void>) {
  const requests: Request[] = []
  const sockets = [createResponseStream(), createResponseStream()]
  await withResponsesSocket((send, body) => {
    const turn = requests.push(body as Request)
    const item = outputs[turn - 1]
    send({ type: 'response.completed', response: { id: 'r' + turn, output: item ? [item] : [] } })
  }, async () => {
    try {
      await exercise(async (socket, input) => {
        await Array.fromAsync(sockets[socket]!.stream({ model: 'test', input }, {
          credentials: { kind: 'apiKey', key: 'fixture' }, signal: AbortSignal.timeout(2000), maxRetries: 0
        }))
        return requests.at(-1)!
      })
    } finally {
      for (const socket of sockets) socket.close()
    }
  })
}

test('a fresh socket replays the same compact observations as a continuation, without inheriting private arguments', async () => {
  const action = { ...look('edit'), name: 'mcp__computer__computer', arguments: '{"actions":[{"kind":"type_text","text":"private"}]}' }
  const masked = { ...action, arguments: '{"actions":[{"kind":"type_text"}]}' }
  const chain = [entry('user', prompt), entry('assistant', look('a')), entry('tools', result('a', 2))]
  const context = () => inputOf(chain, compactDesktopContext)
  await replay([look('b'), action, look('c')], async send => {
    const first = await send(0, context())
    chain.push(entry('assistant', look('b')), entry('tools', result('b', 2)))
    const next = await send(0, context())
    expect(next.previous_response_id).toBe('r1')
    expect(next.input).toMatchObject([{ type: 'function_call_output', call_id: 'b' }])
    expect(next.input.some(hasImage)).toBe(false)
    expect(JSON.stringify(next.input)).toContain('Receipt b')

    const fresh = await send(1, context())
    expect(fresh.previous_response_id).toBeUndefined()
    expect(fresh.input).toEqual([...first.input, look('b'), ...next.input])
    expect(fresh.input[0]).toEqual(prompt)
    expect(fresh.input.filter(hasImage)).toEqual([result('a', 2)])

    const branch = [...chain, entry('assistant', look('c')), entry('tools', result('c', 3))]
    const distinct = await send(1, inputOf(branch, compactDesktopContext))
    expect(distinct).toMatchObject({ previous_response_id: 'r3', input: [result('c', 3)] })

    chain.push(entry('assistant', masked), entry('tools', result('edit', 2)))
    const revised = await send(0, context())
    expect(revised.previous_response_id).toBeUndefined()
    expect(revised.input.slice(-2)).toEqual([masked, result('edit', 2)])
    expect(JSON.stringify(revised.input)).not.toContain('private')
  })
})

test('ordinary replay keeps incremental repeated screenshots until the existing batch eviction boundary', async () => {
  const chain = [entry('user', prompt)]
  const calls = Array.from({ length: 2 * KEEP_IMAGES }, (_, i) => look(String(i)))
  await replay(calls, async send => {
    await send(0, inputOf(chain))
    for (const [i, call] of calls.entries()) {
      const output = result(call.call_id, 2)
      chain.push(entry('assistant', call), entry('tools', output))
      const request = await send(0, inputOf(chain))
      if (i + 1 < calls.length) {
        expect(request.previous_response_id).toBe('r' + (i + 1))
        expect(request.input).toEqual([output])
      } else {
        expect(request.previous_response_id).toBeUndefined()
        expect(request.input.filter(hasImage).map(item => item.call_id)).toEqual(calls.slice(-KEEP_IMAGES).map(c => c.call_id))
      }
    }
  })
})
