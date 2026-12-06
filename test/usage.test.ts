import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect, Layer, ManagedRuntime } from 'effect'
import type { StreamEvent } from '../src/shared/types'
import type { UsageEvent } from '../src/shared/usage'
import { formatMoney, jobUsageLine, limitName, whenPhrase } from '../src/shared/usage'
import { AppPaths } from '../src/main/services/AppPaths'
import { Attachments } from '../src/main/services/Attachments'
import { Broadcaster, Chat } from '../src/main/services/Chat'
import { Db } from '../src/main/services/Db'
import { Browser } from '../src/main/services/Browser'
import { SettingsStore } from '../src/main/services/SettingsStore'
import { Agent } from '../src/main/agent/driver'
import { ComputerUse, noOverlay } from '../src/main/computer'
import { Usage } from '../src/main/usage/Usage'
import { signalFrom } from '../src/main/usage/sdk'
import {
  MIN_PAUSE_MS,
  RESUME_MARGIN_MS,
  UNKNOWN_RESET_PAUSE_MS,
  costRanges,
  onTimer,
  type PauseTiming,
  resumeAt,
  shouldPause
} from '../src/main/usage/decide'
import { type Script, fakeQuery } from './fakeQuery'

const H = 3_600_000
const T0 = Date.UTC(2026, 10, 20, 9, 0, 0)

describe('pause and resume decisions', () => {
  const now = T0
  const rejected = { status: 'rejected' as const, window: 'five_hour', percent: 100, resetsAt: now + 2 * H, usingOverage: false, overageStatus: null, at: now }

  test('a reply pauses on a limit extra usage did not cover', () => {
    expect(shouldPause(rejected)).toBe(true)
    expect(shouldPause({ ...rejected, usingOverage: true })).toBe(false)
    expect(shouldPause({ ...rejected, status: 'allowed_warning' })).toBe(false)
    expect(shouldPause(null)).toBe(false)
  })

  test('it continues just after the reset, never at once', () => {
    expect(resumeAt(rejected, now)).toBe(now + 2 * H + RESUME_MARGIN_MS)
    expect(resumeAt({ ...rejected, resetsAt: now - 5000 }, now)).toBe(now + MIN_PAUSE_MS)
    expect(resumeAt({ ...rejected, resetsAt: null }, now)).toBe(now + UNKNOWN_RESET_PAUSE_MS)
    expect(resumeAt(null, now)).toBe(now + UNKNOWN_RESET_PAUSE_MS)
    expect(resumeAt({ ...rejected, resetsAt: now + 100 }, now, { marginMs: 0, minPauseMs: 0, unknownResetMs: 0 })).toBe(now + 100)
  })

  test('a timer resumes, waits on, or finds the pause cancelled', () => {
    expect(onTimer(null, now)).toBe('gone')
    expect(onTimer({ resumeAt: now + 60_000 }, now)).toBe('wait')
    expect(onTimer({ resumeAt: now + 500 }, now)).toBe('resume')
    expect(onTimer({ resumeAt: now - 1 }, now)).toBe('resume')
  })

})

describe('labels and dollars', () => {
  test('labels read as sentences', () => {
    const now = T0
    expect(limitName('five_hour')).toBe('5-hour limit')
    expect(limitName('model:Fable')).toBe('Weekly Fable limit')
    expect(limitName(null)).toBe('usage limit')
    expect(whenPhrase(now + 5 * 60_000, now)).toBe('in 5 min')
    expect(whenPhrase(now + 3 * 86_400_000, now)).toMatch(/^[A-Z][a-z]{2} /)
    expect(formatMoney(0.25)).toBe('$0.25')
    expect(formatMoney(0.0042)).toBe('$0.004')
    expect(formatMoney(1234.5)).toBe('$1,234.50')
    expect(jobUsageLine({ tokens: 12_400, cost: 0.42 })).toBe('12.4k tokens · $0.42')
  })

  test('dollars are summed from the start of today, 7 days back, and the month', () => {
    const now = new Date(2026, 10, 22, 15, 30).getTime()
    const r = costRanges(now)
    expect(r.today).toBe(new Date(2026, 10, 22).getTime())
    expect(r.week).toBe(new Date(2026, 10, 16).getTime())
    expect(r.month).toBe(new Date(2026, 10, 1).getTime())
  })
})

describe('a rate limit, as Tomo reads it', () => {
  test('rate-limit events: fractions become percent, seconds milliseconds', () => {
    expect(signalFrom({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.82, resetsAt: 1_800_000_000 }, 5)).toEqual({
      status: 'allowed_warning',
      window: 'five_hour',
      percent: 82,
      resetsAt: 1_800_000_000_000,
      usingOverage: false,
      overageStatus: null,
      at: 5
    })
    const over = signalFrom({ status: 'rejected', rateLimitType: 'overage', resetsAt: 1, overageResetsAt: 1_900_000_000, isUsingOverage: true, overageStatus: 'rejected' }, 0)!
    expect([over.window, over.resetsAt, over.usingOverage, over.percent]).toEqual(['overage', 1_900_000_000_000, true, null])
    expect(signalFrom({ status: 'rejected' })!.window).toBeNull()
    expect(signalFrom({ status: 'nope' })).toBeNull()
    expect(signalFrom(null)).toBeNull()
  })
})

// Chat and Usage together, on a scripted model.
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {}
  }
})

const setup = (script: Script, opts: { config?: Record<string, unknown>; timing?: Partial<PauseTiming> } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-v2-usage-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ titleModel: '', memoryModel: '', ...opts.config }))
  const events: StreamEvent[] = []
  const usageEvents: UsageEvent[] = []
  const fake = fakeQuery(script)
  const paths = AppPaths.layer(dir)
  const base = Layer.mergeAll(Db.layer(join(dir, 'chat.db')), SettingsStore.layer({ encrypt: (s) => s, decrypt: (s) => s }).pipe(Layer.provide(paths)), paths)
  const agent = Agent.layer({ query: fake.query, sessionsDir: join(dir, 'sessions'), chatgptToken: async () => 'chatgpt-token', cwd: dir, clientApp: 'tomo/test' })
  const computerUse = ComputerUse.layer({ platform: null, overlay: noOverlay, remember: async () => {} })
  const providers = Layer.mergeAll(agent, Attachments.layer, computerUse).pipe(Layer.provideMerge(base))
  const usage = Usage.layer((e) => usageEvents.push(e), { minPauseMs: 0, marginMs: 0, unknownResetMs: 200, ...opts.timing }).pipe(Layer.provide(providers))
  const browser = Layer.succeed(Browser, {} as never)
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      Chat.layer.pipe(Layer.provide(Layer.mergeAll(providers, usage, browser)), Layer.provide(Layer.succeed(Broadcaster, Broadcaster.of({ send: (e) => events.push(e) })))),
      providers,
      usage
    )
  )
  const run = <A, E>(eff: Effect.Effect<A, E, Chat | Db | Usage>) => runtime.runPromise(eff)
  return { runtime, run, events, usageEvents, fake }
}

const until = async (ok: () => boolean, ms = 4000) => {
  const t0 = Date.now()
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

const start = (t: ReturnType<typeof setup>, text: string) =>
  t.run(
    Effect.gen(function* () {
      const db = yield* Db
      const session = yield* db.use((d) => d.createSession({ title: 'New chat', model: null, systemPrompt: null, forkedFromSessionId: null }))
      const view = yield* (yield* Chat).send({ sessionId: session.id, parentId: session.rootId, text, attachmentIds: [] })
      return { session, assistant: view.path.at(-1)!.message }
    })
  )

const message = (t: ReturnType<typeof setup>, id: string) => t.run(Db.use((db) => db.use((d) => d.getMessage(id)!)))
const done = (t: ReturnType<typeof setup>, id: string, n = 1) => t.events.filter((e) => e.type === 'done' && e.messageId === id).length >= n

describe('a reply at a usage limit', () => {
  test('pauses with its work saved, then continues by itself after the reset', async () => {
    let calls = 0
    const t = setup(async function* (turn) {
      calls++
      if (calls === 1) {
        yield* turn.text('First part.\n')
        // The limit is hit mid-reply: the API error the runtime reports.
        yield* turn.apiError('rate_limit', "You've hit your limit")
        return
      }
      yield* turn.text('The rest.')
      yield turn.result({ cost: 0.01 })
    })
    const { session, assistant } = await start(t, 'Write a long thing')
    await until(() => done(t, assistant.id))
    const paused = await message(t, assistant.id)
    expect(paused.status).toBe('stopped')
    expect(paused.error).toBe('Paused at your usage limit.')
    expect(paused.content).toContain('First part.')
    const pauses = await t.run(Usage.use((u) => u.view)).then((v) => v.pauses)
    expect(pauses.map((p) => [p.messageId, p.sessionId, p.window])).toEqual([[assistant.id, session.id, null]])
    // At the reset it runs again, as Continue would, and finishes.
    await until(() => done(t, assistant.id, 2))
    const resumed = await message(t, assistant.id)
    expect(resumed.status).toBe('complete')
    expect(resumed.content).toContain('First part.')
    expect(resumed.content).toContain('The rest.')
    expect(t.usageEvents.some((e) => e.type === 'resumed' && e.messageId === assistant.id)).toBe(true)
    // It went through Continue's path as a stopped reply: asked once for the rest, never told it looked stuck.
    const resumedPrompt = t.fake.calls.at(-1)!.prompt.map((b) => b.text ?? '').join(' | ')
    expect(resumedPrompt.match(/Continue it from exactly where it stopped/g)).toHaveLength(1)
    expect(resumedPrompt).not.toContain('seemed stuck')
    expect((await t.run(Usage.use((u) => u.view))).pauses).toEqual([])
    await t.runtime.dispose()
  })

  test('cancelling a pause keeps the reply stopped', async () => {
    let calls = 0
    const t = setup(async function* (turn) {
      calls++
      yield* turn.apiError('rate_limit', 'Rate limited')
    })
    const { assistant } = await start(t, 'Hi')
    await until(() => done(t, assistant.id))
    expect((await message(t, assistant.id)).status).toBe('stopped')
    const view = await t.run(Usage.use((u) => u.cancelPause(assistant.id)))
    expect(view.pauses).toEqual([])
    await new Promise((r) => setTimeout(r, 400))
    expect(calls).toBe(1)
    expect((await message(t, assistant.id)).status).toBe('stopped')
    await t.runtime.dispose()
  })

  test('other failures are errors as before', async () => {
    const t = setup(async function* (turn) {
      yield* turn.apiError('overloaded', 'Overloaded')
    })
    const b = await start(t, 'other')
    await until(() => done(t, b.assistant.id))
    expect((await message(t, b.assistant.id)).status).toBe('error')
    expect((await t.run(Usage.use((u) => u.view))).pauses).toEqual([])
    await t.runtime.dispose()
  })

  test('a pause outlives a restart', async () => {
    const t = setup(
      async function* (turn) {
        yield* turn.apiError('rate_limit', 'Limit')
      },
      { timing: { unknownResetMs: 60 * 60_000 } }
    )
    const { assistant } = await start(t, 'Hi')
    await until(() => done(t, assistant.id))
    const before = (await t.run(Usage.use((u) => u.view))).pauses
    expect(before).toHaveLength(1)
    expect(before[0]!.resumeAt).toBeGreaterThan(Date.now() + 50 * 60_000)
    // The same database, opened again: the pause is still there, waiting for its reset.
    const again = await t.run(Db.use((db) => db.use((d) => d.usagePauses())))
    expect(again).toEqual(before)
    await t.runtime.dispose()
  })
})

describe('dollars', () => {
  const reply: Script = async function* (turn) {
    yield* turn.text('ok')
    yield turn.result({ cost: 0.25 })
  }

  test("a ChatGPT sign-in's replies are kept as runs, and not billed in dollars", async () => {
    const t = setup(reply)
    const { assistant } = await start(t, 'Hi')
    await until(() => done(t, assistant.id))
    const view = await t.run(Usage.use((u) => u.view))
    expect(view.auth).toBe('login')
    expect(view.cost).toEqual({ today: 0, week: 0, month: 0 })
    // Calling a model is all the replies did: no probe of a meter.
    expect(t.fake.calls).toHaveLength(1)
    await t.runtime.dispose()
  })

  test('an API key shows dollars', async () => {
    const t = setup(reply, { config: { auth: 'apiKey' } })
    await t.run(Effect.gen(function* () {
      const s = yield* SettingsStore
      yield* s.update({ openaiKey: 'sk-ant-test' })
    }) as never)
    const { assistant } = await start(t, 'Hi')
    await until(() => done(t, assistant.id))
    const view = await t.run(Usage.use((u) => u.view))
    expect(view.auth).toBe('apiKey')
    expect(view.cost.today).toBeCloseTo(0.25)
    expect(view.cost.month).toBeCloseTo(0.25)
    await t.runtime.dispose()
  })
})
