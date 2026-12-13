// Debounce summaries after over-budget replies so rapid exchanges share a summary.
// A fresh session falls back to recent exchanges if no summary can be generated.
import { Deferred, Effect, FiberMap } from 'effect'
import type { Message, Session, Settings } from '@shared/types'
import { quiet } from '../errors'
import { isRollover, namesOf, topicStart, transcriptText } from '../agent/history'
import {
  CHAT_SUMMARY_INSTRUCTIONS,
  carryText,
  chatSummaryPrompt,
  cleanChatSummary,
  isReply,
  overBudget,
  recentExchanges,
  rolloverLimits,
  segmentRecord,
  shouldRollOver,
  summaryIn
} from '../rollover'
import type { Db } from './Db'

/** How long after a reply ends its summary waits, so the next turn of a quick exchange can start first. */
const SUMMARY_DELAY_MS = 60_000

export interface RolloverDeps {
  db: Db['Service']
  settings: Effect.Effect<Settings | null>
  ask: (model: string, system: string, prompt: string, timeout: `${number} seconds`) => Effect.Effect<string, unknown>
}

const stretchOf = (lineage: readonly Message[]) => {
  const start = topicStart(lineage)
  return { boundary: start >= 0 ? lineage[start]! : null, turns: lineage.slice(start + 1) }
}

const reachesBoundary = (end: readonly Message[]) => topicStart(end) >= 0

export const makeRollover = ({ db, settings, ask }: RolloverDeps) =>
  Effect.gen(function* () {
    // One summary in the making per conversation; a newer reply's replaces it.
    const summarizing = yield* FiberMap.make<string>()
    const filing = yield* FiberMap.make<string>()
    const ready = new Map<string, { upTo: string; done: Deferred.Deferred<string | null> }>()

    const renderer = (turns: readonly Message[]) =>
      db.use((d) => {
        const nameOf = namesOf(d.listBots())
        const jobs = turns.map((m) => (m.role === 'user' && m.authorBotId ? d.jobOfTurn(m.id) : null))
        return {
          nameOf,
          jobs,
          botName: d.primaryBot().name,
          text: (list: readonly Message[]) =>
            list.flatMap((m) => {
              const t = transcriptText(m, nameOf, jobs[turns.indexOf(m)] ?? null)
              return t ? [t] : []
            })
        }
      })

    const writeSummary = (replyId: string): Effect.Effect<string | null> =>
      Effect.gen(function* () {
        const model = (yield* settings)?.titleModel
        if (!model) return null
        const { boundary, turns } = stretchOf(yield* db.use((d) => d.lineageUntil(replyId, reachesBoundary)))
        const previous = boundary && isRollover(boundary) ? summaryIn(boundary.content) : null
        const text = (yield* renderer(turns)).text(turns).join('\n')
        if (!text) return previous
        return cleanChatSummary(yield* ask(model, CHAT_SUMMARY_INSTRUCTIONS, chatSummaryPrompt(previous, text), '45 seconds'))
      }).pipe(quiet('Summing up Tomo’s chat failed', null))

    const summaryFor = (sessionId: string, replyId: string): Effect.Effect<string | null> => {
      const kept = ready.get(sessionId)
      return kept?.upTo === replyId ? Deferred.await(kept.done).pipe(Effect.timeout('45 seconds'), Effect.orElseSucceed(() => null)) : writeSummary(replyId)
    }

    const afterReply = (messageId: string) =>
      Effect.gen(function* () {
        const reply = yield* db.use((d) => {
          const m = d.getMessage(messageId)
          return m && isReply(m) && m.status === 'complete' && d.getSession(m.sessionId)?.kind === 'primary' ? m : null
        })
        const limits = rolloverLimits()
        if (!reply || !overBudget(reply.usage?.contextTokens, limits) || !(yield* settings)?.titleModel) return
        const done = yield* Deferred.make<string | null>()
        ready.set(reply.sessionId, { upTo: reply.id, done })
        const write = Effect.sleep(Math.min(SUMMARY_DELAY_MS, limits.gapMs / 2)).pipe(
          Effect.andThen(writeSummary(reply.id)),
          Effect.flatMap((s) => Deferred.succeed(done, s)),
          Effect.ensuring(Deferred.succeed(done, null))
        )
        yield* FiberMap.run(summarizing, reply.sessionId, write)
      }).pipe(quiet('Planning Tomo’s chat summary failed', undefined))

    /** Archive the segment ending at this boundary only when memory is enabled. */
    const fileNow = (markId: string, summary: string | null | undefined) =>
      Effect.gen(function* () {
        if (!(yield* settings)?.memoryModel) return
        const info = yield* db.use((d) => {
          const mark = d.getMessage(markId)
          return mark?.parentId ? { mark, ...stretchOf(d.lineageUntil(mark.parentId, reachesBoundary)) } : null
        })
        if (!info || info.turns.length === 0) return
        const last = info.turns.findLast(isReply)
        const said = summary !== undefined ? summary : last ? yield* summaryFor(info.mark.sessionId, last.id) : null
        const r = yield* renderer(info.turns)
        const record = segmentRecord({ botName: r.botName, turns: info.turns, summary: said, nameOf: r.nameOf, jobOf: (i) => r.jobs[i] ?? null })
        if (!record) return
        yield* db.use((d) => d.archiveChat(d.primaryBot().id, record, { sessionId: info.mark.sessionId }))
      }).pipe(quiet('Filing Tomo’s chat in memory failed', undefined))

    const file = (markId: string, summary?: string | null) => FiberMap.run(filing, markId, fileNow(markId, summary)).pipe(Effect.asVoid)

    /** Place the automatic boundary before all pending turns. On failure keep the original lineage. */
    const check = (session: Session, lineage: readonly Message[]): Effect.Effect<readonly Message[]> =>
      Effect.gen(function* () {
        if (session.kind !== 'primary') return lineage
        let at = lineage.length
        while (at > 0 && lineage[at - 1]!.role === 'user') at--
        const before = lineage[at - 1]
        const first = lineage[at]
        if (!before || !first || !isReply(before)) return lineage
        if (!shouldRollOver({ kind: session.kind, endedAt: before.usage?.endedAt, contextTokens: before.usage?.contextTokens, now: Date.now() })) return lineage
        const summary = yield* summaryFor(session.id, before.id)
        ready.delete(session.id)
        // `lineage` may be only the end of the chat: the stretch is read back to its boundary.
        const { turns } = stretchOf(yield* db.use((d) => d.lineageUntil(before.id, reachesBoundary)))
        const recent = recentExchanges(turns)
        const carry = carryText(summary, (yield* renderer(turns)).text(recent))
        const mark = yield* db.use((d) => d.rollOver(session.id, before.id, first.id, carry))
        if (!mark) return lineage
        yield* file(mark.id, summary)
        return yield* db.use((d) => d.lineageUntil(lineage.at(-1)!.id, reachesBoundary))
      }).pipe(quiet('Starting Tomo’s chat afresh failed', lineage))

    return { check, afterReply, file }
  })
