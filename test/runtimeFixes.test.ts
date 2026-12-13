import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { z } from 'zod'
import { createSdkMcpServer, query, sessionFile, tool, type FetchFn, type Options, type SDKMessage } from '../src/main/agent/runtime'
import { ChatGptAuthError } from '../src/main/agent/runtime/chatgpt'
import { chainOf, newestTurns, readEntries, SessionWriter, TURNS_LEFT_OUT, type Entry } from '../src/main/agent/runtime/sessions'
import { useTempDirs } from './kit'
import { ask, assistants, call, fakeApi, httpError, opts, run, text, type Req } from './fakeResponses'

const userTexts = (req: Req) =>
  (req.body.input as Array<{ type: string; role?: string; content?: Array<{ text?: string }> }>).filter((i) => i.type === 'message' && i.role === 'user').map((i) => i.content?.[0]?.text)

const { tempDir } = useTempDirs('tomo-runtime-fix-')

describe('checkpoints name entries on disk', () => {
  test('each message with a uuid comes after its entry is in the session file (assistant, tool results, a failed call)', async () => {
    const dir = tempDir()
    const srv = createSdkMcpServer({ name: 'srv', tools: [tool('echo', 'Echoes', { text: z.string() }, async ({ text }) => ({ content: [{ type: 'text', text }] }))] })
    const api = fakeApi(call('mcp__srv__echo', { text: 'a' }), text('done'))
    const onDisk = (uuid: string) => readFileSync(sessionFile(dir, 's1'), 'utf8').includes(`"uuid":"${uuid}"`)
    const seen: Array<[string, boolean]> = []
    const note = (m: SDKMessage) => {
      if (m.type === 'assistant' || m.type === 'user') seen.push([m.type, onDisk((m as { uuid: string }).uuid)])
    }
    await run('go', opts(api.fetch, { persistSession: true, sessionsDir: dir, sessionId: 's1', mcpServers: { srv }, canUseTool: async () => ({ behavior: 'allow' }) }), note)
    expect(seen).toEqual([
      ['assistant', true],
      ['user', true],
      ['assistant', true]
    ])

    const failing = fakeApi(httpError(400, { code: null, message: 'bad', type: 'invalid_request_error' }))
    const failed: boolean[] = []
    await run('again', opts(failing.fetch, { persistSession: true, sessionsDir: dir, sessionId: 's2' }), (m) => {
      if (m.type === 'assistant') failed.push(readFileSync(sessionFile(dir, 's2'), 'utf8').includes(`"uuid":"${m.uuid}"`))
    })
    expect(failed).toEqual([true])
  })

  test('a write that fails fails the reply instead of handing out a checkpoint that names nothing', async () => {
    const dir = tempDir()
    const api = fakeApi(text('hi'))
    // The session "file" is a folder: every append fails.
    mkdirSync(sessionFile(dir, 's1'))
    let error: unknown = null
    const msgs: SDKMessage[] = []
    try {
      for await (const m of query({ prompt: ask('go'), options: opts(api.fetch, { persistSession: true, sessionsDir: dir, sessionId: 's1' }) })) msgs.push(m)
    } catch (e) {
      error = e
    }
    expect(error).not.toBeNull()
    expect(assistants(msgs)).toHaveLength(0)
  })

  test('an action cannot start if its journal write fails after approval', async () => {
    const dir = tempDir()
    const file = sessionFile(dir, 's')
    let ran = false
    const srv = createSdkMcpServer({ name: 'srv', tools: [tool('send', 'Sends', {}, async () => {
      ran = true
      return { content: [] }
    })] })
    const api = fakeApi(call('mcp__srv__send', {}), text('done'))
    await expect(run('send', opts(api.fetch, {
      persistSession: true, sessionsDir: dir, sessionId: 's', mcpServers: { srv },
      canUseTool: async () => {
        renameSync(file, file + '.saved')
        mkdirSync(file)
        return { behavior: 'allow' }
      }
    }))).rejects.toThrow()
    expect(readEntries(file + '.saved').at(-1)?.kind).toBe('assistant')
    expect(ran).toBe(false)
  })

  test('an entry appended after a line a crash cut short is still read', () => {
    const dir = tempDir()
    const file = sessionFile(dir, 's')
    const first: Entry = { uuid: 'a', parentUuid: null, kind: 'user', items: [], cost: 0, at: '' }
    writeFileSync(file, `${JSON.stringify(first)}\n{"uuid":"b","parentUu`)
    const w = SessionWriter.create(dir, 's')
    w.write([{ uuid: 'c', parentUuid: 'a', kind: 'user', items: [], cost: 0, at: '' }])
    return w.flush().then(() => {
      expect(readEntries(file).map((e) => e.uuid)).toEqual(['a', 'c'])
    })
  })

  test('a chain with a missing entry is refused, not sent as half a conversation', () => {
    const e = (uuid: string, parentUuid: string | null): Entry => ({ uuid, parentUuid, kind: 'user', items: [], cost: 0, at: '' })
    expect(chainOf([e('a', null), e('b', 'a'), e('c', 'b')], 'c').map((x) => x.uuid)).toEqual(['a', 'b', 'c'])
    let code: unknown = null
    try {
      chainOf([e('a', null), e('c', 'b')], 'c')
    } catch (err) {
      code = (err as { code?: string }).code
    }
    expect(code).toBe('no_checkpoint')
    expect(() => chainOf([e('a', 'b'), e('b', 'a')])).toThrow(/cycle/i)
  })

  test('a session resumed at an entry ignores later entries of other branches in the file', async () => {
    const dir = tempDir()
    const first = fakeApi(text('one'))
    const at = assistants(await run('first', opts(first.fetch, { persistSession: true, sessionsDir: dir, sessionId: 's' })))[0]!.uuid
    // A later reply wrote into the same session and stopped before its checkpoint.
    const stopped = fakeApi(httpError(400, { code: null, message: 'bad', type: 'x' }))
    await run('orphan', opts(stopped.fetch, { persistSession: true, sessionsDir: dir, resume: 's', resumeSessionAt: at }))
    const next = fakeApi(text('two'))
    await run('second', opts(next.fetch, { persistSession: true, sessionsDir: dir, resume: 's', resumeSessionAt: at }))
    expect(userTexts(next.requests[0]!)).toEqual(['first', 'second'])
  })
})

describe('a message sent again after its call failed', () => {
  test("goes to the model once, not once per try, and the failed try's entries stay out of the chain on disk", async () => {
    const dir = tempDir()
    const options = (fetch: FetchFn, more: Partial<Options>) => opts(fetch, { persistSession: true, sessionsDir: dir, ...more })
    const base = assistants(await run('hello', options(fakeApi(text('hi')).fetch, { sessionId: 's' })))[0]!.uuid
    const limit = () => httpError(400, { code: null, message: 'refused', type: 'invalid_request_error' })
    let at = base
    for (let i = 0; i < 3; i++) at = assistants(await run('continue', options(fakeApi(limit()).fetch, { resume: 's', resumeSessionAt: at })))[0]!.uuid
    const ok = fakeApi(text('carried on'))
    await run('continue', options(ok.fetch, { resume: 's', resumeSessionAt: at }))
    expect(userTexts(ok.requests[0]!)).toEqual(['hello', 'continue'])
    // On disk the new user entry hangs off the last good entry, so resuming later reads the same.
    const entries = readEntries(sessionFile(dir, 's'))
    const newest = entries.at(-1)!
    const chain = chainOf(entries, newest.uuid)
    expect(chain.filter((e) => e.kind === 'user').map((e) => e.items.length)).toEqual([1, 1])
    expect(chain.some((e) => e.error)).toBe(false)
    expect(chain.find((e) => e.kind === 'user' && e !== chain[0])!.parentUuid).toBe(base)
  })

  test('a different message after a failure keeps the failed try in the conversation', async () => {
    const dir = tempDir()
    const options = (fetch: FetchFn, more: Partial<Options>) => opts(fetch, { persistSession: true, sessionsDir: dir, ...more })
    const base = assistants(await run('hello', options(fakeApi(text('hi')).fetch, { sessionId: 's' })))[0]!.uuid
    const at = assistants(await run('first try', options(fakeApi(httpError(400, { code: null, message: 'no', type: 'x' })).fetch, { resume: 's', resumeSessionAt: base })))[0]!.uuid
    const ok = fakeApi(text('fine'))
    await run('something else', options(ok.fetch, { resume: 's', resumeSessionAt: at }))
    expect(userTexts(ok.requests[0]!)).toEqual(['hello', 'first try', 'something else'])
  })
})

describe('sign-in failures', () => {
  const chatgpt = (token: () => Promise<string>, refresh?: (stale: string) => Promise<string>): Options['credentials'] => ({ kind: 'chatgpt', token, ...(refresh ? { refresh } : {}) })

  test('a ChatGPT sign-in that cannot give a token is a sign-in failure, not retried', async () => {
    for (const code of ['plan_not_granted', 'invalid_client', 'account_mismatch', 'reauth_required'] as const) {
      const api = fakeApi()
      const retries: SDKMessage[] = []
      const msgs = await run(
        'hi',
        opts(api.fetch, {
          credentials: chatgpt(async () => {
            throw new ChatGptAuthError(code, `no: ${code}`)
          })
        }),
        (m) => m.type === 'system' && m.subtype === 'api_retry' && retries.push(m)
      )
      expect(assistants(msgs)[0]!.error).toBe('authentication_failed')
      expect(retries).toHaveLength(0)
      expect(api.requests).toHaveLength(0)
    }
  })

  test('a refused token is refreshed with the token that was refused; a refresh that cannot reach OpenAI is tried again', async () => {
    process.env.TOMO_RETRY_BASE_MS = '1'
    try {
      const refreshed: string[] = []
      let fail = true
      let current = 'at-1'
      const api = fakeApi(httpError(401, { code: null, message: 'expired', type: 'x' }), httpError(401, { code: null, message: 'expired', type: 'x' }), text('ok'))
      const msgs = await run(
        'hi',
        opts(api.fetch, {
          credentials: chatgpt(
            async () => current,
            async (stale) => {
              refreshed.push(stale)
              if (fail) {
                fail = false
                throw new ChatGptAuthError('network', 'offline')
              }
              current = 'at-2'
              return current
            }
          )
        })
      )
      expect(assistants(msgs)[0]!.error).toBeUndefined()
      expect(refreshed).toEqual(['at-1', 'at-1'])
      expect(api.requests).toHaveLength(3)
    } finally {
      delete process.env.TOMO_RETRY_BASE_MS
    }
  })

  test('a refresh refused for good is a sign-in failure', async () => {
    const api = fakeApi(httpError(401, { code: null, message: 'expired', type: 'x' }))
    const msgs = await run(
      'hi',
      opts(api.fetch, {
        credentials: chatgpt(
          async () => 'at-1',
          async () => {
            throw new ChatGptAuthError('invalid_client', 'gone')
          }
        )
      })
    )
    expect(assistants(msgs)[0]!.error).toBe('authentication_failed')
    expect(api.requests).toHaveLength(1)
  })
})

describe("a user's server that hangs", () => {
  let server: Server | null = null
  afterEach(() => {
    server?.closeAllConnections()
    server?.close()
    server = null
  })

  test("doesn't hold up ToolSearch when the servers that are up have the tool", async () => {
    // Accepts connections and never answers.
    server = createServer(() => undefined)
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    const srv = createSdkMcpServer({ name: 'srv', tools: [tool('echo', 'Echoes', { text: z.string() }, async ({ text }) => ({ content: [{ type: 'text', text }] }))] })
    const times: number[] = []
    const api = fakeApi(
      () => (times.push(Date.now()), call('ToolSearch', { query: 'select:mcp__srv__echo' })),
      () => (times.push(Date.now()), text('found it'))
    )
    const msgs = await run(
      'find echo',
      opts(api.fetch, {
        tools: ['ToolSearch'],
        mcpServers: { srv, slow: { type: 'http', url: `http://127.0.0.1:${port}/mcp` } }
      })
    )
    expect(assistants(msgs).at(-1)!.message.content).toEqual([{ type: 'text', text: 'found it' }])
    // The search answered from the server that is up, without waiting on the one that hangs.
    expect(times[1]! - times[0]!).toBeLessThan(1500)
  }, 20_000)
})

describe('past the context window', () => {
  const tooLong = () => httpError(400, { code: 'context_length_exceeded', message: 'Your input exceeds the context window of this model.', type: 'invalid_request_error' })

  test('the oldest turns are left out and the call goes again, and later calls keep them out', async () => {
    const dir = tempDir()
    const options = (fetch: FetchFn, more: Partial<Options>) => opts(fetch, { persistSession: true, sessionsDir: dir, credentials: { kind: 'chatgpt', token: async () => 't' }, ...more })
    let at = assistants(await run('one '.repeat(200), options(fakeApi(text('a')).fetch, { sessionId: 's' })))[0]!.uuid
    at = assistants(await run('two '.repeat(200), options(fakeApi(text('b')).fetch, { resume: 's', resumeSessionAt: at })))[0]!.uuid
    const srv = createSdkMcpServer({ name: 'srv', tools: [tool('echo', 'Echoes', { text: z.string() }, async ({ text }) => ({ content: [{ type: 'text', text }] }))] })
    const api = fakeApi(tooLong(), call('mcp__srv__echo', { text: 'x' }), text('done'))
    const msgs = await run('three', options(api.fetch, { resume: 's', resumeSessionAt: at, mcpServers: { srv }, canUseTool: async () => ({ behavior: 'allow' }) }))
    expect(assistants(msgs).at(-1)!.error).toBeUndefined()
    expect(userTexts(api.requests[0]!)).toHaveLength(3)
    for (const req of api.requests.slice(1)) {
      const input = req.body.input as Array<Record<string, any>>
      expect(input[0]).toMatchObject({ role: 'developer', content: [{ text: TURNS_LEFT_OUT }] })
      expect(userTexts(req).at(-1)).toBe('three')
      expect(userTexts(req)[0]).not.toContain('one')
    }
    // The tool call and its result went together.
    const last = api.requests[2]!.body.input as Array<Record<string, any>>
    expect(last.some((i) => i.type === 'function_call')).toBe(last.some((i) => i.type === 'function_call_output'))
  })

  test('a conversation of one turn has nothing to leave out: the error stands', async () => {
    const api = fakeApi(tooLong())
    const msgs = await run('only', opts(api.fetch))
    expect(assistants(msgs)[0]!.error).toBe('invalid_request')
    expect(api.requests).toHaveLength(1)
  })

  test('newestTurns cuts only where a user turn starts and keeps calls with their results', () => {
    const user = (t: string) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] })
    const items = [user('a'.repeat(100)), { type: 'function_call', call_id: 'c1' }, { type: 'function_call_output', call_id: 'c1', output: 'x'.repeat(100) }, user('b'), { type: 'function_call', call_id: 'c2' }, { type: 'function_call_output', call_id: 'c2', output: 'y' }]
    const kept = newestTurns(items, 0.5)!
    expect(kept.slice(1)).toEqual(items.slice(3))
    expect(newestTurns([user('only')], 0.5)).toBeNull()
  })
})
