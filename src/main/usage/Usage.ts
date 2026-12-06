// Account usage for the app: an API key's dollars, and replies paused at a usage limit until it
// resets. Tomo asks for no budgets: OpenAI's plan limits and API spend limits already ration usage,
// and OpenAI shows apps no meter of a ChatGPT plan's (its limits only show when a request is refused).
// Reply runs and pauses are kept in chat.db, so both outlive a restart.
import { Context, Effect, Layer } from 'effect'
import type { LimitSignal, UsageEvent, UsagePause, UsageView } from '@shared/usage'
import { errorMessage } from '../errors'
import { Db, type DbApi } from '../services/Db'
import { SettingsStore } from '../services/SettingsStore'
import { costRanges, onTimer, PAUSE_TIMING, type PauseTiming, resumeAt } from './decide'

export interface ReplyRun {
  sessionId: string
  messageId: string
  model: string | null
  startedAt: number
  endedAt: number
  /** API-equivalent dollars; null when the reply reported none (it failed or was stopped). */
  cost: number | null
}

export interface UsageApi {
  readonly view: Effect.Effect<UsageView>
  /** A reply ended (however it ended): its run is kept for the dollars. */
  readonly replyEnded: (run: ReplyRun) => void
  /** Pauses a reply that hit a limit; it continues by itself after the reset. */
  readonly pause: (input: { sessionId: string; messageId: string; signal: LimitSignal | null }) => UsagePause
  /** A paused reply runs again (continued by hand, or retried): its pause goes. */
  readonly clearPause: (messageId: string) => void
  /** The user cancelled a pause: the reply stays stopped, to continue by hand. */
  readonly cancelPause: (messageId: string) => Effect.Effect<UsageView>
  /** How a paused reply is continued (Chat registers this once it is built). */
  readonly onResume: (resume: (pause: UsagePause) => Promise<void>) => void
}

export class Usage extends Context.Service<Usage, UsageApi>()('chat-v2/Usage') {
  /** `send` tells open windows (the usage:event channel); tests shorten the pauses with `timing`. */
  static readonly layer = (send: (event: UsageEvent) => void, timing: Partial<PauseTiming> = {}) =>
    Layer.effect(
      Usage,
      Effect.gen(function* () {
        const db = yield* Db
        const settingsStore = yield* SettingsStore

        const sync = <A>(f: (d: DbApi) => A, fallback: A): A => Effect.runSync(db.use(f).pipe(Effect.orElseSucceed(() => fallback)))
        const authNow = () => Effect.runSync(settingsStore.get.pipe(Effect.map((s) => s.auth), Effect.orElseSucceed(() => 'login' as const)))

        const pauseTiming = { ...PAUSE_TIMING, ...timing }
        let resume: ((p: UsagePause) => Promise<void>) | null = null
        const timers = new Map<string, ReturnType<typeof setTimeout>>()
        let closed = false
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            closed = true
            for (const t of timers.values()) clearTimeout(t)
            timers.clear()
          })
        )

        const build = (now = Date.now()): UsageView => {
          const r = costRanges(now)
          const cost = sync((d) => ({ today: d.usageCost(r.today, 'login'), week: d.usageCost(r.week, 'login'), month: d.usageCost(r.month, 'login') }), { today: 0, week: 0, month: 0 })
          return { auth: authNow(), pauses: sync((d) => d.usagePauses(), []), cost }
        }

        const broadcast = () => {
          if (!closed) send({ type: 'view', view: build() })
        }

        // Paused replies: a timer each, from the pauses kept in the database (so they outlive a restart).
        const schedule = (p: UsagePause) => {
          clearTimeout(timers.get(p.messageId))
          if (!resume || closed) return
          // setTimeout holds at most ~24.8 days; a longer wait is just checked again then.
          const delay = Math.min(2 ** 31 - 1, Math.max(0, p.resumeAt - Date.now()))
          timers.set(
            p.messageId,
            setTimeout(() => {
              timers.delete(p.messageId)
              const now = sync((d) => d.usagePause(p.messageId), null)
              const what = onTimer(now, Date.now())
              if (what === 'gone') return
              if (what === 'wait') return schedule(now!)
              sync((d) => d.deleteUsagePause(p.messageId), false)
              // Told once the reply runs again, so a window that reloads its chat sees it streaming.
              void (resume?.(p) ?? Promise.resolve())
                .catch((e: unknown) => void Effect.runFork(Effect.logWarning(`Couldn't continue a paused reply: ${errorMessage(e)}`)))
                .finally(() => {
                  if (!closed) send({ type: 'resumed', sessionId: p.sessionId, messageId: p.messageId, view: build() })
                })
            }, delay)
          )
        }

        const clearPause = (messageId: string) => {
          clearTimeout(timers.get(messageId))
          timers.delete(messageId)
          if (sync((d) => d.deleteUsagePause(messageId), false)) broadcast()
        }

        return Usage.of({
          view: Effect.sync(() => build()),
          replyEnded: (r) => {
            const auth = authNow()
            sync(
              (d) => d.addUsageRun({ sessionId: r.sessionId, messageId: r.messageId, auth, model: r.model, startedAt: r.startedAt, endedAt: r.endedAt, cost: r.cost ?? 0 }),
              undefined
            )
            broadcast()
          },
          pause: ({ sessionId, messageId, signal: s }) => {
            const now = Date.now()
            const p: UsagePause = { messageId, sessionId, window: s?.window ?? null, resetsAt: s?.resetsAt ?? null, resumeAt: resumeAt(s, now, pauseTiming), createdAt: now }
            sync((d) => d.setUsagePause(p), undefined)
            schedule(p)
            broadcast()
            return p
          },
          clearPause,
          cancelPause: (messageId) => Effect.sync(() => (clearPause(messageId), build())),
          onResume: (f) => {
            resume = f
            for (const p of sync((d) => d.usagePauses(), [])) schedule(p)
          }
        })
      })
    )
}
