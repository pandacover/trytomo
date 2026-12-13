// The primary conversation stays in one session. Delegating work opens a job,
// whose reports come back to the primary as new turns.
import { Context, Effect, FiberMap, Layer } from 'effect'
import type { Job, JobStatus, SessionView } from '@shared/types'
import { type DbError, InvalidInput, type NotFound, quiet } from '../errors'
import { Agent } from '../agent/driver'
import { ComputerUse } from '../computer'
import { SUMMARY_INSTRUCTIONS, cleanSummary, summaryPrompt } from '../jobs'
import { Attachments } from './Attachments'
import { Broadcaster, Chat, askWith } from './Chat'
import { Db } from './Db'
import { settleable } from '@shared/settle'
import { SettingsStore } from './SettingsStore'

type JobsError = DbError | NotFound | InvalidInput

export class Jobs extends Context.Service<
  Jobs,
  {
    readonly primary: Effect.Effect<SessionView, DbError>
    readonly send: (input: { text: string; attachmentIds: string[] }) => Effect.Effect<SessionView, JobsError>
    readonly newTopic: Effect.Effect<SessionView, DbError>
    readonly setStatus: (jobId: string, status: JobStatus) => Effect.Effect<void, DbError>
    readonly quiet: Effect.Effect<Job[], DbError>
    /** Finish jobs and end their schedules synchronously. Archive them in the background. */
    readonly settle: (jobIds: readonly string[]) => Effect.Effect<number, DbError>
    /** Deletes a job, its threads, its notes and archive record, and the files and agent sessions only they used. */
    readonly remove: (jobId: string) => Effect.Effect<void, DbError>
    /** Deletes a thread and the files and agent sessions only it used; a job left with no thread goes too, as `remove` does it. */
    readonly removeThread: (sessionId: string) => Effect.Effect<void, DbError>
  }
>()('chat-v2/Jobs') {
  static readonly layer = Layer.effect(
    Jobs,
    Effect.gen(function* () {
      const db = yield* Db
      const chat = yield* Chat
      const settingsStore = yield* SettingsStore
      const agent = yield* Agent
      const broadcaster = yield* Broadcaster
      const computer = yield* ComputerUse
      const attachments = yield* Attachments

      const startSettings = yield* settingsStore.get.pipe(Effect.orElseSucceed(() => null))
      if (startSettings) yield* db.use((d) => d.seedPrimary(startSettings)).pipe(Effect.ignore)

      const changed = () => broadcaster.send({ type: 'jobs' })

      const ask = askWith(settingsStore, agent)

      const primary = db.use((d): SessionView => {
        const session = d.primarySession()
        return { session, path: d.primaryPath(session.id) }
      })

      const send = Effect.fn('Jobs.send')(function* (input: { text: string; attachmentIds: string[] }) {
        if (!input.text.trim() && input.attachmentIds.length === 0) return yield* new InvalidInput({ message: 'Message is empty' })
        // A Show-me step waits in one of the bot's threads: the message answers it there (Chat.send does).
        const waiting = computer.waiting()
        if (waiting?.kind === 'teach' && input.text.trim()) {
          const thread = yield* db.use((d) => d.getSession(waiting.sessionId))
          if (thread) {
            const parentId = yield* db.use((d) => d.activeLeaf(thread))
            yield* chat.add({ sessionId: thread.id, parentId, text: input.text, attachmentIds: [] })
            return yield* primary
          }
        }
        const session = yield* db.use((d) => d.primarySession())
        const parentId = yield* db.use((d) => d.activeLeaf(session))
        yield* chat.add({ sessionId: session.id, parentId, text: input.text, attachmentIds: input.attachmentIds, via: session.id })
        return yield* primary
      })

      const newTopic = Effect.gen(function* () {
        const made = yield* db.use((d) => d.newTopic(d.primarySession().id))
        if (made) {
          broadcaster.send({ type: 'thread', sessionId: made.sessionId })
          yield* chat.topicMade(made.id)
        }
        return yield* primary
      })

      const forget = (orphans: { files: string[]; agentSessions: string[] }) =>
        Effect.gen(function* () {
          yield* attachments.removeFiles(orphans.files)
          agent.forget(orphans.agentSessions)
        })

      const remove = (jobId: string) =>
        Effect.gen(function* () {
          const threads = yield* db.use((d) => d.jobThreads(jobId))
          for (const t of threads) for (const id of yield* db.use((d) => d.streamingIds(t.id))) yield* chat.stop(id)
          const orphans = yield* db.use((d) => {
            const gone = d.deleteJob(jobId)
            d.forgetJob(jobId)
            return gone
          })
          yield* forget(orphans).pipe(Effect.ignore)
          changed()
          broadcaster.send({ type: 'schedules' })
        })

      // A new chat's job is made with its thread (sessions:create); a first send that fails removes the thread.
      const removeThread = (sessionId: string) =>
        Effect.gen(function* () {
          const jobId = yield* db.use((d) => d.getSession(sessionId)?.jobId ?? null)
          for (const id of yield* db.use((d) => d.streamingIds(sessionId))) yield* chat.stop(id)
          yield* forget(yield* db.use((d) => d.deleteSession(sessionId))).pipe(Effect.ignore)
          if (jobId && (yield* db.use((d) => d.jobThreads(jobId).length === 0))) yield* remove(jobId)
        })

      // One summary at a time per job; a newer reply's replaces one still being written.
      const summaries = yield* FiberMap.make<string>()
      const summarize = (messageId: string, status: string) =>
        Effect.gen(function* () {
          const info = yield* db.use((d) => {
            const reply = d.getMessage(messageId)
            const job = reply ? d.jobOfSession(reply.sessionId) : undefined
            if (!reply || !job) return null
            d.refreshJobUsage(job.id)
            const user = reply.parentId ? d.getMessage(reply.parentId) : undefined
            return { reply, job, user }
          })
          if (!info) return
          changed()
          const settings = yield* settingsStore.get.pipe(Effect.orElseSucceed(() => null))
          if (status !== 'complete' || !settings?.titleModel) return
          const reply = yield* ask(settings.titleModel, SUMMARY_INSTRUCTIONS, summaryPrompt(info.job, info.user?.content ?? '', info.reply.content), '30 seconds')
          const summary = cleanSummary(reply)
          if (!summary) return
          yield* db.use((d) => d.setJobSummary(info.job.id, summary))
          changed()
        }).pipe(quiet('Job summary failed', undefined))
      /** Archive the existing summary or generate one from the last exchange if memory is enabled. */
      const archiving = yield* FiberMap.make<string>()
      const archive = (jobId: string) =>
        Effect.gen(function* () {
          const settings = yield* settingsStore.get.pipe(Effect.orElseSucceed(() => null))
          if (!settings?.memoryModel) return
          const info = yield* db.use((d) => {
            const job = d.getJob(jobId)
            const thread = job?.threadId ? d.getSession(job.threadId) : undefined
            if (!job || job.status !== 'done' || !thread) return null
            const path = d.activePath(thread)
            const reply = path.findLast((n) => n.message.role === 'assistant')?.message
            const user = path.findLast((n) => n.message.role === 'user')?.message
            return { job, thread, user, reply }
          })
          if (!info) return
          let summary = info.job.summary
          if (!summary && settings.titleModel && info.reply) {
            const reply = yield* ask(settings.titleModel, SUMMARY_INSTRUCTIONS, summaryPrompt(info.job, info.user?.content ?? '', info.reply.content), '30 seconds')
            summary = cleanSummary(reply)
            if (summary) yield* db.use((d) => d.setJobSummary(jobId, summary!))
          }
          yield* db.use((d) => d.archiveJob(jobId, summary ?? info.job.title, { title: info.job.title, sessionId: info.thread.id }))
          changed()
        }).pipe(quiet('Archiving a job failed', undefined))

      const setStatus = (jobId: string, status: JobStatus) =>
        Effect.gen(function* () {
          const cancelled = yield* db.use((d) => {
            d.setJobStatus(jobId, status)
            return status === 'done' ? d.cancelJobSchedules(jobId, 'The job was finished.') : 0
          })
          changed()
          if (cancelled > 0) broadcaster.send({ type: 'schedules' })
          if (status === 'done') yield* FiberMap.run(archiving, jobId, archive(jobId))
        })

      const unsubscribe = chat.onReplyEnd(({ messageId, status }) => {
        const thread = Effect.runSync(db.use((d) => d.getMessage(messageId)?.sessionId ?? null).pipe(Effect.orElseSucceed(() => null)))
        if (thread) Effect.runFork(FiberMap.run(summaries, thread, summarize(messageId, status)))
      })
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe))

      const quietJobs = db.use((d) =>
        settleable({
          jobs: d.listJobs(),
          threads: d.listSessions(),
          scheduled: new Set(d.listSchedules().flatMap((s) => (s.jobId ? [s.jobId] : []))),
          waitingIn: new Set(computer.waiting() ? [computer.waiting()!.sessionId] : []),
          now: Date.now()
        })
      )

      const settle = (jobIds: readonly string[]) =>
        Effect.gen(function* () {
          const { done, cancelled } = yield* db.use((d) => {
            const done: string[] = []
            let cancelled = 0
            for (const id of new Set(jobIds)) {
              if (d.getJob(id)?.status !== 'open') continue
              d.setJobStatus(id, 'done')
              cancelled += d.cancelJobSchedules(id, 'The job was finished.')
              done.push(id)
            }
            return { done, cancelled }
          })
          if (done.length === 0) return 0
          changed()
          if (cancelled > 0) broadcaster.send({ type: 'schedules' })
          // Each may take a call to the small model (a job with no summary yet): three at a time, after this answers.
          yield* FiberMap.run(archiving, `settle:${done[0]}`, Effect.forEach(done, archive, { concurrency: 3, discard: true }))
          return done.length
        })

      return Jobs.of({ primary, send, newTopic, setStatus, quiet: quietJobs, settle, remove, removeThread })
    })
  )
}
