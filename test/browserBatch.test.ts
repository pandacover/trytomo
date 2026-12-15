import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { createSdkMcpServer, sessionFile, tool } from '../src/main/agent/runtime'
import { calls, fakeApi, opts, run, text, toolResults } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('browser-batch-')
const reasons = ['failed', 'pending', 'uncertain', 'denied', 'steered', 'stopped'] as const

for (const mixed of [false, true]) for (const reason of reasons) {
  test(`${mixed ? 'mixed' : 'browser'} batch stops at every ${reason} step and never replays input`, async () => {
    for (let at = 0; at < 3; at++) {
      const dir = tempDir()
      const executed: number[] = []
      const action = (name: string) => tool(name, 'Act', { n: z.number() }, async ({ n }) => {
        executed.push(n)
        return {
          content: [{ type: 'text' as const, text: 'result ' + n }],
          isError: at === n && reason === 'failed',
          _meta: { 'tomo/verified': at !== n || reason !== 'uncertain', 'tomo/replan': at === n && reason === 'pending' }
        }
      })
      const computer = createSdkMcpServer({ name: 'computer', tools: [action('press_keys')] })
      const browser = createSdkMcpServer({ name: 'browser', tools: [
        action('click'),
        tool('read', 'Independent', { url: z.string() }, async () => ({ content: [{ type: 'text' as const, text: 'isolated' }] }), { annotations: { readOnlyHint: true } })
      ] })
      const plan = [0, 1, 2, 3].map(n => ({
        id: 'c' + n, name: mixed && n % 2 ? 'mcp__computer__press_keys' : 'mcp__browser__click', args: { n }
      }))
      const api = fakeApi(calls([...plan, { id: 'read', name: 'mcp__browser__read', args: { url: 'https://example.org/' } }]), text('Done'))
      let steer = false
      const results = toolResults(await run('work', opts(api.fetch, {
        mcpServers: { browser, computer }, sessionsDir: dir, sessionId: 'checked', persistSession: true,
        canUseTool: async (_, input) => {
          if (input.n === at) {
            if (reason === 'denied' || reason === 'stopped') return { behavior: 'deny', message: 'no', interrupt: reason === 'stopped' }
            steer = reason === 'steered'
          }
          return { behavior: 'allow' }
        },
        beforeDesktopAction: () => steer ? 'Pause for a correction.' : null
      })))
      const count = at + Number(['failed', 'pending', 'uncertain'].includes(reason))
      expect(executed).toEqual([0, 1, 2].slice(0, count))
      expect(results).toHaveLength(5)
      expect(results.slice(at + 1, 4).every(r => r.skipped)).toBe(true)
      expect(JSON.stringify(results[4]!.content)).toContain(reason === 'stopped' ? 'stopped' : 'isolated')
      const entries = readFileSync(sessionFile(dir, 'checked'), 'utf8').trim().split('\n').map(s => JSON.parse(s))
      expect(entries.flatMap(e => e.running ?? [])).toEqual(executed.map(n => 'c' + n))
      if (reason === 'steered') expect(JSON.stringify(api.requests[1]!.body.input).match(/Pause for a correction/g)).toHaveLength(1)
    }
  })
}
