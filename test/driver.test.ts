import { expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'
import { makeAgent, type ReplyRequest } from '../src/main/agent/driver'
import { createSdkMcpServer, query, tool } from '../src/main/agent/runtime'
import { call, fakeApi, text } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-driver-')

for (const allow of [true, false]) {
  test(`headless driver streams a reply with a local tool ${allow ? 'allowed' : 'denied'} and no transcript`, async () => {
    const sessionsDir = tempDir()
    const api = fakeApi(call('mcp__fixture__read', {}), text('All ', 'done.'))
    const agent = makeAgent({
      query,
      fetch: api.fetch,
      baseURL: 'http://fake.test/v1',
      sessionsDir,
      clientApp: 'tomo/test',
      chatgptToken: async () => { throw new Error('Unexpected login') }
    })
    let permitted = 0
    let invoked = 0
    let closed = 0
    const deltas: string[] = []
    const request: ReplyRequest = {
      sessionId: 'attempt', messageId: 'invocation',
      session: { id: 'provider', persist: false, resume: null, baseCost: 0 },
      auth: { kind: 'apiKey', key: 'fixture' },
      model: 'gpt-6.2-sol', effort: 'medium', instructions: '', profile: '',
      prompt: [{ type: 'text', text: 'Read the fixture.' }],
      modules: [() => ({
        name: 'fixture', instructions: '',
        server: createSdkMcpServer({
          name: 'fixture', preload: ['read'],
          tools: [tool('read', 'Read the fixture', {}, async () => {
            invoked++
            return { content: [{ type: 'text', text: 'Fixture contents' }] }
          })]
        }),
        canUseTool: async () => {
          permitted++
          return allow ? { behavior: 'allow' } : { behavior: 'deny', message: 'Declined' }
        },
        end: async () => { closed++ }
      })]
    }
    const result = await agent.reply(request, {
      text: delta => deltas.push(delta),
      checkpoint() {},
      step: async () => {},
      attach: async () => {}
    }, new AbortController().signal)

    expect(api.requests).toHaveLength(2)
    expect(permitted).toBe(1)
    expect(invoked).toBe(allow ? 1 : 0)
    expect(closed).toBe(1)
    // Even a denied tool can be followed by a successful model response.
    expect(deltas.join('')).toBe('All done.')
    expect(result.usage?.requests).toBe(2)
    expect(readdirSync(sessionsDir)).toEqual([])
  })
}
