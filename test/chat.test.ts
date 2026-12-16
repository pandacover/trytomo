import { describe, expect, test } from 'bun:test'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { stepLine } from '../src/shared/steps'
import { Attachments } from '../src/main/services/Attachments'
import { BROWSER_AND_COMPUTER_NOTE, Chat } from '../src/main/services/Chat'
import { Db } from '../src/main/services/Db'
import { Browser, type BrowserApi, type PageSnapshot } from '../src/main/services/Browser'
import { SettingsStore } from '../src/main/services/SettingsStore'
import { Agent } from '../src/main/agent/driver'
import { BROWSER_INSTRUCTIONS } from '../src/main/agent/browser'
import { APPROVAL_TOOL } from '../src/main/agent/approval'
import { RECALL_INSTRUCTIONS } from '../src/main/agent/recall'
import { HISTORY_NOTE } from '../src/main/agent/history'
import { WRITING_GUIDELINES } from '../src/main/guidelines'
import { ComputerUse, noOverlay, type OverlayPort, type Platform } from '../src/main/computer'
import type { Call, Script } from './fakeQuery'
import { fakeOverlay, fakePlatform } from './computer/fakes'
import { makeTestApp, useTempDirs } from './kit'
import { isAsk, promptText, systemOf, until as settle } from './teamKit'

const page = (over: Partial<PageSnapshot> = {}): PageSnapshot => ({
  url: 'http://shop.test/',
  title: 'Shop',
  elements: '[e1] button "Continue"',
  text: 'Welcome',
  scroll: { y: 0, height: 800, viewport: 800 },
  ...over
})

const fakeBrowser = (log: string[]) =>
  Layer.succeed(
    Browser,
    Browser.of({
      attach: () => Effect.void,
      navigate: (url) => Effect.sync(() => (log.push(`navigate ${url}`), page({ url }))),
      history: (d) => Effect.sync(() => (log.push(d), page())),
      snapshot: Effect.sync(() => (log.push('snapshot'), page())),
      search: (q) => Effect.sync(() => (log.push(`search ${q}`), [{ title: 'Camera guide', url: 'https://wiki.test/camera', snippet: 'How to change the camera' }])),
      read: (url) => Effect.sync(() => (log.push(`read ${url}`), { url: url ?? 'http://shop.test/', title: 'Camera guide', text: '# Camera\n1. Open Settings\n2. Pick Controls' })),
      click: (t) => Effect.sync(() => (log.push(`click ${t.ref}`), page({ elements: '[e1] button "Details"' }))),
      type: (ref, text) => Effect.sync(() => (log.push(`type ${ref} ${text}`), page())),
      press: (k) => Effect.sync(() => (log.push(`press ${k}`), page())),
      scroll: (dy) => Effect.sync(() => (log.push(`scroll ${dy}`), page())),
      screenshot: () => Effect.succeed({ observation: 'shot123', dataUrl: 'data:image/jpeg;base64,AAAA', png: new Uint8Array(4) }),
      evaluate: () => Effect.succeed('42'),
      elementAt: () => Effect.succeed(null),
      screencast: () => Effect.void,
      shown: () => Effect.void,
      startRecording: Effect.sync(() => void log.push('record start')),
      stopRecording: Effect.sync(() => (log.push('record stop'), { path: 'C:\\Videos\\Tomo\\recording-1.webm', seconds: 7 })),
      recordReply: () => Effect.void,
      status: (label) => Effect.sync(() => void log.push(`status ${label}`)),
      release: () => Effect.sync(() => void log.push('release'))
    } satisfies BrowserApi)
  )

const { tempDir, runtimes } = useTempDirs('chat-v2-')

const reply: Script = async function* (t) {
  yield* t.text('ok')
  yield t.result()
}

const setup = (
  script: Script,
  // Titling and memory are off unless a test is about them, so every call a script sees is a reply.
  config: Record<string, unknown> = { titleModel: '', memoryModel: '' },
  dir = tempDir(),
  browserLog: string[] = [],
  computer: { platform: Platform | null; overlay: OverlayPort } = { platform: null, overlay: noOverlay }
) => {
  const waiters: Array<() => void> = []
  const facts: string[] = []
  const { events, fake, ...app } = makeTestApp({
    dir,
    script,
    config,
    computer,
    remember: async (fact) => void facts.push(fact),
    browser: fakeBrowser(browserLog),
    onEvent: (e) => {
      if (e.type === 'done') waiters.splice(0).forEach((w) => w())
    }
  })
  const runtime = ManagedRuntime.make(Layer.mergeAll(app.chat, app.providers))
  runtimes.push(runtime)
  const run = <A, E>(eff: Effect.Effect<A, E, Chat | Db | SettingsStore | Attachments | Agent | ComputerUse>) => runtime.runPromise(eff)
  const doneCount = () => events.filter((e) => e.type === 'done').length
  const waitForDone = async (n: number) => {
    while (doneCount() < n) await new Promise<void>((r) => waiters.push(r))
  }
  const replies = () => fake.calls.filter((c) => !isAsk(c))
  return { runtime, run, events, calls: fake.calls, replies, waitForDone, dir, facts }
}

const newSession = Effect.gen(function* () {
  const db = yield* Db
  return yield* db.use((d) => d.createSession({ title: 'New chat', model: null, systemPrompt: null, forkedFromSessionId: null }))
})

const sendTo = (session: { id: string }, parentId: string, text: string, attachmentIds: string[] = []) =>
  Chat.use((c) => c.send({ sessionId: session.id, parentId, text, attachmentIds }))

describe('replies', () => {
  test('a delayed send follows the completed turn from another device without branching', async () => {
    const t = setup(reply)
    const s = await t.run(newSession)
    await t.run(sendTo(s, s.rootId, 'Desktop'))
    await t.waitForDone(1)
    const next = await t.run(sendTo(s, s.rootId, 'Phone'))
    expect(next.path.slice(0, 3).map(n => n.message.content)).toEqual(['Desktop', 'ok', 'Phone'])
    expect(next.path[2]!.message.parentId).toBe(next.path[1]!.message.id)
    await t.waitForDone(2)
  })

  test('a thread can override the bot’s effort, fork with it, and return to the default', async () => {
    const t = setup(reply)
    const s = await t.run(newSession)
    await t.run(Db.use((db) => db.use((d) => {
      d.updateBot(d.primaryBot().id, { effort: 'low' })
      d.updateSession(s.id, { model: 'future-model', effort: 'xhigh' })
    })))
    await t.run(sendTo(s, s.rootId, 'First'))
    await t.waitForDone(1)
    expect(t.replies()[0]!.options).toMatchObject({ model: 'future-model', effort: 'xhigh' })
    const last = (await t.run(Chat.use((chat) => chat.view(s.id)))).path.at(-1)!.message.id
    const fork = await t.run(Db.use((db) => db.use((d) => {
      const fork = d.forkThread(s.id, last)
      d.updateSession(s.id, { effort: null })
      return fork
    })))
    expect(fork).toMatchObject({ model: 'future-model', effort: 'xhigh' })
    await t.run(sendTo(s, last, 'Next'))
    await t.waitForDone(2)
    expect(t.replies()[1]!.options.effort).toBe('low')
  })

  test('a failed reply insert rolls back the turn, its automatic rename and attachment bindings', async () => {
    const t = setup(reply)
    const session = await t.run(newSession)
    const upload = await t.run(Db.use((db) => db.use((d) =>
      d.insertAttachment({ name: 'draft.txt', mime: 'text/plain', size: 1, kind: 'text', path: '/draft.txt' })
    )))
    const raw = new DatabaseSync(join(t.dir, 'chat.db'))
    raw.exec(`create trigger abort_reply before insert on messages when new.role = 'assistant'
      begin select raise(abort, 'cannot insert reply'); end;`)
    raw.close()
    await t.run(Chat.use((chat) => chat.view(session.id))) // Warm the branch cache.
    const error = await t.run(Effect.flip(sendTo(session, session.rootId, 'Hi', [upload.id])))
    expect(error.message).toContain('cannot insert reply')
    const view = await t.run(Chat.use((chat) => chat.view(session.id)))
    expect(view.session.title).toBe(session.title)
    expect(view.path).toEqual([])
    expect(await t.run(Db.use((db) => db.use((d) => d.getAttachment(upload.id)?.messageId)))).toBeNull()
  })

  test('stream line by line, persist, and run on one query set up for the chat', async () => {
    const leaked = process.env.OPENAI_API_KEY
    process.env.OPENAI_API_KEY = 'sk-from-the-shell'
    try {
      const t = setup(async function* (t) {
        yield* t.text('Hel', 'lo\nwor', 'ld\n', 'end')
        yield t.result({ cost: 0.002, turns: 1 })
      })
      const session = await t.run(newSession)
      await t.run(sendTo(session, session.rootId, 'Say hello'))
      await t.waitForDone(1)

      expect(t.events.filter((e) => e.type === 'line').map((e) => (e.type === 'line' ? [e.index, e.text] : null))).toEqual([
        [0, 'Hello'],
        [1, 'world'],
        [2, 'end']
      ])
      const view = await t.run(Chat.use((c) => c.view(session.id)))
      expect(view.session.title).toBe('Say hello')
      expect(view.path[1]!.message).toMatchObject({
        content: 'Hello\nworld\nend',
        status: 'complete',
        lineCount: 3,
        model: 'gpt-6.2-sol',
        usage: { promptTokens: 130, completionTokens: 5, totalTokens: 135, cachedTokens: 100, cacheWriteTokens: 20, reasoningTokens: 2, cost: 0.002, requests: 1 }
      })

      const call = t.calls[0]!
      expect(call.prompt).toEqual([{ type: 'text', text: 'Say hello' }])
      expect(call.options).toMatchObject({
        model: 'gpt-6.2-sol',
        effort: 'medium',
        tools: [],
        mcpServers: {},
        includePartialMessages: true,
        clientApp: 'tomo/test',
        sessionsDir: join(t.dir, 'sessions'),
        cwd: t.dir
      })
      expect(await call.options.canUseTool!('mcp__browser__search', {}, { signal: new AbortController().signal } as never)).toMatchObject({ behavior: 'deny' })
      expect(call.options.resume).toBeUndefined()
      expect(call.options.sessionId).toMatch(/^[0-9a-f-]{36}$/)
      const system = systemOf(call)
      expect(system).toStartWith('You are a helpful, concise assistant.')
      expect(system).toContain(WRITING_GUIDELINES)
      expect(system).toContain(HISTORY_NOTE)
      expect(system).not.toContain(BROWSER_INSTRUCTIONS)
      expect(call.options.credentials?.kind).toBe('chatgpt')
      expect(call.options.credentials?.kind === 'chatgpt' && (await call.options.credentials.token())).toBe('chatgpt-token')

      expect(await t.run(Chat.use((c) => c.linesSince(view.path[1]!.message.id, 1)))).toEqual({ lines: ['world', 'end'], status: 'complete' })
    } finally {
      if (leaked === undefined) delete process.env.OPENAI_API_KEY
      else process.env.OPENAI_API_KEY = leaked
    }
  })

  test('a new text block after earlier text starts a new paragraph', async () => {
    const t = setup(async function* (t) {
      yield* t.text('Let me check.')
      yield* t.text('Found it.')
      yield t.result()
    })
    const s = await t.run(newSession)
    const view = await t.run(sendTo(s, s.rootId, 'Look'))
    await t.waitForDone(1)
    expect((await t.run(Db.use((db) => db.use((d) => d.getMessage(view.path[1]!.message.id)))))!.content).toBe('Let me check.\n\nFound it.')
  })

  test('with an API key chosen, replies are signed with the key; without one, the reply says where to add it', async () => {
    const t = setup(reply, { titleModel: '', memoryModel: '', auth: 'apiKey' })
    const before = process.env.OPENAI_API_KEY
    delete process.env.OPENAI_API_KEY
    try {
      const s = await t.run(newSession)
      await t.run(sendTo(s, s.rootId, 'Hi'))
      await t.waitForDone(1)
      const failed = (await t.run(Chat.use((c) => c.view(s.id)))).path[1]!.message
      expect(failed).toMatchObject({ status: 'error', error: 'Add your OpenAI API key in Settings (or set OPENAI_API_KEY).' })
      expect(t.calls).toHaveLength(0)

      await t.run(SettingsStore.use((st) => st.update({ openaiKey: 'sk-123' })))
      await t.run(Chat.use((c) => c.regenerate({ sessionId: s.id, assistantId: failed.id })))
      await t.waitForDone(2)
      expect(t.calls[0]!.options.credentials).toEqual({ kind: 'apiKey', key: 'sk-123' })
    } finally {
      if (before !== undefined) process.env.OPENAI_API_KEY = before
    }
  })

  test('errors the agent runtime reports show in the chat in plain words', async () => {
    const kinds = [
      ['authentication_failed', 'Not logged in · Please run /login'],
      ['rate_limit', "You've hit your limit · resets 5pm"],
      ['billing_error', 'Credit balance is too low'],
      // The runtime can also throw, with no assistant message saying what kind of error it was.
      ['thrown', 'Invalid API key · Fix external API key'],
      ['server_error', 'API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"},"request_id":"req_011abc"}'],
      ['unknown', 'API Error: 502 {"type":"error","error":{"type":"api_error","message":"Bad gateway"}}']
    ]
    let n = 0
    const t = setup(async function* (t) {
      const [kind, text] = kinds[n++]!
      yield* t.text('Partial ')
      if (kind === 'thrown') throw new Error(text)
      if (kind === 'server_error')
        for (let attempt = 1; attempt <= 10; attempt++)
          yield { type: 'system', subtype: 'api_retry', attempt, max_retries: 10, retry_delay_ms: 1, error_status: 500, error: 'server_error', uuid: 'r', session_id: 's' } as never
      yield* t.apiError(kind!, text!)
    })
    const s = await t.run(newSession)
    const first = await t.run(sendTo(s, s.rootId, 'Hi'))
    for (let i = 1; i < kinds.length; i++) {
      await t.waitForDone(i)
      await t.run(Chat.use((c) => c.regenerate({ sessionId: s.id, assistantId: first.path[1]!.message.id })))
    }
    await t.waitForDone(kinds.length)
    const errors = t.events.flatMap((e) => (e.type === 'done' ? [e.error] : []))
    expect(errors).toEqual([
      'Your ChatGPT sign-in has ended. Sign in with ChatGPT again in Settings, or use an OpenAI API key. (Not logged in · Please run /login)',
      "You've reached a usage or rate limit. (You've hit your limit · resets 5pm)",
      'Your OpenAI account has a billing problem or no credit left. (Credit balance is too low)',
      'Your ChatGPT sign-in has ended. Sign in with ChatGPT again in Settings, or use an OpenAI API key. (Invalid API key · Fix external API key)',
      "OpenAI's API had a server error (500), still failing after 10 retries. That's on OpenAI's side, not a problem with the task or a tool; the work so far is kept, so Continue in a minute. (500: Internal server error)",
      "OpenAI's API had a server error (502). That's on OpenAI's side, not a problem with the task or a tool; the work so far is kept, so Continue in a minute. (502: Bad gateway)"
    ])
    expect((await t.run(Chat.use((c) => c.view(s.id)))).path[1]!.message).toMatchObject({ status: 'error', content: 'Partial ' })
    expect(t.events.flatMap((e) => (e.type === 'retrying' ? [e.attempt] : []))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  test('a reply has no step limit: 55 different calls run to the end, judged at checkpoints by the primary, noted in the job', async () => {
    const t = setup(async function* (t) {
      if (isAsk(t.call)) {
        yield* t.text('{"done": "Read 30 pages", "left": "30 more", "closer": "closer", "verdict": "progressing", "confidence": 0.95}')
        return void (yield t.result())
      }
      if (promptText(t.call).includes('What did you read?')) {
        yield* t.text('Pages.')
        return void (yield t.result())
      }
      for (let i = 0; i < 55; i++) {
        yield* t.tool('mcp__nothing__look', { page: i })
        // Let the judge's call run in between, as a real model call would.
        await new Promise((r) => setTimeout(r, 1))
      }
      yield* t.text('Done after 55 calls.')
      yield t.result({ turns: 56 })
    })
    const { job, thread: s } = await t.run(
      Db.use((db) =>
        db.use((d) => {
          d.updateBot(d.primaryBot().id, { model: 'gpt-6.2-astra', instructions: 'Call me Sam.' })
          return d.createJob({ title: 'Read the report', botId: d.primaryBot().id })
        })
      )
    )
    await t.run(Db.use((db) => db.use((d) => d.writeNote(job.id, { kind: 'decision', text: 'Skip the appendix.', title: 'Scope' }, { sessionId: s.id }))))
    await t.run(sendTo(s, s.rootId, 'Do a lot'))
    await t.waitForDone(1)
    expect(t.replies()[0]!.options.maxTurns).toBeUndefined()
    const view = await t.run(Chat.use((c) => c.view(s.id)))
    const replyId = view.path[1]!.message.id
    expect(view.path[1]!.message).toMatchObject({ status: 'complete', content: 'Done after 55 calls.' })
    // Checkpoints at 30, then 15 later while clearly progressing: 45 (the next, 60, is past the end).
    const notes = await t.run(Db.use((db) => db.use((d) => d.progressNotes(job.id, s.id, 10))))
    expect(notes.map((n) => [n.step, n.verdict, n.done, n.messageId])).toEqual([
      [30, 'progressing', 'Read 30 pages', replyId],
      [45, 'progressing', 'Read 30 pages', replyId]
    ])
    const jobNotes = await t.run(Db.use((db) => db.use((d) => d.jobNotes(job.id))))
    expect(jobNotes.map((n) => [n.type, n.title])).toEqual([
      ['decision', 'Scope'],
      ['progress', 'Checkpoint at step 30'],
      ['progress', 'Checkpoint at step 45']
    ])
    const judged = t.calls.filter(isAsk)
    expect(judged).toHaveLength(2)
    expect(judged[0]!.options.model).toBe('gpt-6.2-sol')
    expect(systemOf(judged[0]!)).toContain("You are Tomo, the user's primary assistant")
    expect(systemOf(judged[0]!)).toContain('<instructions>\nCall me Sam.\n</instructions>')
    expect(promptText(judged[0]!)).toContain('<job>\nTitle: Read the report')
    expect(promptText(judged[0]!)).toContain('Scope: Skip the appendix.')
    expect(promptText(judged[0]!)).toContain('<task>\nDo a lot\n</task>')
    // The reply's own checkpoints come as its earlier notes, not again in the job's.
    expect(promptText(judged[1]!)).toContain('- At step 30: done: Read 30 pages')
    expect(promptText(judged[1]!)).not.toContain('Checkpoint at step 30')
    await t.run(sendTo(s, replyId, 'What did you read?'))
    await t.waitForDone(2)
    expect(systemOf(t.replies()[1]!)).toContain('Checkpoint at step 45: Done: Read 30 pages | Left: 30 more | getting closer; judged progressing (95% sure)')
  })

  test('the small model judges when the primary has no supported model, and a reply off a job keeps its notes to itself', async () => {
    const t = setup(async function* (t) {
      if (isAsk(t.call)) {
        yield* t.text('{"done": "Read pages", "left": "More", "closer": "closer", "verdict": "progressing", "confidence": 0.5}')
        return void (yield t.result())
      }
      for (let i = 0; i < 41; i++) {
        yield* t.tool('mcp__nothing__look', { page: i })
        await new Promise((r) => setTimeout(r, 1))
      }
      yield* t.text('Done.')
      yield t.result({ turns: 42 })
    }, { titleModel: '', memoryModel: '', defaultModel: 'deepseek/deepseek-v4.1-flash' })
    await t.run(Db.use((db) => db.use((d) => d.updateBot(d.primaryBot().id, { model: 'deepseek/deepseek-v4.1-flash' }))))
    const s = await t.run(newSession)
    await t.run(sendTo(s, s.rootId, 'Look around'))
    await t.waitForDone(1)
    const judged = t.calls.filter(isAsk)
    expect(judged).toHaveLength(2)
    expect(judged[0]!.options.model).toBe('gpt-6-luna')
    expect(systemOf(judged[0]!)).toContain('You check on an AI assistant')
    expect(promptText(judged[1]!)).toContain('- At step 30: done: Read pages')
  })

  test('images and PDFs go as content blocks, text files inline, before the message', async () => {
    const t = setup(reply)
    const s = await t.run(newSession)
    const add = (name: string, mime: string, data: Uint8Array) => t.run(Attachments.use((a) => a.add({ name, mime, data: data.buffer as ArrayBuffer })))
    const image = await add('shot.png', 'image/png', new Uint8Array([137, 80, 78, 71]))
    const pdf = await add('paper.pdf', 'application/pdf', new TextEncoder().encode('%PDF-1.4'))
    const notes = await add('notes.md', 'text/markdown', new TextEncoder().encode('# Notes'))
    await t.run(sendTo(s, s.rootId, 'What are these?', [image.id, pdf.id, notes.id]))
    await t.waitForDone(1)
    const prompt = t.calls[0]!.prompt
    expect(prompt.map((b) => b.type)).toEqual(['image', 'document', 'text', 'text'])
    expect(prompt[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw==' } } as never)
    expect(prompt[1]).toMatchObject({ type: 'document', source: { type: 'base64', media_type: 'application/pdf' }, title: 'paper.pdf' })
    expect(prompt[2]!.text).toBe('<file name="notes.md">\n# Notes\n</file>')
    expect(prompt[3]!.text).toBe('What are these?')
  })
})

describe('history', () => {
  const ledger = () => {
    const totals = new Map<string, number>()
    let n = 0
    const script: Script = async function* (t) {
      const from = t.call.options.resume ?? t.call.session
      const total = (totals.get(from) ?? 0) + 0.01
      totals.set(t.call.session, total)
      yield* t.text(`reply ${++n}`)
      yield t.result({ cost: total })
    }
    return script
  }

  test('a turn resumes the session of the reply it answers; a branch forks it at that reply', async () => {
    const t = setup(ledger())
    const point = (id: string) => t.run(Db.use((db) => db.use((d) => d.agentPoint(id))))
    const s = await t.run(newSession)
    const one = await t.run(sendTo(s, s.rootId, 'First'))
    await t.waitForDone(1)
    const r1 = one.path[1]!.message.id
    const p1 = (await point(r1))!
    expect(p1.session).toBe(t.calls[0]!.session)
    expect(p1.uuid).toBeString()

    const two = await t.run(sendTo(s, r1, 'Second'))
    await t.waitForDone(2)
    const r2 = two.path[3]!.message.id
    expect(t.calls[1]!.options).toMatchObject({ resume: p1.session, resumeSessionAt: p1.uuid })
    expect(t.calls[1]!.options.forkSession).toBeUndefined()
    expect(t.calls[1]!.prompt).toEqual([{ type: 'text', text: 'Second' }])
    expect((await point(r2))!.session).toBe(p1.session)
    // The session's running total was 0.01 before: this reply cost the difference.
    expect((await t.run(Chat.use((c) => c.view(s.id)))).path[3]!.message.usage!.cost).toBeCloseTo(0.01, 10)

    await t.run(Chat.use((c) => c.regenerate({ sessionId: s.id, assistantId: r2 })))
    await t.waitForDone(3)
    const fork = t.calls[2]!
    expect(fork.options).toMatchObject({ resume: p1.session, resumeSessionAt: p1.uuid, forkSession: true })
    expect(fork.session).not.toBe(p1.session)
    expect(fork.prompt).toEqual([{ type: 'text', text: 'Second' }])

    await t.run(Chat.use((c) => c.edit({ sessionId: s.id, messageId: two.path[2]!.message.id, text: 'Second, edited', attachmentIds: [] })))
    await t.waitForDone(4)
    expect(t.calls[3]!.options).toMatchObject({ resume: p1.session, resumeSessionAt: p1.uuid, forkSession: true })
    expect(t.calls[3]!.prompt).toEqual([{ type: 'text', text: 'Second, edited' }])

    const edited = await t.run(Chat.use((c) => c.view(s.id)))
    const r4 = edited.path[3]!.message.id
    const p4 = (await point(r4))!
    expect(p4.session).toBe(t.calls[3]!.session)
    await t.run(sendTo(s, r4, 'Third'))
    await t.waitForDone(5)
    expect(t.calls[4]!.options).toMatchObject({ resume: p4.session, resumeSessionAt: p4.uuid })
    expect(t.calls[4]!.options.forkSession).toBeUndefined()

    const back = await t.run(Chat.use((c) => c.switchBranch({ sessionId: s.id, messageId: r2 })))
    expect(back.path.map((n) => n.message.content)).toEqual(['First', 'reply 1', 'Second', 'reply 2'])
    expect(back.path[3]!.siblingIds).toHaveLength(2)
  })

  test('with no session to resume (a chat from before OpenAI, a missing file), the earlier turns go as a transcript', async () => {
    const t = setup(ledger())
    const s = await t.run(newSession)
    const old = await t.run(
      Db.use((db) =>
        db.use((d) => {
          d.updateSession(s.id, { model: 'deepseek/deepseek-v4.1-flash' })
          const u = d.insertMessage({ sessionId: s.id, parentId: s.rootId, role: 'user', content: 'Find a camera guide', status: 'complete' })
          const a = d.insertMessage({ sessionId: s.id, parentId: u.id, role: 'assistant', content: `${stepLine({ tool: 'browser_search', label: 'Searched “camera”', ok: true })}\nHere is one.`, status: 'complete', model: 'deepseek/deepseek-v4.1-flash' })
          return a
        })
      )
    )
    const view = await t.run(sendTo(s, old.id, 'Thanks'))
    await t.waitForDone(1)
    expect(t.calls[0]!.options.resume).toBeUndefined()
    expect(t.calls[0]!.options.model).toBe('gpt-6.2-sol')
    expect(promptText(t.calls[0]!)).toBe('<user>\nFind a camera guide\n</user>\n---\n<assistant>\n[Used the browser: Searched “camera”]\nHere is one.\n</assistant>\n---\nThanks')

    const r = view.path[3]!.message.id
    await t.run(sendTo(s, r, 'And another'))
    await t.waitForDone(2)
    expect(t.calls[1]!.options.resume).toBe(t.calls[0]!.session)
    expect(t.calls[1]!.prompt).toEqual([{ type: 'text', text: 'And another' }])

    // Its file gone (the data folder was cleared), the next turn starts over with the transcript.
    rmSync(join(t.dir, 'sessions'), { recursive: true, force: true })
    const latest = await t.run(Chat.use((c) => c.view(s.id)))
    await t.run(sendTo(s, latest.path.at(-1)!.message.id, 'Last one'))
    await t.waitForDone(3)
    expect(t.calls[2]!.options.resume).toBeUndefined()
    expect(promptText(t.calls[2]!)).toContain('<user>\nAnd another\n</user>')
    expect(promptText(t.calls[2]!).endsWith('Last one')).toBe(true)
  })

  test('deleting a chat deletes only its unshared agent sessions', async () => {
    const t = setup(ledger())
    const s = await t.run(newSession)
    await t.run(sendTo(s, s.rootId, 'Hi'))
    await t.waitForDone(1)
    const session = t.calls[0]!.session
    expect(await t.run(Agent.use((a) => Effect.sync(() => a.hasSession(session))))).toBe(true)
    const orphans = await t.run(Db.use((db) => db.use((d) => d.deleteSession(s.id))))
    expect(orphans.agentSessions).toEqual([session])
    await t.run(Agent.use((a) => Effect.sync(() => a.forget(orphans.agentSessions))))
    expect(await t.run(Agent.use((a) => Effect.sync(() => a.hasSession(session))))).toBe(false)
  })
})

describe('stop, interrupt, continue', () => {
  test('stop aborts the query and keeps the partial reply including the unfinished line', async () => {
    let aborted = false
    const t = setup(async function* (t) {
      yield* t.text('First line\nhalf a li')
      try {
        await t.wait(new Promise(() => {}))
      } catch (e) {
        aborted = true
        throw e
      }
    })
    const s = await t.run(newSession)
    const view = await t.run(sendTo(s, s.rootId, 'Go'))
    const id = view.path[1]!.message.id
    await settle(() => t.events.some((e) => e.type === 'line'))
    await t.run(Chat.use((c) => c.stop(id)))
    await t.waitForDone(1)
    await settle(() => aborted)
    expect(aborted).toBe(true)
    expect((await t.run(Chat.use((c) => c.view(s.id)))).path[1]!.message).toMatchObject({ status: 'stopped', content: 'First line\nhalf a li' })
  })

  test('quitting mid-reply leaves it interrupted; Continue resumes its own session and completes the line', async () => {
    const dir = tempDir()
    const hang: Script = async function* (t) {
      yield* t.text('First line\nSecond ha')
      await t.wait(new Promise(() => {}))
    }
    const first = setup(hang, undefined, dir)
    const s = await first.run(newSession)
    const view = await first.run(sendTo(s, s.rootId, 'Write two lines'))
    const id = view.path[1]!.message.id
    await settle(() => first.events.some((e) => e.type === 'line'))
    await first.runtime.dispose()

    const second = setup(async function* (t) {
      yield* t.text('lf, done.\n')
      yield t.result()
    }, undefined, dir)
    const before = (await second.run(Chat.use((c) => c.view(s.id)))).path[1]!.message
    expect(before).toMatchObject({ status: 'interrupted', content: 'First line\nSecond ha' })
    const point = (await second.run(Db.use((db) => db.use((d) => d.agentPoint(id)))))!
    await second.run(Chat.use((c) => c.continue({ sessionId: s.id, assistantId: id })))
    await second.waitForDone(1)
    const call = second.calls[0]!
    expect(call.options).toMatchObject({ resume: point.session, resumeSessionAt: point.uuid })
    expect(call.options.forkSession).toBeUndefined()
    expect(promptText(call)).toContain('<cut_off>\nFirst line\nSecond ha\n</cut_off>')
    const after = (await second.run(Chat.use((c) => c.view(s.id)))).path[1]!.message
    expect(after).toMatchObject({ status: 'complete', content: 'First line\nSecond half, done.' })
  })

  test('a reply cut off before its first checkpoint is continued with the partial reply in the transcript', async () => {
    const dir = tempDir()
    const streamed = Promise.withResolvers<void>()
    const first = setup(async function* (t) {
      // Text streams, but the assistant message that would hold it never arrives.
      yield* t.text('Half a').slice(0, 2)
      streamed.resolve()
      await t.wait(new Promise(() => {}))
    }, undefined, dir)
    const s = await first.run(newSession)
    const view = await first.run(sendTo(s, s.rootId, 'Tell me'))
    const id = view.path[1]!.message.id
    await streamed.promise
    await first.runtime.dispose()

    const second = setup(async function* (t) {
      yield* t.text(' story.')
      yield t.result()
    }, undefined, dir)
    await second.run(Chat.use((c) => c.continue({ sessionId: s.id, assistantId: id })))
    await second.waitForDone(1)
    expect(second.calls[0]!.options.resume).toBeUndefined()
    expect(promptText(second.calls[0]!)).toBe(
      "<user>\nTell me\n</user>\n---\n<assistant>\nHalf a\n</assistant>\n---\nYour reply above was cut off. Continue it from exactly where it stopped: don't repeat anything you already wrote, don't start over, and don't say that you are continuing."
    )
    expect((await second.run(Chat.use((c) => c.view(s.id)))).path[1]!.message.content).toBe('Half a story.')
  })
})

describe('titles', () => {
  test('the title model names a new chat once, from its first message, with a one-off ask', async () => {
    const t = setup(
      async function* (t) {
        if (isAsk(t.call)) yield* t.text('**"Greeting the', ' assistant."**\n')
        else yield* t.text('Hello!')
        yield t.result()
      },
      { titleModel: 'gpt-6-luna', memoryModel: '' }
    )
    const s = await t.run(newSession)
    await t.run(sendTo(s, s.rootId, 'Say hello'))
    await t.waitForDone(1)
    await settle(() => t.events.some((e) => e.type === 'title'))
    expect(t.events.find((e) => e.type === 'title')).toEqual({ type: 'title', sessionId: s.id, title: 'Greeting the assistant' })
    const ask = t.calls.find(isAsk)!
    expect(ask.options).toMatchObject({ model: 'gpt-6-luna', tools: [], maxTurns: 1, persistSession: false, thinking: { type: 'disabled' }, effort: 'low' })
    expect(ask.options.mcpServers).toBeUndefined()
    expect(promptText(ask)).toBe('<message>\nSay hello\n</message>')

    const view = await t.run(Chat.use((c) => c.view(s.id)))
    await t.run(sendTo(s, view.path[1]!.message.id, 'And goodbye'))
    await t.waitForDone(2)
    expect(t.calls.filter(isAsk)).toHaveLength(1)
  })

  test('renaming a chat before its generated title arrives keeps the new name', async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => (release = r))
    let titled = false
    const t = setup(
      async function* (t) {
        if (isAsk(t.call)) {
          await t.wait(gate)
          yield* t.text('Generated title')
          titled = true
        } else yield* t.text('ok')
        yield t.result()
      },
      { titleModel: 'gpt-6-luna', memoryModel: '' }
    )
    const s = await t.run(newSession)
    const sent = await t.run(sendTo(s, s.rootId, 'Plan my week'))
    expect(sent.session.title).toBe('Plan my week')
    await t.waitForDone(1)
    await t.run(Db.use((db) => db.use((d) => d.updateSession(s.id, { title: 'Mine' }))))
    release()
    await settle(() => titled)
    await new Promise((r) => setTimeout(r, 20))
    expect((await t.run(Chat.use((c) => c.view(s.id)))).session.title).toBe('Mine')
    expect(t.events.some((e) => e.type === 'title')).toBe(false)
  })

  test('a fork keeps its title, and its first reply starts a session of its own', async () => {
    const t = setup(
      async function* (t) {
        yield* t.text(isAsk(t.call) ? 'Generated title' : 'ok')
        yield t.result()
      },
      { titleModel: 'gpt-6-luna', memoryModel: '' }
    )
    const s = await t.run(newSession)
    const first = await t.run(sendTo(s, s.rootId, 'Plan my week'))
    await t.waitForDone(1)
    await settle(() => t.events.some((e) => e.type === 'title'))
    const fork = await t.run(Db.use((db) => db.use((d) => d.forkSession(s.id, first.path[1]!.message.id))))
    expect(fork.title).toBe('Generated title (fork)')
    const forked = await t.run(Chat.use((c) => c.view(fork.id)))
    await t.run(sendTo(fork, forked.path[1]!.message.id, 'Now plan June'))
    await t.waitForDone(2)
    await new Promise((r) => setTimeout(r, 20))
    expect(t.calls.filter(isAsk)).toHaveLength(1)
    const call = t.replies()[1]!
    expect(call.options.resume).toBeUndefined()
    expect(promptText(call)).toBe('<user>\nPlan my week\n</user>\n---\n<assistant>\nok\n</assistant>\n---\nNow plan June')
  })
})

describe('memory', () => {
  test('messages about the user are read beside the reply, and later chats start with what was learned', async () => {
    const t = setup(
      async function* (t) {
        if (!isAsk(t.call)) {
          yield* t.text('ok')
          return void (yield t.result())
        }
        const prompt = promptText(t.call)
        yield* t.text(prompt.includes('Lisbon') ? '```json\n{"add": ["Lives in Lisbon"]}\n```' : '{}')
        yield t.result()
      },
      { titleModel: '', memoryModel: 'gpt-6-luna' }
    )
    const s = await t.run(newSession)
    await t.run(sendTo(s, s.rootId, 'I live in Lisbon, by the way.'))
    await t.waitForDone(1)
    await settle(() => t.events.some((e) => e.type === 'memory'))
    expect(t.events.find((e) => e.type === 'memory')).toEqual({ type: 'memory', sessionId: s.id, added: ['Lives in Lisbon.'], removed: [] })
    const ask = t.calls.find(isAsk)!
    expect(ask.options.model).toBe('gpt-6-luna')
    expect(systemOf(ask)).toContain('You keep a short profile of the user')

    const later = await t.run(newSession)
    await t.run(sendTo(later, later.rootId, 'What should I see this weekend?'))
    await t.waitForDone(2)
    expect(systemOf(t.replies().at(-1)!)).toContain('- Lives in Lisbon.')
    const reply = t.replies().at(-1)!
    expect(Object.keys(reply.options.mcpServers!)).toEqual(['memory'])
    expect(reply.options.tools).toEqual(['ToolSearch'])
    expect(systemOf(reply)).toContain(RECALL_INSTRUCTIONS)
  })

  test('failed and unreadable memory checks are reported, not swallowed', async () => {
    let n = 0
    const t = setup(
      async function* (t) {
        if (!isAsk(t.call)) {
          yield* t.text('ok')
          return void (yield t.result())
        }
        if (n++ === 0) return void (yield* t.apiError('rate_limit', 'Slow down'))
        yield* t.text('I could not find anything.')
        yield t.result()
      },
      { titleModel: '', memoryModel: 'gpt-6-luna' }
    )
    const s = await t.run(newSession)
    const lastRun = () => t.run(Chat.use((c) => c.lastMemoryRun))
    const one = await t.run(sendTo(s, s.rootId, 'My name is Ana.'))
    await settle(() => t.events.filter((e) => e.type === 'memory').length === 1)
    expect(await lastRun()).toMatchObject({ outcome: 'error', detail: "You've reached a usage or rate limit. (Slow down)" })
    await t.waitForDone(1)
    await t.run(sendTo(s, one.path[1]!.message.id, 'I work at a bakery.'))
    await settle(() => t.events.filter((e) => e.type === 'memory').length === 2)
    expect(await lastRun()).toMatchObject({ outcome: 'unreadable', detail: 'I could not find anything.' })
    await t.waitForDone(2)
  })

  test("the bot's playbook reaches its prompt when a thread starts, and stays as it was for the rest of it", async () => {
    const t = setup(
      async function* (t) {
        yield* t.text(isAsk(t.call) ? '{}' : 'ok')
        yield t.result()
      },
      { titleModel: '', memoryModel: 'gpt-6-luna' }
    )
    const lesson = (body: string) =>
      t.run(
        Db.use((db) =>
          db.use((d) => d.reconcile({ changes: [{ what: 'Added', closes: [], puts: [{ body, scope: 'bot', scopeId: 'tomo', type: 'procedure', jobId: 'j', sessionId: null }] }] }, 'Daily review'))
        )
      )
    await lesson('Never add comments to code.')
    const s = await t.run(newSession)
    const first = await t.run(sendTo(s, s.rootId, 'Write a sort function.'))
    await t.waitForDone(1)
    expect(systemOf(t.replies().at(-1)!)).toContain('Your playbook: lessons from your earlier jobs')
    expect(systemOf(t.replies().at(-1)!)).toContain('- Never add comments to code.')
    const before = systemOf(t.replies().at(-1)!)
    // A lesson learned meanwhile waits for the next thread: the system prompt (and its cache) stays the same.
    await lesson('Use tabs for indentation.')
    await t.run(sendTo(s, first.path.at(-1)!.message.id, 'And a search one.'))
    await t.waitForDone(2)
    expect(systemOf(t.replies().at(-1)!)).toBe(before)
    const next = await t.run(newSession)
    await t.run(sendTo(next, next.rootId, 'Another function.'))
    await t.waitForDone(3)
    expect(systemOf(t.replies().at(-1)!)).toContain('- Use tabs for indentation.')
  })

  test('with memory off, nothing is read or sent', async () => {
    const t = setup(reply)
    const s = await t.run(newSession)
    await t.run(sendTo(s, s.rootId, 'I live in Lisbon.'))
    await t.waitForDone(1)
    await new Promise((r) => setTimeout(r, 20))
    expect(t.calls).toHaveLength(1)
    expect(t.events.some((e) => e.type === 'memory')).toBe(false)
    expect(t.calls[0]!.options.mcpServers).toEqual({})
  })
})

describe('browser', () => {
  const browserChat = async (t: ReturnType<typeof setup>) => {
    const s = await t.run(newSession)
    await t.run(Db.use((db) => db.use((d) => d.updateBot(d.botOf(s.id).id, { modules: ['browser'] }))))
    return s
  }

  test('its tools are deferred behind ToolSearch, run through MCP, and leave steps in the reply; other tools are refused', async () => {
    const log: string[] = []
    const permissions: string[] = []
    const results: string[] = []
    const t = setup(
      async function* (t) {
        for (const [name, input] of [
          ['mcp__browser__search', { query: 'camera settings' }],
          ['mcp__browser__navigate', { url: 'shop.test' }],
          ['mcp__browser__click', { ref: 'e1' }],
          ['Bash', { command: 'ls' }]
        ] as const) {
          const out = yield* t.tool(name, input)
          permissions.push(out.permission.behavior)
          results.push(out.result?.content.map((c) => c.text).join('') ?? (out.permission.behavior === 'deny' ? out.permission.message : ''))
        }
        yield* t.text('Opened the details.')
        yield t.result({ turns: 5 })
      },
      undefined,
      undefined,
      log
    )
    const s = await browserChat(t)
    await t.run(sendTo(s, s.rootId, 'Open the camera details'))
    await t.waitForDone(1)

    const call = t.calls[0]!
    expect(call.options.tools).toEqual(['ToolSearch'])
    expect(Object.keys(call.options.mcpServers!)).toEqual(['browser', 'approval'])
    expect(call.options.mcpServers!.browser).toMatchObject({ type: 'sdk', name: 'browser' })
    expect(systemOf(call)).toContain(BROWSER_INSTRUCTIONS)

    expect(permissions).toEqual(['allow', 'allow', 'allow', 'deny'])
    expect(results[0]).toContain('Results for "camera settings"')
    expect(results[2]).toContain('[e1] button "Details"')
    expect(results[3]).toBe("Bash isn't available in this chat.")
    expect(log).toEqual(['search camera settings', 'status Opened shop.test', 'navigate shop.test', 'status Clicked “Continue”', 'click e1', 'release'])

    const message = (await t.run(Chat.use((c) => c.view(s.id)))).path[1]!.message
    expect(message.content).toBe(
      [
        stepLine({ tool: 'browser_search', label: 'Searched “camera settings”', ok: true }),
        stepLine({ tool: 'browser_navigate', label: 'Opened shop.test', ok: true }),
        stepLine({ tool: 'browser_click', label: 'Clicked “Continue”', ok: true }),
        'Opened the details.'
      ].join('\n')
    )
    expect(message.usage!.requests).toBe(5)
  })

  for (const [decision, action, detail] of [
    ['approve', 'Overwrite the published agenda', 'Events workspace, agenda.txt, replace with the December agenda'],
    ['deny', 'Install the calendar extension', 'Calendar extension version 2.0 in the current browser profile'],
    ['stop', 'Disable remote access', 'Office server, change remote access from enabled to disabled']
  ] as const) {
    test(`a browser-only approval for ${action} handles ${decision}`, async () => {
      const log: string[] = []
      const t = setup(async function* (t) {
        yield* t.tool('mcp__browser__snapshot')
        const answer = yield* t.tool(APPROVAL_TOOL, { action, detail })
        if (answer.result?.content[0]?.text === 'Approved. Go ahead.') yield* t.tool('mcp__browser__click', { ref: 'e1' })
        yield t.result()
      }, undefined, undefined, log)
      const session = await browserChat(t)
      const view = await t.run(sendTo(session, session.rootId, action))
      const messageId = view.path[1]!.message.id
      const waiting = () => t.events.findLast(e => e.type === 'computer' && e.waiting?.kind === 'approval')
      await settle(() => Boolean(waiting()))
      const event = waiting()
      const card = event?.type === 'computer' ? event.waiting! : null
      expect(card).toMatchObject({ kind: 'approval', title: action, detail, messageId, sessionId: session.id })
      expect(systemOf(t.calls[0]!)).toContain(APPROVAL_TOOL)
      expect(log).not.toContain('click e1')
      if (decision === 'stop') await t.run(Chat.use(c => c.stop(messageId)))
      else await t.run(ComputerUse.use(c => c.approve(card!.id, decision === 'approve')))
      await t.waitForDone(1)
      expect(log.filter(entry => entry === 'click e1')).toHaveLength(decision === 'approve' ? 1 : 0)
      expect(await t.run(ComputerUse.use(c => Effect.sync(c.waiting)))).toBeNull()
    })
  }

  test('a screenshot comes back as an image, a saved one goes on the reply, and a recording is saved to a file', async () => {
    const log: string[] = []
    const contents: Array<Array<{ type: string; text?: string; data?: string; mimeType?: string }>> = []
    const t = setup(
      async function* (t) {
        for (const [name, input] of [
          ['mcp__browser__screenshot', {}],
          ['mcp__browser__screenshot', { save: true }],
          ['mcp__browser__record', { action: 'start' }],
          ['mcp__browser__record', { action: 'stop' }]
        ] as const)
          contents.push((yield* t.tool(name, input)).result!.content)
        yield* t.text('Here you go.')
        yield t.result()
      },
      undefined,
      undefined,
      log
    )
    const s = await browserChat(t)
    await t.run(sendTo(s, s.rootId, 'Screenshot and record it'))
    await t.waitForDone(1)
    expect(contents[0]).toEqual([
      { type: 'text', text: expect.stringContaining('Observation: shot123') },
      { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }
    ])
    expect(contents[1]![1]!.text).toContain('Observation: shot123')
    expect(contents[1]![0]!.text).toMatch(/^Saved as screenshot-\d{6}\.png and attached to your reply\.$/)
    expect(contents[3]![0]!.text).toBe('Recording stopped after 7s and saved to C:\\Videos\\Tomo\\recording-1.webm')
    const message = (await t.run(Chat.use((c) => c.view(s.id)))).path[1]!.message
    expect(message.attachments.map((a) => a.mime)).toEqual(['image/png'])
    expect(t.events.some((e) => e.type === 'attachment')).toBe(true)
    expect(message.content).toContain(stepLine({ tool: 'browser_record', label: 'Recorded 7s of the browser', ok: true, detail: 'C:\\Videos\\Tomo\\recording-1.webm' }))
    expect(log).toContain('record stop')
  })
})

describe('computer use', () => {
  const computerChat = Effect.gen(function* () {
    const s = yield* newSession
    yield* (yield* Db).use((d) => d.updateBot(d.botOf(s.id).id, { modules: ['computer'] }))
    return s
  })
  const withComputer = (script: Script, over: Partial<Platform> = {}) => {
    const fake = fakePlatform(over)
    const overlay = fakeOverlay()
    const t = setup(script, undefined, undefined, [], { platform: fake.p, overlay: overlay.port })
    const waits = () => t.events.flatMap((e) => (e.type === 'computer' ? [e.waiting] : []))
    return { ...t, fake, overlay, waits, lastWait: () => waits().at(-1) ?? null }
  }
  const resultText = (r: { result: { content: Array<{ text?: string }> } | null }) => (r.result?.content ?? []).map((c) => c.text ?? '').join('')
  const messageOf = async (t: { run: ReturnType<typeof setup>['run'] }, sessionId: string) => (await t.run(Chat.use((c) => c.view(sessionId)))).path[1]!.message

  test("a computer reply: the mode tag, Tomo's effort, its tools behind ToolSearch, and its steps in the message", async () => {
    const t = withComputer(async function* (t) {
      yield* t.tool('mcp__computer__look_at_screen')
      yield* t.tool('mcp__computer__click', { x: 100, y: 50 })
      yield* t.tool('Glob', { pattern: '**/*.pdf' })
      yield* t.text('Done.')
      yield t.result()
    })
    const s = await t.run(computerChat)
    await t.run(sendTo(s, s.rootId, 'Click the thing'))
    await t.waitForDone(1)

    const call = t.calls[0]!
    expect(call.prompt).toEqual([{ type: 'text', text: '[mode: do] Click the thing' }])
    expect(call.options.effort).toBe('low')
    expect(call.options.tools).toEqual(['ToolSearch', 'Read', 'Glob', 'Grep', 'WebSearch', 'Bash'])
    expect(Object.keys(call.options.mcpServers ?? {})).toEqual(['computer'])
    expect(systemOf(call)).toContain('# Computer use')
    expect(systemOf(call)).not.toContain(BROWSER_AND_COMPUTER_NOTE)
    // 1024x576 of a 2048x1152 screen: the click lands at twice the pixels.
    expect(t.fake.calls).toContain('click 200,100')
    const message = await messageOf(t, s.id)
    expect(message.status).toBe('complete')
    expect(message.content).toBe(
      [
        stepLine({ tool: 'computer_click', label: 'Click', ok: true, detail: '100, 50' }),
        stepLine({ tool: 'Glob', label: 'Search files', ok: true, detail: '**/*.pdf' }),
        'Done.'
      ].join('\n')
    )
    // Content protection is on only while a screenshot is taken; the Stop shortcut for the reply.
    expect(t.overlay.protect.length).toBeGreaterThan(0)
    expect(t.overlay.protect).toEqual(t.overlay.protect.map((_, i) => i % 2 === 0))
    expect(t.overlay.stopKey).toEqual([true, false])
  })

  test('with the browser on too, the prompt says which to use for what', async () => {
    const t = withComputer(reply)
    const s = await t.run(computerChat)
    await t.run(Db.use((db) => db.use((d) => d.updateBot(d.botOf(s.id).id, { modules: ['browser', 'computer'] }))))
    await t.run(sendTo(s, s.rootId, 'Hi'))
    await t.waitForDone(1)
    expect(Object.keys(t.calls[0]!.options.mcpServers ?? {}).sort()).toEqual(['browser', 'computer'])
    expect(systemOf(t.calls[0]!)).toContain(BROWSER_AND_COMPUTER_NOTE)
  })

  test('without a platform (Linux) a computer chat replies without computer use', async () => {
    const t = setup(reply)
    const s = await t.run(computerChat)
    await t.run(sendTo(s, s.rootId, 'Hi'))
    await t.waitForDone(1)
    expect(t.calls[0]!.prompt).toEqual([{ type: 'text', text: 'Hi' }])
    expect(t.calls[0]!.options.tools).toEqual([])
  })

  test('an approval waits in its chat, is answered through the API, and Stop resolves the next one as denied', async () => {
    const results: string[] = []
    const t = withComputer(async function* (t) {
      results.push(resultText(yield* t.tool('mcp__computer__ask_approval', { action: 'Delete 3 files', detail: 'a.txt, b.txt, c.txt' })))
      const signal = new AbortController().signal
      const answer = await t.call.options.canUseTool!('Bash', { command: 'del report.txt' }, { signal, toolUseID: 'toolu_bash' } as never)
      results.push(answer?.behavior === 'deny' ? answer.message : 'allowed')
      yield* t.text('Deleted.')
      yield t.result()
    })
    const s = await t.run(computerChat)
    const view = await t.run(sendTo(s, s.rootId, 'Clean up and send it'))
    const id = view.path[1]!.message.id
    await settle(() => t.lastWait()?.kind === 'approval')
    const first = t.lastWait()!
    expect(first).toMatchObject({ kind: 'approval', title: 'Delete 3 files', detail: 'a.txt, b.txt, c.txt', sessionId: s.id, messageId: id })
    expect(await t.run(ComputerUse.use((c) => Effect.sync(c.waiting)))).toEqual(first)
    await t.run(ComputerUse.use((c) => c.approve(first.id, true)))
    await settle(() => t.lastWait()?.kind === 'approval' && t.lastWait()!.id !== first.id)

    await t.run(Chat.use((c) => c.stop(id)))
    await t.waitForDone(1)
    await settle(() => results.length === 2)
    expect(results).toEqual(['Approved. Go ahead.', 'The user denied this.'])
    expect(t.waits().at(-2)).toMatchObject({ kind: 'approval', title: 'Run a command on your computer', detail: 'del report.txt' })
    expect(t.lastWait()).toBeNull()
    const message = await messageOf(t, s.id)
    expect(message.status).toBe('stopped')
    expect(message.content).toBe(stepLine({ tool: 'computer_ask_approval', label: 'Approval', ok: true, detail: 'Delete 3 files' }))
  })

  test("Show me: a step ends with the overlay's Done or a typed message, and acting is refused", async () => {
    const results: string[] = []
    let denied = ''
    const t = withComputer(async function* (t) {
      yield* t.tool('mcp__computer__look_at_screen')
      const click = yield* t.tool('mcp__computer__click', { x: 1, y: 1 })
      denied = click.permission.behavior === 'deny' ? click.permission.message : ''
      results.push(resultText(yield* t.tool('mcp__computer__teach_step', { instruction: 'Click Display', step: 1, total: 3, x: 100, y: 100 })))
      results.push(resultText(yield* t.tool('mcp__computer__teach_step', { instruction: 'Click Night light', step: 2, total: 3, x: 100, y: 200 })))
      results.push(resultText(yield* t.tool('mcp__computer__teach_step', { instruction: 'Turn it on', step: 3, total: 3, x: 100, y: 300 })))
      yield* t.text('That was it.')
      yield t.result()
    })
    const s = await t.run(computerChat)
    const view = await t.run(sendTo(s, s.rootId, 'Show me how to turn on night light'))
    const id = view.path[1]!.message.id
    const atStep = (n: number) => () => {
      const w = t.lastWait()
      return w?.kind === 'teach' && w.step === n
    }
    await settle(atStep(1))
    expect(t.calls[0]!.prompt).toEqual([{ type: 'text', text: '[mode: teach] Show me how to turn on night light' }])
    expect(t.lastWait()).toMatchObject({ kind: 'teach', instruction: 'Click Display', step: 1, total: 3, sessionId: s.id, messageId: id })
    expect(t.overlay.last().teach?.instruction).toBe('Click Display')
    t.overlay.press('done')
    await settle(atStep(2))
    const snapshot = () => t.run(Chat.use((c) => Effect.sync(c.computerSnapshot)))
    const second = t.lastWait()!
    expect(await snapshot()).toMatchObject({
      waiting: second, runs: [{ sessionId: s.id, messageId: id, mode: 'teach', doing: { label: 'Step 2 of 3' } }]
    })
    const reply = (step: string, text: string, sessionId = s.id) =>
      Chat.use((c) => c.answerLesson({ id: step, sessionId, messageId: id, kind: 'said', text }))
    expect((await t.run(Effect.flip(reply(second.id, 'done', 'elsewhere')))).message).toContain('step has ended')
    await t.run(reply(second.id, "There's no Night light in my menu"))
    await settle(atStep(3))
    expect((await t.run(Effect.flip(reply(second.id, 'done')))).message).toContain('step has ended')
    await t.run(reply(t.lastWait()!.id, 'done'))
    await t.waitForDone(1)

    expect(await snapshot()).toMatchObject({ waiting: null, runs: [] })
    expect(denied).toContain('The user wants to learn this')
    expect(results[0]).toContain('The user did it.')
    expect(results[0]).toContain('Screenshot 1024x576px')
    expect(results[1]).toBe(`The user said: "There's no Night light in my menu"`)
    expect(results[2]).toContain('Screenshot 1024x576px')
    expect(t.replies()).toHaveLength(1)
    const after = await t.run(Chat.use((c) => c.view(s.id)))
    expect(after.path).toHaveLength(2)
    expect(after.path[1]!.message.content).toBe(
      [
        stepLine({ tool: 'computer_teach_step', label: 'Step 1 of 3', ok: true, detail: 'Click Display' }),
        stepLine({ tool: 'computer_teach_step', label: 'Step 2 of 3', ok: true, detail: "Click Night light · You said “There's no Night light in my menu”" }),
        stepLine({ tool: 'computer_teach_step', label: 'Step 3 of 3', ok: true, detail: 'Turn it on' }),
        'That was it.'
      ].join('\n')
    )
    expect(t.overlay.last().teach).toBeNull()
  })

  test('a stop targets the exact lesson while an independent chat can still finish', async () => {
    const gate = Promise.withResolvers<void>()
    const t = withComputer(async function* (t) {
      if (t.call.prompt.at(-1)?.text?.startsWith('[mode: teach]')) {
        yield* t.tool('mcp__computer__look_at_screen')
        yield* t.tool('mcp__computer__teach_step', { instruction: 'Click Display', step: 1, total: 2, x: 100, y: 100 })
      } else {
        await gate.promise
      }
      yield* t.text('Finished.')
      yield t.result()
    })
    const s = await t.run(computerChat)
    const other = await t.run(computerChat)
    const view = await t.run(Chat.use((c) => c.send({ sessionId: s.id, parentId: s.rootId, text: 'Écran', attachmentIds: [], requestedMode: 'teach' })))
    expect(view.path[0]!.message.requestedMode).toBe('teach')
    await settle(() => t.lastWait()?.kind === 'teach')
    const target = t.lastWait()!
    await t.run(sendTo(other, other.rootId, 'Choose'))
    await settle(() => t.replies().length === 2)
    expect(t.lastWait()).toEqual(target)
    await t.run(Chat.use((c) => c.answerLesson({ kind: 'stop', id: target.id, messageId: target.messageId, sessionId: s.id })))
    await t.waitForDone(1)
    expect((await messageOf(t, s.id)).status).toBe('stopped')
    expect(t.overlay.last().teach).toBeNull()
    expect((await messageOf(t, other.id)).status).toBe('streaming')
    gate.resolve()
    await t.waitForDone(2)
    expect((await messageOf(t, other.id)).status).toBe('complete')
  })

  test('each message picks the mode: "show me how" teaches, "just do it" mid-step hands over, a follow-up keeps the mode', async () => {
    let click = ''
    const t = withComputer(async function* (t) {
      if (t.call.prompt.some((b) => b.text?.includes('Show me how'))) {
        yield* t.tool('mcp__computer__look_at_screen')
        yield* t.tool('mcp__computer__teach_step', { instruction: 'Click Display', step: 1, total: 2, x: 100, y: 100 })
        const p = (yield* t.tool('mcp__computer__click', { x: 1, y: 1 })).permission
        click = p.behavior === 'deny' ? p.message : p.behavior
      }
      yield* t.text('Ok.')
      yield t.result()
    })
    const s = await t.run(computerChat)
    const lastId = async () => (await t.run(Chat.use((c) => c.view(s.id)))).path.at(-1)!.message.id
    const tagOf = (n: number) => t.calls[n]!.prompt.at(-1)!.text!.match(/^\[mode: (\w+)\]/)?.[1]
    const modeSaved = async () => (await t.run(Chat.use((c) => c.view(s.id)))).session.computerMode

    await t.run(sendTo(s, s.rootId, 'Show me how to turn on dark mode'))
    await settle(() => t.lastWait()?.kind === 'teach')
    expect(tagOf(0)).toBe('teach')
    const w = t.lastWait()!
    await t.run(Chat.use((c) => c.answerLesson({ id: w.id, sessionId: s.id, messageId: w.messageId, kind: 'said', text: 'Just do it for me' })))
    await t.waitForDone(1)
    expect(click).toBe('allow')
    expect(await modeSaved()).toBe('do')

    const asks: Array<[string, string]> = [
      ['How do I change the wallpaper?', 'teach'],
      ['ok, next', 'teach'],
      ['Draw me a cat in Excalidraw', 'do'],
      ['What did you draw?', 'do']
    ]
    for (const [i, [text, mode]] of asks.entries()) {
      await t.run(sendTo(s, await lastId(), text))
      await t.waitForDone(i + 2)
      expect([text, tagOf(i + 1)]).toEqual([text, mode])
    }
  })

  test('the reply shows its mode and the tool under way; switching to do mid-step hands the step over, as "Do it for me" does', async () => {
    const results: string[] = []
    let click = ''
    const t = withComputer(async function* (t) {
      yield* t.tool('mcp__computer__look_at_screen')
      results.push(resultText(yield* t.tool('mcp__computer__teach_step', { instruction: 'Click Display', step: 1, total: 2, x: 100, y: 100 })))
      results.push(resultText(yield* t.tool('mcp__computer__teach_step', { instruction: 'Click Scale', step: 2, total: 2, x: 100, y: 200 })))
      const p = (yield* t.tool('mcp__computer__click', { x: 1, y: 1 })).permission
      click = p.behavior === 'deny' ? p.message : p.behavior
      yield* t.text('Done.')
      yield t.result()
    })
    const s = await t.run(computerChat)
    const view = await t.run(sendTo(s, s.rootId, 'Show me how to change the scale'))
    const id = view.path[1]!.message.id
    const modes = () => t.events.flatMap((e) => (e.type === 'computerMode' ? [e.mode] : []))
    const doings = () => t.events.flatMap((e) => (e.type === 'computerDoing' && e.messageId === id ? [e.doing?.label ?? null] : []))
    await settle(() => t.lastWait()?.kind === 'teach')
    expect(modes()).toEqual(['teach'])
    t.overlay.press('cant_find')
    await settle(() => { const w = t.lastWait(); return w?.kind === 'teach' && w.step === 2 })
    // The approval takes visual priority. Switching still releases this lesson and leaves the other request alone.
    const pending = t.run(ComputerUse.use((c) => c.ask({ sessionId: 'other', messageId: 'another' }, 'Permission', 'Check')))
    await settle(() => t.lastWait()?.kind === 'approval')
    const approval = t.lastWait()!
    await t.run(Chat.use((c) => c.setComputerMode({ sessionId: s.id, messageId: id, mode: 'do' })))
    expect(await t.run(ComputerUse.use((c) => Effect.sync(c.teachWait)))).toBeNull()
    expect(t.lastWait()).toEqual(approval)
    await t.run(ComputerUse.use((c) => c.approve(approval.id, false)))
    await pending
    await t.waitForDone(1)
    expect(modes()).toEqual(['teach', 'do'])
    expect(results[0]).toContain("The user pressed \"Can't find it\"")
    expect(results[1]).toContain('the mode is do from now on')
    expect(click).toBe('allow')
    expect((await t.run(Chat.use((c) => c.view(s.id)))).session.computerMode).toBe('do')
    expect(doings()).toEqual([
      'Planning the next step', 'Looking at the screen', 'Planning the next step',
      'Step 1 of 2', 'Checking the screen', 'Planning the next step',
      'Step 2 of 2', 'Checking the screen', 'Planning the next step',
      'Click', 'Waiting for the app', 'Checking the screen', 'Planning the next step', 'Writing a reply', null
    ])
    const content = (await messageOf(t, s.id)).content
    expect(content).toContain(stepLine({ tool: 'computer_teach_step', label: 'Step 1 of 2', ok: true, detail: "Click Display · Couldn't find it" }))
    expect(content).toContain(stepLine({ tool: 'computer_teach_step', label: 'Step 2 of 2', ok: true, detail: 'Click Scale · Handed over' }))
  })

  test('Stop cuts off typing in progress, and the next reply may act again', async () => {
    const t = withComputer(async function* (t) {
      if (t.call.prompt.some((b) => b.text?.includes('again'))) {
        yield* t.tool('mcp__computer__press_keys', { combo: 'ctrl+s' })
        yield* t.text('Saved.')
        yield t.result()
        return
      }
      yield* t.tool('mcp__computer__type_text', { text: 'x'.repeat(400) })
      yield* t.text('Typed.')
      yield t.result()
    })
    const s = await t.run(computerChat)
    const view = await t.run(sendTo(s, s.rootId, 'Type a lot'))
    const id = view.path[1]!.message.id
    await settle(() => t.fake.calls.some((c) => c.startsWith('type ')))
    await t.run(Chat.use((c) => c.stop(id)))
    await t.waitForDone(1)
    await new Promise((r) => setTimeout(r, 300))
    // 400 characters go in 25 chunks of about 64 ms. Stop lands after the first one or two (this
    // fake can't cut off the chunk in flight; the Windows host can).
    expect(t.fake.calls.filter((c) => c.startsWith('type ')).length).toBeLessThan(4)
    expect((await messageOf(t, s.id)).status).toBe('stopped')

    await t.run(sendTo(s, id, 'Save it again'))
    await t.waitForDone(2)
    expect(t.fake.calls).toContain('keys ctrl+s')
  })

  test('the Stop shortcut stops the computer reply as the chat Stop would', async () => {
    const t = withComputer(async function* (t) {
      yield* t.tool('mcp__computer__ask_approval', { action: 'Buy it', detail: '$20' })
      yield* t.text('Bought.')
      yield t.result()
    })
    const s = await t.run(computerChat)
    await t.run(sendTo(s, s.rootId, 'Buy it'))
    await settle(() => t.lastWait()?.kind === 'approval')
    t.overlay.pressStopKey()
    await t.waitForDone(1)
    expect(t.lastWait()).toBeNull()
    expect((await messageOf(t, s.id)).status).toBe('stopped')
    expect(t.overlay.stopKey).toEqual([true, false])
  })
})

describe('stuck replies', () => {
  test('a reply looping on the same browser call is paused with why, kept, recorded, and Continue resumes it with the reason', async () => {
    let looped = 0
    const t = setup(async function* (t) {
      const last = t.call.prompt.at(-1)?.text ?? ''
      if (last.includes('cut off')) {
        yield* t.text('Tried another way: done.')
        return void (yield t.result())
      }
      yield* t.text('Looking at the page.')
      for (;;) {
        looped++
        yield* t.tool('mcp__browser__snapshot')
      }
    })
    const s = await t.run(newSession)
    await t.run(Db.use((db) => db.use((d) => d.updateBot(d.botOf(s.id).id, { modules: ['browser'] }))))
    const view = await t.run(sendTo(s, s.rootId, 'Find the camera settings'))
    const id = view.path[1]!.message.id
    await t.waitForDone(1)
    expect(looped).toBe(4)
    const paused = (await t.run(Chat.use((c) => c.view(s.id)))).path[1]!.message
    expect(paused).toMatchObject({ status: 'paused', error: 'It made the same snapshot call 4 times in a row and got the same result each time.' })
    expect(paused.content.startsWith('Looking at the page.')).toBe(true)
    expect(t.events.find((e) => e.type === 'done')).toMatchObject({ status: 'paused' })
    const recorded = await t.run(Db.use((db) => db.use((d) => d.stuckPauses())))
    expect(recorded).toMatchObject([{ sessionId: s.id, messageId: id, signal: 'same_result', step: 5, resumedAt: null }])

    const point = (await t.run(Db.use((db) => db.use((d) => d.agentPoint(id)))))!
    await t.run(Chat.use((c) => c.continue({ sessionId: s.id, assistantId: id })))
    await t.waitForDone(2)
    const call = t.replies()[1]!
    expect(call.options).toMatchObject({ resume: point.session, resumeSessionAt: point.uuid })
    expect(promptText(call)).toContain('You were paused because you seemed stuck: It made the same snapshot call 4 times in a row')
    expect(promptText(call).endsWith("don't say that you are continuing.")).toBe(true)
    const done = (await t.run(Chat.use((c) => c.view(s.id)))).path[1]!.message
    expect(done).toMatchObject({ status: 'complete', error: null })
    expect(done.content.endsWith('Tried another way: done.')).toBe(true)
    const [resumed] = await t.run(Db.use((db) => db.use((d) => d.stuckPauses())))
    expect(resumed!.resumedAt).not.toBeNull()
  })

  test('progress notes (in the job) and pauses survive a restart in chat.db', async () => {
    const dir = tempDir()
    const first = setup(reply, undefined, dir)
    const { job, thread: s } = await first.run(Db.use((db) => db.use((d) => d.createJob({ title: 'Job', botId: d.primaryBot().id }))))
    await first.run(
      Db.use((db) =>
        db.use((d) => {
          d.addProgressNote(job.id, { sessionId: s.id, messageId: 'm', step: 30, done: 'a', left: 'b', closer: 'closer', verdict: 'progressing', confidence: 0.9, createdAt: 1 })
          d.addProgressNote(job.id, { sessionId: s.id, messageId: 'm', step: 45, done: 'c', left: 'd', closer: 'same', verdict: 'unclear', confidence: 0.5, createdAt: 2 })
          d.recordPause({ sessionId: s.id, messageId: 'm', signal: 'alternating', reason: 'r', step: 9 }, 3)
        })
      )
    )
    await first.runtime.dispose()
    const second = setup(reply, undefined, dir)
    const [notes, pauses] = await second.run(Db.use((db) => db.use((d) => [d.progressNotes(job.id, s.id, 1), d.stuckPauses()] as const)))
    expect(notes.map((n) => [n.step, n.done, n.left, n.closer, n.verdict, n.confidence])).toEqual([[45, 'c', 'd', 'same', 'unclear', 0.5]])
    expect(pauses).toMatchObject([{ signal: 'alternating', step: 9, createdAt: 3, resumedAt: null }])
  })
})

describe('rules', () => {
  const chatWith = (modules: Array<'browser' | 'computer'>, rules: Record<string, string>) =>
    Effect.gen(function* () {
      const s = yield* newSession
      yield* (yield* Db).use((d) => d.updateBot(d.botOf(s.id).id, { modules, rules: rules as never }))
      return s
    })
  const textOf = (r: { permission: { behavior: string; message?: string }; result: { content: Array<{ text?: string }> } | null }) =>
    r.permission.behavior === 'deny' ? `denied: ${r.permission.message}` : (r.result?.content ?? []).map((c) => c.text ?? '').join('').slice(0, 30)
  const waitsOf = (t: ReturnType<typeof setup>) => t.events.flatMap((e) => (e.type === 'computer' ? [e.waiting] : []))

  test('switching to Show me revokes an outstanding browser action and blocks scripts', async () => {
    const log: string[] = []
    const out: string[] = []
    const t = setup(async function* (t) {
      out.push(textOf(yield* t.tool('mcp__browser__click', { ref: 'e1' })))
      out.push(textOf(yield* t.tool('mcp__browser__evaluate', { code: 'return true' })))
      yield* t.text('Your turn.')
      yield t.result()
    }, undefined, undefined, log, { platform: fakePlatform().p, overlay: fakeOverlay().port })
    const s = await t.run(chatWith(['browser', 'computer'], { 'browser.act': 'ask', 'browser.script': 'allow' }))
    await t.run(sendTo(s, s.rootId, 'Click the button'))
    await settle(() => waitsOf(t).at(-1)?.kind === 'approval')
    const card = waitsOf(t).at(-1)!
    await t.run(Chat.use((c) => c.setComputerMode({ sessionId: s.id, messageId: card.messageId, mode: 'teach' })))
    await t.run(ComputerUse.use((c) => c.approve(card.id, true)))
    await t.waitForDone(1)
    expect(out).toEqual([expect.stringContaining('denied: In Show me'), expect.stringContaining('denied: In Show me')])
    expect(log.some((l) => l.startsWith('click') || l.startsWith('evaluate'))).toBe(false)
  })

  test('a blocked tool is refused in the reply with why, and never runs; the rest of the module still works', async () => {
    const out: string[] = []
    const log: string[] = []
    const t = setup(
      async function* (t) {
        out.push(textOf(yield* t.tool('mcp__browser__click', { ref: 'e1' })))
        out.push(textOf(yield* t.tool('mcp__browser__navigate', { url: 'http://shop.test/' })))
        yield* t.text('Could not click.')
        yield t.result()
      },
      undefined,
      undefined,
      log
    )
    const s = await t.run(chatWith(['browser'], { 'browser.act': 'block' }))
    await t.run(sendTo(s, s.rootId, 'Buy it'))
    await t.waitForDone(1)
    expect(out[0]).toContain('denied: ')
    expect(out[0]).toContain('block')
    expect(out[0]).toContain('Settings › Bots')
    expect(out[1]).not.toContain('denied')
    expect(log.some((l) => l.startsWith('click'))).toBe(false)
    expect(log).toContain('navigate http://shop.test/')
    expect(waitsOf(t).filter(Boolean)).toEqual([])
    const message = (await t.run(Chat.use((c) => c.view(s.id)))).path[1]!.message
    expect(message.status).toBe('complete')
  })

  test('an ask tool waits on the approval card in its chat: approved it runs, denied it does not', async () => {
    const out: string[] = []
    const log: string[] = []
    const t = setup(
      async function* (t) {
        out.push(textOf(yield* t.tool('mcp__browser__click', { ref: 'e1' })))
        out.push(textOf(yield* t.tool('mcp__browser__type', { ref: 'e2', text: 'hello' })))
        yield* t.text('Done.')
        yield t.result()
      },
      undefined,
      undefined,
      log
    )
    const s = await t.run(chatWith(['browser'], { 'browser.act': 'ask' }))
    const view = await t.run(sendTo(s, s.rootId, 'Buy it'))
    const id = view.path[1]!.message.id
    await settle(() => waitsOf(t).at(-1)?.kind === 'approval')
    const first = waitsOf(t).at(-1)!
    expect(first).toMatchObject({ kind: 'approval', title: 'Act on a web page', detail: 'e1', sessionId: s.id, messageId: id })
    expect(log.some((l) => l.startsWith('click'))).toBe(false)
    await t.run(ComputerUse.use((c) => c.approve(first.id, true)))
    await settle(() => waitsOf(t).at(-1)?.kind === 'approval' && waitsOf(t).at(-1)!.id !== first.id)
    const second = waitsOf(t).at(-1)!
    expect(second).toMatchObject({ title: 'Act on a web page', detail: 'Type [text hidden] into e2' })
    await t.run(ComputerUse.use((c) => c.approve(second.id, false)))
    await t.waitForDone(1)
    expect(log).toContain('click e1')
    expect(log.some((l) => l.startsWith('type'))).toBe(false)
    expect(out[1]).toBe('denied: The user denied this.')
  })

  test("computer use follows the bot's rules, and irreversible commands ask even when other commands are allowed", async () => {
    const out: string[] = []
    const fake = fakePlatform()
    const t = setup(
      async function* (t) {
        const signal = new AbortController().signal
        const ask = (name: string, input: Record<string, unknown>) => t.call.options.canUseTool!(name, input, { signal, toolUseID: `toolu_${name}` } as never)
        out.push(((await ask('Bash', { command: 'npm install' })) as { behavior: string }).behavior)
        out.push(((await ask('Write', { file_path: 'C:\notes.txt', content: 'x' })) as { behavior: string }).behavior)
        out.push(((await ask('Bash', { command: 'rm -rf build' })) as { behavior: string }).behavior)
        yield* t.text('Done.')
        yield t.result()
      },
      undefined,
      undefined,
      [],
      { platform: fake.p, overlay: fakeOverlay().port }
    )
    const s = await t.run(chatWith(['computer'], { 'shell.run': 'allow', 'files.write': 'block', 'shell.irreversible': 'allow' }))
    await t.run(sendTo(s, s.rootId, 'Set it up'))
    await settle(() => waitsOf(t).at(-1)?.kind === 'approval')
    expect(out).toEqual(['allow', 'deny'])
    expect(waitsOf(t).at(-1)).toMatchObject({ kind: 'approval', title: 'Run a command on your computer', detail: 'rm -rf build' })
    await t.run(ComputerUse.use((c) => c.approve(waitsOf(t).at(-1)!.id, true)))
    await t.waitForDone(1)
    expect(out).toEqual(['allow', 'deny', 'allow'])
    // The bot's stored rules never say allow for a locked rule.
    const bot = await t.run(Db.use((db) => db.use((d) => d.botOf(s.id))))
    expect(bot.rules).toEqual({ 'shell.run': 'allow', 'files.write': 'block', 'shell.irreversible': 'ask' })
  })

  test('two chats asking at once each get their turn on the card, rather than denying each other', async () => {
    const out: string[] = []
    const t = setup(async function* (t) {
      out.push(textOf(yield* t.tool('mcp__browser__click', { ref: 'e1' })))
      yield* t.text('Done.')
      yield t.result()
    })
    const a = await t.run(chatWith(['browser'], { 'browser.act': 'ask' }))
    const b = await t.run(newSession)
    await t.run(sendTo(a, a.rootId, 'One'))
    await settle(() => waitsOf(t).at(-1)?.kind === 'approval')
    await t.run(sendTo(b, b.rootId, 'Two'))
    await new Promise((r) => setTimeout(r, 50))
    const first = waitsOf(t).at(-1)!
    expect(first.sessionId).toBe(a.id)
    await t.run(ComputerUse.use((c) => c.approve(first.id, true)))
    await settle(() => waitsOf(t).at(-1)?.kind === 'approval' && waitsOf(t).at(-1)!.sessionId === b.id)
    await t.run(ComputerUse.use((c) => c.approve(waitsOf(t).at(-1)!.id, true)))
    await t.waitForDone(2)
    expect(out.filter((o) => o.startsWith('denied'))).toEqual([])
  })
})

describe('sessions that went missing or were left behind', () => {
  test('a session that lacks the checkpoint it was to resume at is planned without, once: the reply runs from the transcript', async () => {
    let n = 0
    const script: Script = async function* (t) {
      n++
      if (t.call.options.resume) throw Object.assign(new Error(`No message ${t.call.options.resumeSessionAt} in the session to resume from.`), { code: 'no_checkpoint' })
      yield* t.text(`reply ${n}`)
      yield t.result()
    }
    const t = setup(script)
    const s = await t.run(newSession)
    const one = await t.run(sendTo(s, s.rootId, 'First'))
    await t.waitForDone(1)
    await t.run(sendTo(s, one.path[1]!.message.id, 'Second'))
    await t.waitForDone(2)
    const calls = t.replies()
    expect(calls).toHaveLength(3)
    expect(calls[1]!.options.resume).toBe(calls[0]!.session)
    expect(calls[2]!.options.resume).toBeUndefined()
    expect(promptText(calls[2]!)).toContain('<user>\nFirst\n</user>')
    expect(promptText(calls[2]!)).toContain('Second')
    const view = await t.run(Chat.use((c) => c.view(s.id)))
    expect(view.path[3]!.message).toMatchObject({ status: 'complete', content: 'reply 3' })
  })

  test("a reply that ended before its first checkpoint, run again in another session, leaves no file behind", async () => {
    let n = 0
    const script: Script = async function* (t) {
      n++
      if (n === 1) throw new Error('API Error: 400 refused')
      yield* t.text('ok')
      yield t.result()
    }
    const t = setup(script)
    const s = await t.run(newSession)
    const one = await t.run(sendTo(s, s.rootId, 'Hi'))
    await t.waitForDone(1)
    const first = t.replies()[0]!.session
    const file = (id: string) => join(t.dir, 'sessions', `${id}.jsonl`)
    expect(existsSync(file(first))).toBe(true)
    await t.run(Chat.use((c) => c.continue({ sessionId: s.id, assistantId: one.path[1]!.message.id })))
    await t.waitForDone(2)
    const second = t.replies()[1]!.session
    expect(second).not.toBe(first)
    expect(existsSync(file(first))).toBe(false)
    expect(existsSync(file(second))).toBe(true)
  })
})

describe('suggested next messages', () => {
  test('a suggestion arrives after completion, leaving the two saved messages unchanged', async () => {
    const t = setup(async function* (turn) {
      turn.call.options.onPromptSample?.(async () => ({ model: 'gpt-6-luna', text: '  Show me an example.  ', cost: 0 }))
      yield* reply(turn)
    })
    const s = await t.run(newSession)
    await t.run(sendTo(s, s.rootId, 'Explain this.'))
    await settle(() => t.events.some(e => e.type === 'promptSuggestion'))
    const view = await t.run(Chat.use(c => c.view(s.id)))
    expect(view.path.map(n => n.message.content)).toEqual(['Explain this.', 'ok'])
    expect(t.events.filter(e => e.type === 'done' || e.type === 'promptSuggestion').map(e => e.type)).toEqual(['done', 'promptSuggestion'])
    expect(t.events.find(e => e.type === 'promptSuggestion')).toMatchObject({
      sessionId: s.id, messageId: view.path.at(-1)!.message.id, text: 'Show me an example.'
    })
  })

  test('disabled chats never request a sample', async () => {
    const t = setup(reply, { promptSuggestionsEnabled: false, memoryModel: '', titleModel: '' })
    const s = await t.run(newSession)
    await t.run(sendTo(s, s.rootId, 'Explain this.'))
    await t.waitForDone(1)
    expect(t.replies()[0]!.options.onPromptSample).toBeUndefined()
  })

  for (const change of ['new turn', 'disable']) {
    test('a pending sample is cancelled on ' + change, async () => {
      const ready = Promise.withResolvers<AbortSignal>()
      const waiting = Promise.withResolvers<{ text: string; model: string; cost: number }>()
      const t = setup(async function* (turn) {
        if (promptText(turn.call).includes('First')) turn.call.options.onPromptSample?.(signal => {
          ready.resolve(signal)
          return waiting.promise
        })
        yield* reply(turn)
      })
      const s = await t.run(newSession)
      const view = await t.run(sendTo(s, s.rootId, 'First'))
      const signal = await ready.promise
      if (change === 'new turn') {
        await t.run(sendTo(s, view.path.at(-1)!.message.id, 'Second'))
        await t.waitForDone(2)
      } else await t.run(Chat.use(c => c.suggestions.clear))
      expect(signal.aborted).toBe(true)
      waiting.resolve({ text: 'Late suggestion', model: 'gpt-6-luna', cost: 0 })
      await Bun.sleep(0)
      expect(t.events.some(e => e.type === 'promptSuggestion')).toBe(false)
    })
  }

  test('noisy predictions and failures leave a successful reply alone', async () => {
    for (const text of ['...', 'Repeat', 'one\ntwo', '{{secret:token}}', 'word '.repeat(20), null]) {
      const t = setup(async function* (turn) {
        turn.call.options.onPromptSample?.(async () => {
          if (text === null) throw Error('private provider details')
          return { text, model: 'gpt-6-luna', cost: 0 }
        })
        yield* reply(turn)
      })
      const s = await t.run(newSession)
      await t.run(sendTo(s, s.rootId, 'Repeat'))
      await t.waitForDone(1)
      await Bun.sleep(5)
      expect(t.events.find(e => e.type === 'done')).toMatchObject({ status: 'complete' })
      expect(t.events.some(e => e.type === 'promptSuggestion')).toBe(false)
    }
  })
})
