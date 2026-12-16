import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { Effect } from 'effect'
import { guardedBrowser } from '../src/main/agent/browserApproval'
import { desktopBatch } from '../src/main/agent/runtime/batch'
import { ComputerTrace } from '../src/main/computer/trace'
import type { BrowserApi } from '../src/main/services/Browser'
import { createSdkMcpServer, sessionFile, tool } from '../src/main/agent/runtime'
import { calls, fakeApi, opts, run, text, toolResults } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('browser-batch-')
const reasons = ['failed', 'pending', 'uncertain', 'denied', 'steered', 'stopped'] as const

const fields = ['eabc-1', 'eabc-2', 'eabc-3'].map((ref, index) => ({
  id: 'field' + index, name: 'mcp__browser__type', args: { ref, text: 'synthetic entry ' + index }
}))

test('only short, distinct, non-submitting fields on the same observation share a draft', () => {
  const plan = fields.map(({ id, name, args }) => ({ call_id: id, name, input: args, def: undefined }))
  const first = plan[0]!
  expect(desktopBatch(plan)?.draft(first)).toMatchObject({ index: 0, refs: fields.map(x => x.args.ref) })
  for (const patch of [{ submit: true }, { ref: 'eother-2' }, { ref: first.input.ref }, { text: '{{secret:token}}' },
    { text: 'multi\nline' }, { text: 'x'.repeat(257) }]) {
    const batch = desktopBatch([first, { ...plan[1]!, input: { ...plan[1]!.input, ...patch } }])
    expect(batch?.draft(first)).toBeUndefined()
  }
  expect(desktopBatch([first])?.draft(first)).toBeUndefined()
  expect(desktopBatch(Array.from({ length: 7 }, (_, i) => ({ ...first, input: { ...first.input, ref: 'eabc-' + i } })))?.deadline).toBeUndefined()
})

for (const boundary of ['none', 'approval', 'denial', 'steering', 'unverified'] as const) {
  test('one browser draft response checks permissions and verification, boundary ' + boundary, async () => {
    const trace = new ComputerTrace()
    const steps: number[] = []
    let prompts = 0
    let permissions = 0
    const type: BrowserApi['type'] = (ref, _text, submit, guards, draft) => Effect.sync(() => {
      if (submit || !draft || draft.refs[draft.index] !== ref || guards?.beforeInput?.())
        throw new Error('Invalid form step')
      steps.push(draft.index)
      guards?.onDispatch?.()
      return {
        ...(boundary === 'unverified' ? {} : { verified: true as const }),
        ...(draft.index === 2 ? { observation: 'final' } : {}),
        url: '', title: '', text: '', elements: '', scroll: { y: 0, height: 0, viewport: 0 }
      }
    })
    const api = { type, status: () => Effect.void, release: () => Effect.void } as unknown as BrowserApi
    const browser = guardedBrowser(api, {
      gate: {
        decide: tool => ({ rule: 'browser.act', title: '', detail: '',
          verdict: tool.endsWith('__type') && ['approval', 'denial'].includes(boundary) ? 'ask' : 'allow' }),
        ask: async () => { prompts++; return boundary !== 'denial' }
      },
      allowsSubmission: () => false, interrupted: () => null, intervention: () => new AbortController().signal
    })({ sessionId: 's', messageId: 'm', signal: new AbortController().signal, computerTrace: trace,
      step: async () => {}, attach: async () => {} })
    const model = fakeApi(calls(fields), text('Done'))
    const results = toolResults(await run('Fill the form', opts(model.fetch, {
      computerTrace: trace, mcpServers: { browser: browser.server },
      canUseTool: async (name, input, { signal }) => {
        permissions++
        return (await browser.canUseTool!(name, input, signal))!
      },
      beforeDesktopAction: () => boundary === 'steering' && permissions === 2 ? 'Pause.' : null
    })))
    const count = boundary === 'none' ? 3 : boundary === 'denial' ? 0 : 1
    expect(steps).toEqual([0, 1, 2].slice(0, count))
    expect(permissions).toBe(boundary === 'none' ? 3 : boundary === 'steering' ? 2 : 1)
    expect(prompts).toBe(['approval', 'denial'].includes(boundary) ? 1 : 0)
    expect(results).toHaveLength(3)
    if (boundary === 'none') expect(JSON.stringify(results[2]!.content)).toContain('Observation: final')
    else expect(results[2]!.skipped).toBe(true)
    const row = trace.finish().responses[0]!
    expect(row.browser).toMatchObject({ proposed: 3, executed: count, verified: boundary === 'unverified' ? 0 : count, skipped: 3 - count })
    expect(row.verified).toBe(0)
    expect(JSON.stringify(model.requests[1]!.body.input)).not.toContain('synthetic entry')
  })
}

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
