import { describe, expect, test } from 'bun:test'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { RequestFailed, requestWithRetry } from '../src/main/http'
import { sseEvents, streamResponse } from '../src/main/agent/runtime/client'
import { INTERRUPTED_RUNNING, inputOf, readEntries, type Entry } from '../src/main/agent/runtime/sessions'
import { createSdkMcpServer, query, sessionFile, tool } from '../src/main/agent/runtime'
import { ask, call, calls, fakeApi, opts, run, text, toolResults } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-network-')

const enc = new TextEncoder()
describe('streaming responses', () => {
  test('fragmented UTF-8, CRLF and multiple data lines, with comments and a malformed event', async () => {
    const bytes = enc.encode(':ping\r\ndata: invalid\r\n\r\ndata: null\n\ndata: {}\n\ndata: {"type":"delta",\r\ndata: "text":"夏🌷"}\r\n\r\ndata: {"type":"next"}\n\n')
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const byte of bytes) c.enqueue(Uint8Array.of(byte))
        c.close()
      }
    })
    expect(await Array.fromAsync(sseEvents(body, new AbortController().signal))).toEqual([{ type: 'delta', text: '夏🌷' }, { type: 'next' }])
  })

  test('a terminal event completes immediately even if the connection stays open', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(enc.encode('data: {"type":"response.completed"}\n\n')) },
      cancel() { cancelled = true }
    })
    const events = streamResponse({}, {
      credentials: { kind: 'apiKey', key: 'test' }, signal: new AbortController().signal, idleTimeoutMs: 50, fetch: async () => new Response(body)
    })
    expect(await Array.fromAsync(events)).toEqual([{ type: 'response.completed' }])
    expect(cancelled).toBe(true)
  })

  test('an already cancelled stream never waits for a byte', async () => {
    const stream = sseEvents(new ReadableStream(), AbortSignal.abort(), 50)
    await expect(stream.next()).rejects.toMatchObject({ name: 'AbortError' })
  })

  test('is cut after the idle time and throws a retryable error', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode('data: {"type":"response.created"}\n\n'))
      }
    })
    const seen: string[] = []
    const err = await (async () => {
      for await (const e of sseEvents(body, new AbortController().signal, 50)) seen.push(e.type)
    })().catch((e) => e)
    expect(seen).toEqual(['response.created'])
    expect(err).toMatchObject({ retryable: true, code: 'stream_stalled' })
  })
})

describe('requestWithRetry', () => {
  test('a 503 is tried again; a 400 is not', async () => {
    let n = 0
    const r = await requestWithRetry(async () => (++n === 1 ? new Response('busy', { status: 503, headers: { 'retry-after': '0.01' } }) : new Response('fine')), { timeoutMs: 1000 })
    expect([n, r.status, r.text]).toEqual([2, 200, 'fine'])

    let m = 0
    const bad = await requestWithRetry(async () => (m++, new Response('no', { status: 400 })), { timeoutMs: 1000 })
    expect([m, bad.status]).toEqual([1, 400])
  })

  test('a request with no answer times out and goes again; one that never answers fails', async () => {
    let n = 0
    const hang = (signal: AbortSignal) => new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
    const r = await requestWithRetry((signal) => (++n === 1 ? hang(signal) : Promise.resolve(new Response('ok'))), { timeoutMs: 50 })
    expect([n, r.text]).toEqual([2, 'ok'])
    const failed = await requestWithRetry(hang, { timeoutMs: 20, attempts: 2 }).catch((e) => e)
    expect(failed).toBeInstanceOf(RequestFailed)
  })
})

describe('tool calls across a crash', () => {
  test('a call that started but has no result is reported as maybe done; one never started as not run', () => {
    const entry = (o: Partial<Entry>): Entry => ({ uuid: crypto.randomUUID(), parentUuid: null, kind: 'tools', items: [], cost: 0, at: '', ...o })
    const fc = (id: string) => ({ type: 'function_call', call_id: id, name: 'send', arguments: '{}' })
    const chain = [entry({ kind: 'assistant', items: [fc('a'), fc('b')] }), entry({ running: ['a'] })]
    const outs = inputOf(chain)
      .filter((i) => i.type === 'function_call_output')
      .sort((x, y) => String(x.call_id).localeCompare(String(y.call_id)))
    expect(outs).toEqual([
      { type: 'function_call_output', call_id: 'a', output: INTERRUPTED_RUNNING },
      { type: 'function_call_output', call_id: 'b', output: 'The user stopped the reply before this tool call ran.' }
    ])
  })

  test('an interrupting denial stops the rest of an action batch before journaling it', async () => {
    const dir = tempDir()
    const server = createSdkMcpServer({ name: 'act', tools: [tool('send', 'Sends', {}, async () => ({ content: [] }))] })
    const a = fakeApi(calls(['a', 'b'].map((id) => ({ name: 'mcp__act__send', id }))))
    let asks = 0
    const options = opts(a.fetch, {
      persistSession: true, sessionsDir: dir, sessionId: 'batch', mcpServers: { act: server },
      canUseTool: async () => {
        asks++
        return { behavior: 'deny', message: 'Stopped', interrupt: true }
      }
    })
    await run('send both', options)
    expect(asks).toBe(1)
    expect(readEntries(sessionFile(dir, 'batch')).some((e) => e.running)).toBe(false)
  })

  test('a completed final call does not hide an earlier missing result', () => {
    const entry: Entry = { uuid: 'a', parentUuid: null, kind: 'assistant', items: [], cost: 0, at: '' }
    const calls = ['first', 'last'].map((call_id) => ({ type: 'function_call', call_id }))
    const result = { type: 'function_call_output', call_id: 'last', output: 'ok' }
    expect(inputOf([
      { ...entry, items: calls },
      { ...entry, uuid: 'b', parentUuid: 'a', kind: 'tools', running: ['first'], items: [result] }
    ])).toEqual([...calls, { type: 'function_call_output', call_id: 'first', output: INTERRUPTED_RUNNING }, result])
  })

  test('each result is saved as its call ends, so a crash mid-batch keeps the finished ones', async () => {
    const live = tempDir()
    const after = tempDir()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const server = createSdkMcpServer({
      name: 'act',
      tools: [
        tool('send', 'Sends', { to: z.string() }, async ({ to }) => {
          if (to === 'b') {
            started.resolve()
            await release.promise
          }
          return { content: [{ type: 'text', text: `sent to ${to}` }] }
        })
      ]
    })
    const first = fakeApi(
      calls([
        { name: 'mcp__act__send', args: { to: 'a' }, id: 'call_a' },
        { name: 'mcp__act__send', args: { to: 'b' }, id: 'call_b' }
      ])
    )
    const q = query({ prompt: ask('send both'), options: opts(first.fetch, { persistSession: true, sessionsDir: live, mcpServers: { act: server } }) })
    let sessionId = ''
    const reading = (async () => {
      for await (const m of q) if (m.type === 'system' && m.subtype === 'init') sessionId = m.session_id
    })().catch(() => undefined)
    await started.promise
    // The crash: the next run has only what is on disk now.
    mkdirSync(after, { recursive: true })
    copyFileSync(sessionFile(live, sessionId), sessionFile(after, sessionId))
    q.close()
    release.resolve()
    await reading

    const onDisk = readEntries(sessionFile(after, sessionId))
    expect(onDisk.filter((e) => e.running).flatMap((e) => e.running)).toEqual(['call_a', 'call_b'])

    const next = fakeApi(text('Checked.'))
    await run('go on', opts(next.fetch, { persistSession: true, sessionsDir: after, resume: sessionId }))
    const outputs = Object.fromEntries((next.requests[0]!.body.input as any[]).filter((i) => i.type === 'function_call_output').map((i) => [i.call_id, i.output]))
    expect(outputs).toEqual({ call_a: 'sent to a', call_b: INTERRUPTED_RUNNING })
  })

  test('read-only calls are not marked, and a finished reply has every result', async () => {
    const dir = tempDir()
    const server = createSdkMcpServer({
      name: 'srv',
      tools: [tool('look', 'Reads', {}, async () => ({ content: [{ type: 'text', text: 'seen' }] }), { annotations: { readOnlyHint: true } })]
    })
    const a = fakeApi(calls(['c1', 'c2'].map((id) => ({ name: 'mcp__srv__look', id }))), text('Done.'))
    const msgs = await run('look', opts(a.fetch, { persistSession: true, sessionsDir: dir, sessionId: 'look', mcpServers: { srv: server } }))
    const entries = readEntries(sessionFile(dir, 'look'))
    expect(entries.some((e) => e.running)).toBe(false)
    expect(entries.filter((e) => e.kind === 'tools').flatMap((e) => e.items.map((i) => i.call_id)).sort()).toEqual(['c1', 'c2'])
    expect(toolResults(msgs).map((r) => r.is_error ?? false)).toEqual([false, false])
  })
})

describe("a user's MCP server that exits", () => {
  test('is started again for the next call', async () => {
    const dir = tempDir()
    const starts = join(dir, 'starts')
    writeFileSync(starts, '')
    const a = fakeApi(call('mcp__flaky__ping', {}), async () => {
      await Bun.sleep(300)
      return call('mcp__flaky__ping', {})
    }, text('Done.'))
    const msgs = await run('ping twice', opts(a.fetch, {
      mcpServers: { flaky: { type: 'stdio', command: process.execPath, args: [resolve(import.meta.dir, './fault-mcp-server.ts')], env: { FAULT_MCP_STARTS: starts } } }
    }))
    const results = toolResults(msgs)
    expect(results).toHaveLength(2)
    expect(results.every((r) => !r.is_error)).toBe(true)
    expect(readFileSync(starts, 'utf8').trim().split('\n')).toHaveLength(2)
  })
})
