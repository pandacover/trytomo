// Bots post in the shared job thread and receive work as turns in their own threads.
// Reports return asynchronously to the sender. The primary can delegate to itself.
// Requests for broader access and changes to workers require approval.
import { Context, Effect, Layer, Option } from 'effect'
import { parseContent } from '@shared/artifacts'
import { splitSteps } from '@shared/steps'
import { RULE_ITEMS } from '@shared/rules'
import type { Bot, BotPatch, Job, JobDetail, Message, MessageStatus, Post, Presence, Session } from '@shared/types'
import { type DbError, InvalidInput, type NotFound, quiet } from '../errors'
import { ComputerUse, decideMode, handsOver } from '../computer'
import { delegatedSource } from '../agent/initialObservation'
import { exceeds } from '../agent/rules'
import { bouncing } from '../agent/stuck'
import { userSaid } from '../agent/deputy'
import type { RunContext } from '../agent/module'
import { type Connections, SELF_NAMES, type TeamDeps, type TeamPlace, type TeamResult, botPatchFrom, describeBotChange, teamModule } from '../agent/team'
import { LIST_OPEN } from '../jobs'
import { Broadcaster, Chat, titleFrom } from './Chat'
import { McpStore, serverForBot } from './McpStore'
import { Db, type DbApi } from './Db'

export const DONE_MS = 10 * 60 * 1000
const REPORT_CHARS = 8000

/** Reports name artifacts without copying them from the original thread. */
export const reportText = (content: string) =>
  splitSteps(content)
    .flatMap((s) => (s.type === 'text' ? parseContent(s.content) : []))
    .map((b) => (b.type === 'artifact' ? (b.complete ? `(Artifact “${b.title}”)` : '') : b.content.trim()))
    .filter(Boolean)
    .join('\n\n')
    .slice(0, REPORT_CHARS)

export const presenceOf = (input: {
  bots: readonly Bot[]
  running: ReadonlyArray<{ botId: string; working: boolean }>
  waitingBot: string | null
  latest: (botId: string) => { status: string; createdAt: number } | null
  now: number
}): Record<string, Presence> =>
  Object.fromEntries(
    input.bots.map((b): [string, Presence] => {
      if (input.waitingBot === b.id) return [b.id, 'waiting']
      const runs = input.running.filter((r) => r.botId === b.id)
      if (runs.some((r) => r.working)) return [b.id, 'working']
      if (runs.length > 0) return [b.id, 'thinking']
      const last = input.latest(b.id)
      if (last?.status === 'paused') return [b.id, 'stuck']
      if (!b.isPrimary && last?.status === 'complete' && input.now - last.createdAt < DONE_MS) return [b.id, 'done']
      return [b.id, 'idle']
    })
  )

export const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
export const findBot = (bots: readonly Bot[], name: string) => bots.find((b) => b.id === name || same(b.name, name)) ?? null

export const jobFor = (d: DbApi, ctx: RunContext, thread: string | undefined): Job | null => {
  if (!thread?.trim()) return ctx.jobId ? (d.getJob(ctx.jobId) ?? null) : null
  const t = thread.trim()
  const exact = d.getJob(t)
  if (exact) return exact
  const matches = d.listJobs().filter((j) => same(j.title, t))
  return matches.length === 1 ? matches[0]! : null
}

type Delivery = Pick<Post, 'kind' | 'outcome' | 'switchedMode'>

/** The contiguous turns this reply answers, newest first. Older requests have already been answered. */
const answeringTurns = (d: DbApi, ctx: RunContext) => {
  const parent = d.getMessage(ctx.messageId)?.parentId
  const lineage = parent ? d.lineageUntil(parent, (end) => end.some((m) => m.role !== 'user')) : []
  const turns: Message[] = []
  for (let i = lineage.length - 1; i >= 0 && lineage[i]!.role === 'user'; i--) turns.push(lineage[i]!)
  return turns
}

const terminalReport = (m: Message, me: Bot) =>
  m.post?.kind === 'report' && (m.post.outcome === 'stopped' ||
    (m.post.outcome === 'complete' && (m.authorBotId === me.id || !!m.post.switchedMode)))

export interface WakeInput {
  botId: string
  /** Who it comes from (who made the schedule); the bot itself when null or gone. */
  fromBotId: string | null
  /** With no job, wake primary chat directly or create a job for the worker. */
  jobId: string | null
  sessionId: string | null
  text: string
  title: string | null
}

export class Team extends Context.Service<
  Team,
  {
    readonly presence: Effect.Effect<Record<string, Presence>, DbError>
    readonly detail: (jobId: string) => Effect.Effect<JobDetail, DbError | NotFound>
    readonly createBot: (patch: BotPatch) => Effect.Effect<Bot[], DbError>
    /** Stops what the bot is doing and deletes it (never the primary). */
    readonly removeBot: (id: string) => Effect.Effect<Bot[], DbError>
    readonly setPrimary: (id: string) => Effect.Effect<Bot[], DbError>
    /** Replay undelivered posts and drain held turns at startup. Return the number of threads started. */
    readonly resume: Effect.Effect<number, DbError>
    /** Route scheduled work to the originating thread when available, otherwise to a worker thread or a new job. */
    readonly wake: (input: WakeInput) => Effect.Effect<{ messageId: string; jobId: string | null; threadId: string }, DbError | NotFound | InvalidInput>
  }
>()('chat-v2/Team') {
  static readonly layer = Layer.effect(
    Team,
    Effect.gen(function* () {
      const db = yield* Db
      const chat = yield* Chat
      const mcp = Option.getOrNull(yield* Effect.serviceOption(McpStore))
      const connections = (bots: readonly Bot[]): Connections | undefined => {
        if (!mcp) return undefined
        const servers = Effect.runSync(mcp.list.pipe(Effect.orElseSucceed(() => [])))
        if (servers.length === 0) return undefined
        return new Map(bots.map((b) => [b.id, servers.filter((s) => serverForBot(s, b.id)).map((s) => s.name)]))
      }
      const computer = yield* ComputerUse
      const broadcaster = yield* Broadcaster

      const sync = <A>(f: (d: DbApi) => A): A => Effect.runSync(db.use(f))
      const changed = (...threads: Array<string | null | undefined>) => {
        broadcaster.send({ type: 'jobs' })
        for (const id of new Set(threads)) if (id) broadcaster.send({ type: 'thread', sessionId: id })
      }

      let shown = ''
      let presenceTimer: ReturnType<typeof setTimeout> | undefined
      const presenceWith = (d: DbApi) => {
        const waiting = computer.waiting()
        const running = chat.running()
        return presenceOf({
          bots: d.listBots(),
          running,
          // A group has many authors. A handoff can await approval even after
          // the originating reply finished and left the active list.
          waitingBot: waiting
            ? running.find((r) => r.messageId === waiting.messageId)?.botId ?? d.getMessage(waiting.messageId)?.authorBotId ?? d.botOf(waiting.sessionId).id
            : null,
          latest: d.latestReply,
          now: Date.now()
        })
      }
      const currentPresence = () => sync(presenceWith)
      const pushPresence = () => {
        clearTimeout(presenceTimer)
        presenceTimer = setTimeout(() => {
          try {
            const presence = currentPresence()
            const json = JSON.stringify(presence)
            if (json === shown) return
            shown = json
            broadcaster.send({ type: 'presence', presence })
          } catch {}
        }, 60)
      }
      const offActivity = chat.onActivity(pushPresence)
      const offWaiting = computer.subscribe(pushPresence)
      const tick = setInterval(pushPresence, 60_000)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          offActivity()
          offWaiting()
          clearInterval(tick)
          clearTimeout(presenceTimer)
        })
      )

      /** A worker that delegated this reply reports only after it receives an answer. */
      const asking = new Set<string>()

      const nameList = (bots: readonly Bot[]) => bots.map((b) => b.name).join(', ')

      const fail = (text: string): TeamResult => ({ ok: false, text, step: null })

      /** Deliver a post to the recipient’s own thread, creating it if necessary. */
      const deliver = (job: Job, from: Bot, to: Bot, text: string, delivery: Delivery, files: readonly string[] = []) =>
        Effect.gen(function* () {
          const thread = sync((d) => d.workerThread(job.id, to.id, true))
          if (!thread) return null
          const turn = yield* chat.queue({ sessionId: thread.id, text, from: from.id, post: { ...delivery, to: to.id, state: null }, attachmentIds: files })
          const state: 'started' | 'steering' | 'held' = turn.started ? 'started' : turn.steering ? 'steering' : 'held'
          return { id: thread.id, state, messageId: turn.messageId }
        })

      /** Keep the shared post as job history and deliver a separate turn in primary chat. */
      const toPrimary = (job: Job, from: Bot, text: string, delivery: Delivery, files: readonly string[] = []) =>
        Effect.gen(function* () {
          const { session, primary } = sync((d) => ({ session: d.primarySession(), primary: d.primaryBot() }))
          yield* chat.queue({ sessionId: session.id, text, from: from.id, post: { ...delivery, to: primary.id, state: null }, via: session.id, aboutJobId: job.id, attachmentIds: files })
          return session.id
        })

      /** Prefer the primary’s worker thread for self-assigned jobs, unless it sent the report. */
      const toPrimaryOn = (job: Job, from: Bot, fromThread: string, text: string, delivery: Delivery, files: readonly string[] = []) =>
        Effect.gen(function* () {
          const primary = sync((d) => d.primaryBot())
          const own = sync((d) => d.workerThread(job.id, primary.id))
          if (own && own.id !== fromThread) return (yield* deliver(job, from, primary, text, delivery, files))?.id ?? own.id
          return yield* toPrimary(job, from, text, delivery, files)
        })

      /** Set `via` to mirror a notice in primary chat. Bind report files to the post as well. */
      const post = (job: Job, author: Bot, text: string, p: Post, notice = false, files: readonly string[] = []) =>
        sync((d) => {
          const posted = d.appendPost({ threadId: job.threadId!, authorBotId: author.id, text, post: p, via: notice ? d.primarySession().id : null })
          if (files.length) d.bindAttachments(files, posted.message.id)
          return posted
        })

      const bounced = (job: Job, from: Bot, to: Bot, text: string, kind: Post['kind']) => {
        const recent = sync((d) => d.recentPosts(job.threadId!, 5))
        if (!bouncing([...recent, { from: from.id, to: to.id, text }])) return false
        const primary = sync((d) => d.primaryBot())
        post(job, from, text, { kind, to: to.id, state: 'stopped' })
        post(
          job,
          primary,
          `${from.name} and ${to.name} kept passing the same request back and forth, so I stopped passing it on. Tell me how you'd like them to go on, or open the job to steer them.`,
          { kind: 'report', to: primary.id, state: null },
          true
        )
        return true
      }

      const deps: TeamDeps = {
        who: (ctx) =>
          sync((d) => {
            const session = d.getSession(ctx.sessionId)
            const place: TeamPlace = session?.kind === 'primary' ? 'chat' : session?.kind === 'worker' ? 'own' : session?.jobId ? 'thread' : 'direct'
            const bots = d.listBots()
            return { me: d.botOf(ctx.sessionId), primary: d.primaryBot(), bots, place, connections: connections(bots) }
          }),

        createGroup: async (ctx, input, signal) => {
          const { me, bots } = deps.who(ctx)
          const resolve = (name: string) => {
            if (SELF_NAMES.test(name.trim())) return me
            const matches = bots.filter((bot) => same(bot.name, name) || bot.id === name)
            return matches.length === 1 ? matches[0] : undefined
          }
          const members: Bot[] = []
          for (const name of input.members) {
            const bot = resolve(name)
            if (!bot) return fail(`Could not identify one bot named “${name}”. Available bots: ${nameList(bots)}.`)
            if (members.some((b) => b.id === bot.id)) return fail(`${bot.name} was selected twice. Choose different bots.`)
            members.push(bot)
          }
          const lead = input.lead === undefined ? members[0] : resolve(input.lead)
          if (!lead || !members.includes(lead)) return fail('Choose a lead from the group.')
          const roles: Record<string, string> = {}
          for (const [name, role] of Object.entries(input.roles ?? {})) {
            const bot = resolve(name)
            if (!bot || !members.includes(bot)) return fail(`Choose a member for the role assigned to “${name}”.`)
            if (role) roles[bot.id] = role
          }
          const { title, mode = 'direct', max_replies: maxReplies = 6, timeout_seconds: timeoutSeconds = 180, max_cost: maxCost = null } = input
          const detail = [
            ...members.map((b) => `${b.name}${b === lead ? ' (lead)' : ''}${roles[b.id] ? ' — ' + roles[b.id] : ''}`),
            `Mode: ${mode} · ${maxReplies} replies · ${timeoutSeconds}s${maxCost === null ? '' : ' · $' + maxCost}`
          ].join('\n')
          const approved = await Effect.runPromise(computer.ask(
            { sessionId: ctx.sessionId, messageId: ctx.messageId }, `${me.name} wants to create the group “${title}”`, detail
          ), { signal }).catch(() => false)
          if (!approved || signal.aborted) return fail('Group creation was declined. Nothing was created.')
          const group = sync((d) => d.createGroup({ title, memberIds: members.map((b) => b.id), leadId: lead.id, roles, mode, maxReplies, timeoutSeconds, maxCost }))
          broadcaster.send({ type: 'sessions' })
          return { ok: true, text: `Created “${group.title}” in Groups with ${nameList(members)}. The user can open it in the sidebar.`,
            step: { tool: 'team_group', label: `Created group “${group.title}”`, detail: nameList(members), ok: true } }
        },

        startJob: (ctx, input, explicitEffort) =>
          Effect.runPromise(
            Effect.gen(function* () {
              const { me, bots, place } = deps.who(ctx)
              if (!me.isPrimary) {
                const primary = bots.find((b) => b.isPrimary)!
                return fail(`Only ${primary.name}, the primary bot, opens jobs, and you post only in the job you were given. If this needs a job of its own, ask ${primary.name} with message.`)
              }
              if (place === 'own')
                return fail("You're working on a job in its own thread: do the work here, or ask one of your bots on this job with message. If it needs a job of its own, say so in your report.")
              const answering = sync((d) => answeringTurns(d, ctx))
              const user = answering.find((m) => !m.authorBotId && !m.post)
              if (!user && answering.some((m) => m.authorBotId === me.id && m.post?.kind === 'report'))
                return fail("This turn is your own report coming back: the work you handed yourself is done. Tell the user how it went; open another job only when they ask for more.")
              if (!user && answering.some((m) => terminalReport(m, me)))
                return fail("The user stopped this job or changed how it was completed. Report the outcome and wait for a new request.")
              const doer = SELF_NAMES.test(input.bot.trim()) ? me : findBot(bots, input.bot)
              const workers = bots.filter((b) => !b.isPrimary)
              if (!doer) return fail(`There is no bot called “${input.bot}”. ${workers.length ? `Your bots: ${nameList(workers)}, or yourself.` : 'You have no other bots: hand it to yourself.'}`)
              const task = input.task.trim()
              if (!task) return fail('The task is empty.')
              const title = titleFrom(input.title?.trim() || task)
              // Preserve an explicit choice and never let a bot turn a walkthrough into input.
              const previous = sync((d) => d.getSession(ctx.sessionId)?.computerMode ?? 'do')
              const guidance = user && decideMode(user.content, previous) === 'teach'
              const mode = user?.requestedMode ?? (guidance ? 'teach' : input.mode ?? 'do')
              const source = user?.id ?? answering[0]?.id ?? ctx.messageId
              // Persist the job and its first *unanswered* turn together. Startup's
              // normal drain can recover even a self-handoff if we exit before launch.
              const created = sync((d) => d.transaction(() => {
                // Never accept an arbitrary stored file, another turn's attachments
                // or files a bot sent back in a report. Copy only into this worker.
                const selected = new Set(input.attachmentIds)
                const files = user?.sessionId === ctx.sessionId
                  ? user.attachments.filter((a) => selected.has(a.id)).map((a) => a.id)
                  : []
                if (files.length !== selected.size) return { unavailable: true }
                const prior = d.priorPost(source, 'task', doer.id, task, { files })
                if (prior) return { prior }
                const { job } = d.createJob({ title, botId: doer.id, threadBotId: me.id, parentJobId: input.subTask ? (ctx.jobId ?? null) : null })
                const thread = d.workerThread(job.id, doer.id, true)!
                // Snapshot the initiating reply's model and explicit effort only for self-handoffs.
                // Other bots use their own defaults. Existing threads keep their job overrides.
                const selection = doer.id === me.id ? { model: d.getMessage(ctx.messageId)?.model, effort: explicitEffort } : {}
                d.updateSession(thread.id, { computerMode: mode, ...selection })
                const taskPost = { kind: 'task' as const, to: doer.id, state: null }
                d.appendPost({ threadId: job.threadId!, authorBotId: me.id, text: task, post: taskPost, sourceTurnId: source })
                const turn = d.insertMessage({ sessionId: thread.id, parentId: thread.rootId, role: 'user', content: task, status: 'complete', sourceTurnId: source, authorBotId: me.id, post: taskPost })
                if (files.length) d.bindAttachments(files, turn.id)
                return { job, thread, turn }
              }))
              if ('unavailable' in created)
                return fail('A selected attachment is unavailable on this user request. No job was started. Check the current attachment IDs or ask the user to reattach the file.')
              if (created.prior)
                return { ok: true, text: `Already handed off this task (job id ${created.prior.jobId}). No duplicate job was started.`, step: null }
              const { job, thread, turn } = created
              const surface = process.env.TOMO_CONTINUOUS_OBSERVATION === '1' && place === 'chat' && mode === 'do' &&
                user?.sessionId === ctx.sessionId && !ctx.signal.aborted
                ? delegatedSource(user, task, input.currentSurface) : undefined
              yield* chat.drain(thread.id, surface && doer.modules.includes(surface) ? {
                surface, source, replyId: ctx.messageId, taskId: turn.id
              } : undefined)
              changed(job.threadId, thread.id)
              pushPresence()
              const self = doer.id === me.id
              const teaching =
                mode === 'teach'
                  ? ' It shows the user how (mode teach): each step is highlighted on their screen and waits for them to do it, so tell them to follow the highlights, not to wait for a report.'
                  : ''
              return {
                ok: true,
                text: self
                  ? `Opened the job “${title}” (id ${job.id}) and started on it yourself, in its own thread.${teaching} Don't do the work here as well, and don't wait or check on it: its report arrives in your conversation with the user as a turn of its own when it is done. Tell the user you're on it and carry on.`
                  : `Opened the job “${title}” (id ${job.id}) and handed it to ${doer.name}, who has started on it in its own thread.${teaching} You don't need to wait or check on it: its report arrives in your conversation with the user as a turn of its own when it is done. Tell the user who is on it and carry on.`,
                step: { tool: 'team_start_job', label: self ? `Started “${title}”` : `Handed “${title}” to ${doer.name}`, ok: true }
              } satisfies TeamResult
            })
          ),

        message: (ctx, input, signal) =>
          Effect.runPromise(
            Effect.gen(function* () {
              const { me, primary, bots, place } = deps.who(ctx)
              // Workers can post only on their current job.
              const onlyHere = !me.isPrimary || place === 'own'
              const job = sync((d) => jobFor(d, ctx, input.thread))
              if (!job?.threadId) return fail(input.thread ? `No unique job matches “${input.thread}”. Use its id from list_jobs.` : "This conversation isn't on a job: name one with thread.")
              if (onlyHere && job.id !== ctx.jobId) return fail('You post only in the job you are working on.')
              // A message can restart a finished worker just as start_job can.
              // Bind the guard to this report's job, never to its words or title.
              const turns = sync((d) => answeringTurns(d, ctx))
              const user = turns.find((m) => !m.authorBotId && !m.post)
              const source = user?.id ?? turns[0]?.id ?? ctx.messageId
              if (!user && turns.some((m) => terminalReport(m, me) &&
                  (place === 'chat' ? sync((d) => d.jobOfTurn(m.id)?.id) : ctx.jobId) === job.id))
                return fail('This job already finished or was stopped. Tell the user the outcome. Only resume it on a new user request.')
              const text = input.text.trim()
              if (!text) return fail('The message is empty.')
              const everyone = !input.to?.trim() || /^(everyone|all|everybody)$/i.test(input.to.trim())
              const to = everyone ? null : findBot(bots, input.to!)
              if (!everyone && !to) return fail(`There is no bot called “${input.to}”. The bots: ${nameList(bots)}.`)
              // The primary's own thread on the job (a job it handed itself), which it steers from its
              // chat or the shared thread like any worker's: by a message to itself, or to everyone.
              const ownThread = me.isPrimary && !onlyHere ? sync((d) => d.workerThread(job.id, me.id)) : null
              if (to?.id === me.id && !ownThread) return fail("That's you.")
              const onJob = sync((d) => d.botsOnJob(job.id)).map((b) => b.botId)
              // Everyone is the workers on the job, and the primary's own thread on it; the primary
              // hears a message addressed to it.
              const recipients = to ? [to] : [...(ownThread ? [me] : []), ...bots.filter((b) => onJob.includes(b.id) && b.id !== me.id && !b.isPrimary)]
              if (recipients.length === 0)
                return fail(
                  `No one else is on “${job.title}”, so a message to everyone would reach no one. Name a bot with to to bring it in${me.isPrimary ? ', or hand the work on with start_job' : `, or tell ${primary.name}`}.`
                )

              const prior = sync((d) => d.priorPost(source, 'message', to?.id ?? null, text, { threadId: job.threadId! }))
              if (prior) return prior.post?.state
                ? fail('That request was already held or refused. It was not sent again.')
                : { ok: true, text: 'That message was already posted. It was not sent again.', step: null }

              if (to && !me.isPrimary && !to.isPrimary && bounced(job, me, to, text, 'message')) {
                changed(job.threadId, sync((d) => d.primarySession().id))
                return fail(`You and ${to.name} have passed the same request back and forth too many times, so it wasn't passed on. Tell ${primary.name} what is blocking you instead.`)
              }

              // A worker asking a worker that can do more than it can: the user's OK first.
              const stronger = me.isPrimary ? [] : recipients.filter((b) => !b.isPrimary && exceeds(me, b).exceeds)
              const held = stronger.length > 0
              const shared = { threadId: job.threadId!, authorBotId: me.id, text, sourceTurnId: source }
              const address = { kind: 'message' as const, to: to?.id ?? null }
              let heldId: string | undefined
              if (held) {
                heldId = sync((d) => d.appendPost({ ...shared, post: { ...address, state: 'held' } }).message.id)
                changed(job.threadId)
                const beyond = [...new Set(stronger.flatMap((b) => exceeds(me, b).beyond))].map((id) => RULE_ITEMS.get(id)?.label.toLowerCase() ?? id)
                const doers = stronger.map((b) => b.name).join(' and ')
                const approved = yield* Effect.promise(() =>
                  Effect.runPromise(
                    computer.ask(
                      { sessionId: ctx.sessionId, messageId: ctx.messageId },
                      `${me.name} asks ${doers} to do what ${me.name} can’t`,
                      `${text.slice(0, 600)}\n\n${doers} may ${beyond.join(', ')}; ${me.name} may not. ${doers}’s own rules still apply.`,
                      'team'
                    ),
                    { signal }
                  ).catch(() => false)
                )
                if (!approved) {
                  sync((d) => d.setPostState(heldId!, 'declined'))
                  changed(job.threadId)
                  return {
                    ok: false,
                    text: `The user didn't approve passing this on to ${doers}. Don't ask again another way: tell ${primary.name} or the user what you need.`,
                    step: { tool: 'team_message', label: `Asked ${doers}`, ok: false, denied: true, detail: text.slice(0, 120) }
                  } satisfies TeamResult
                }
              }
              // Publish each worker turn and its mode with the shared post. A crash
              // before dispatch leaves an unanswered turn for the startup drain.
              const pending = sync((d) => d.transaction(() => {
                if (heldId) d.setPostState(heldId, null)
                else d.appendPost({ ...shared, post: { ...address, state: null } })
                const previous = d.getSession(ctx.sessionId)?.computerMode ?? 'do'
                // Only a direct request can lift an existing walkthrough restriction.
                const mode = user?.requestedMode ?? (user && handsOver(user.content) ? 'do'
                  : (user ? decideMode(user.content, previous) : previous) === 'teach' ? 'teach' : undefined)
                const sourceTurnId = user?.id ?? d.originOfReply(ctx.messageId)
                const turns = new Map<string, Message>()
                for (const b of recipients) {
                  if (b.isPrimary && b.id !== me.id) continue
                  const thread = d.workerThread(job.id, b.id, true)!
                  if (mode) d.updateSession(thread.id, { computerMode: mode })
                  turns.set(b.id, d.insertMessage({
                    sessionId: thread.id, parentId: d.activeLeaf(thread), role: 'user', content: text,
                    status: 'complete', sourceTurnId, authorBotId: me.id, post: { ...address, to: b.id, state: null }
                  }))
                }
                return { turns, mode }
              }))
              const brought: string[] = []
              const threads: string[] = []
              const fates: string[] = []
              for (const b of recipients) {
                const self = b.id === me.id
                if (b.isPrimary && !self) {
                  threads.push(yield* toPrimaryOn(job, me, ctx.sessionId, text, { kind: 'message' }))
                  continue
                }
                if (!onJob.includes(b.id)) brought.push(b.name)
                const turn = pending.turns.get(b.id)!
                const started = yield* chat.dispatchWorker(turn, pending.mode)
                threads.push(turn.sessionId)
                const name = self ? 'Your own thread on the job' : b.name
                fates.push(
                  started
                    ? `${name} started on it.`
                    : `${name} is mid-reply: it gets this with the result of its next tool call and takes it into account then (if it calls none, it answers right after).`
                )
              }
              const asked = recipients.some((b) => !b.isPrimary || b.id === me.id)
              if (asked && onlyHere) asking.add(ctx.messageId)
              changed(job.threadId, ...threads)
              pushPresence()
              const who = to ? (to.id === me.id ? 'your own thread on the job' : to.name) : 'everyone on the job'
              const next = !asked
                ? ''
                : !onlyHere
                  ? ' The answer arrives in your conversation with the user as a turn of its own: carry on meanwhile.'
                  : ' End your reply here if you need the answer: it arrives as your next turn.'
              return {
                ok: true,
                text: `Posted to ${who} in “${job.title}”.${brought.length ? ` ${brought.join(' and ')} joined the job.` : ''}${fates.length ? ` ${fates.join(' ')}` : ''}${next}`,
                step: { tool: 'team_message', label: to?.id === me.id ? `Messaged “${job.title}”` : `Messaged ${who}`, ok: true, detail: text.slice(0, 120) }
              } satisfies TeamResult
            })
          ),

        makeBot: (ctx, input, signal) =>
          Effect.runPromise(
            Effect.gen(function* () {
              const { me, bots, place } = deps.who(ctx)
              if (!me.isPrimary || place !== 'chat') return fail('Only the primary bot makes and changes bots, in its chat with the user.')
              const creating = input.bot === undefined
              const before = creating ? null : findBot(bots, input.bot!)
              if (!creating && !before) return fail(`There is no bot called “${input.bot}”. Your bots: ${nameList(bots.filter((b) => !b.isPrimary)) || 'none yet'}.`)
              if (before?.id === me.id) return fail("You can't change yourself: the user changes you in Settings › Bots.")
              const parsed = botPatchFrom(input, before)
              if ('error' in parsed) return fail(parsed.error)
              const { patch } = parsed
              const newName = patch.name ?? before?.name
              const clash = bots.find((b) => b.id !== before?.id && newName !== undefined && same(b.name, newName))
              if (clash) return fail(`There is already a bot called “${clash.name}”: pick another name.`)
              const lines = describeBotChange(patch, before)
              if (!creating && lines.length === 0) return { ok: true, text: `${before!.name} already has all of that: nothing changed.`, step: null } satisfies TeamResult
              const title = creating ? `${me.name} wants to make a bot, “${patch.name}”` : `${me.name} wants to change ${before!.name}`
              const label = creating ? `Made the bot ${patch.name}` : `Changed ${before!.name}`
              const approved = yield* Effect.promise(() =>
                Effect.runPromise(computer.ask({ sessionId: ctx.sessionId, messageId: ctx.messageId }, title, lines.join('\n')), { signal }).catch(() => false)
              )
              if (!approved)
                return {
                  ok: false,
                  text: `The user didn't approve ${creating ? 'making this bot' : 'this change'}, so nothing changed. Don't try again another way: ask what they'd like instead.`,
                  step: { tool: 'team_bot', label: creating ? `Make the bot ${patch.name}` : `Change ${before!.name}`, ok: false, denied: true }
                } satisfies TeamResult
              const bot = sync((d) => {
                if (creating) return d.createBot(patch)
                d.updateBot(before!.id, patch)
                return d.getBot(before!.id)!
              })
              broadcaster.send({ type: 'bots' })
              pushPresence()
              return {
                ok: true,
                text: creating
                  ? `Made the bot ${bot.name}. It is on your team now: hand it work with start_job. The user can change it in Settings › Bots.`
                  : `Changed ${bot.name}. Its replies from now on run with the change; one running now finishes as it started.`,
                step: { tool: 'team_bot', label, ok: true, detail: lines[0] }
              } satisfies TeamResult
            })
          ),

        setApprover: async (ctx, input) => {
          const { me, place } = deps.who(ctx)
          if (!me.isPrimary || place === 'own') return fail('Only the primary bot approves for the user, from its chat with them or a job’s shared thread.')
          const job = input.thread || !input.everywhere ? sync((d) => jobFor(d, ctx, input.thread)) : null
          if (input.thread && !job) return fail(`No unique job matches “${input.thread}”. Use its id from list_jobs.`)
          // Not about one job (or said outside any): it holds everywhere, on new jobs and threads too.
          const everywhere = !job
          if (input.words === null) {
            if (everywhere) {
              sync((d) => d.setStandingApprover(null))
              broadcaster.send({ type: 'bots' })
              return { ok: true, text: 'Approvals everywhere go to the user again.', step: { tool: 'team_approver', label: 'Approvals go to you again', ok: true } }
            }
            if (job.approvesForUser) sync((d) => d.setJobApprover(job.id, null))
            changed(job.threadId)
            const standing = sync((d) => d.primaryBot().approvesForUser)
            return {
              ok: true,
              text: `Approvals on “${job.title}” go to the user again.${standing ? ' You still approve for them everywhere else, as they asked: everywhere: true takes that back too.' : ''}`,
              step: { tool: 'team_approver', label: `Approvals on “${job.title}” go to you again`, ok: true }
            }
          }
          // Only on the user's own words, from their own recent messages here: never a bot's, never made up.
          const said = sync((d) => {
            const reply = d.getMessage(ctx.messageId)
            const theirs = (end: readonly Message[]) => end.filter((m) => m.role === 'user' && !m.authorBotId)
            const lineage = reply?.parentId ? d.lineageUntil(reply.parentId, (end) => theirs(end).length >= 6) : []
            return theirs(lineage).slice(-6).map((m) => m.content)
          })
          const words = input.words.trim()
          if (!userSaid(words, said))
            return fail(
              "Turn this on only when the user has told you, in their own words, that you may approve things for them. Copy those words exactly into user_words (a few words at least). If they haven't said so, don't turn it on: they'll approve each request themselves."
            )
          if (everywhere) {
            sync((d) => d.setStandingApprover(words))
            broadcaster.send({ type: 'bots' })
            return {
              ok: true,
              text: "You now approve for the user everywhere: the approvals their bots ask for, on every job and thread (new ones too), come to you first. You'll approve what their words and the task cover; the rest, and anything irreversible, still goes to them. They can take it back at any time, by telling you or from a thread's bar.",
              step: { tool: 'team_approver', label: `${me.name} approves for you everywhere`, ok: true, detail: words.slice(0, 120) }
            }
          }
          sync((d) => d.setJobApprover(job.id, words))
          changed(job.threadId)
          return {
            ok: true,
            text: `You now approve for the user on “${job.title}”: its bots' approvals come to you first. You'll approve what their words and the task cover; the rest, and anything irreversible, still goes to them. They can hand approvals back at any time, by telling you or from the job's bar.`,
            step: { tool: 'team_approver', label: `${me.name} approves for you on “${job.title}”`, ok: true, detail: words.slice(0, 120) }
          }
        },

        listJobs: async () => {
          const { jobs, bots, presence } = sync((d) => ({ jobs: d.listJobs(), bots: d.listBots(), presence: currentPresence() }))
          const name = (id: string | null) => bots.find((b) => b.id === id)?.name ?? 'nobody'
          const open = jobs.filter((j) => j.status === 'open').slice(0, LIST_OPEN)
          const lines = open.map((j) => {
            const on = sync((d) => d.botsOnJob(j.id)).map((b) => `${name(b.botId)} (${presence[b.botId] ?? 'idle'})`)
            return `- ${j.title} [id ${j.id}] · owner ${name(j.ownerBotId)} · bots: ${on.join(', ') || 'none'}${j.summary ? ` — ${j.summary}` : ''}`
          })
          return { ok: true, text: lines.length ? `Open jobs:\n${lines.join('\n')}` : 'There are no open jobs.', step: { tool: 'team_list_jobs', label: 'Looked over the jobs', ok: true } }
        }
      }

      // The primary always needs delegation tools, even with no other bots.
      chat.provideTools((session: Session) =>
        session.kind === 'primary' || (session.botId && sync((d) => d.listBots().length) > 1) ? [teamModule(deps, session.effort)] : []
      )

      /** Report a worker’s reply to the sender, then let Chat drain held turns. */
      const report = (messageId: string, status: MessageStatus, limited = false) =>
        Effect.gen(function* () {
          const wasAsking = asking.delete(messageId)
          const info = sync((d) => {
            const reply = d.getMessage(messageId)
            const thread = reply ? d.getSession(reply.sessionId) : undefined
            if (!reply || !thread || thread.kind !== 'worker' || !thread.jobId || !thread.botId) return null
            const job = d.getJob(thread.jobId)
            const bot = d.getBot(thread.botId)
            // Who asked: the nearest turn that wasn't a report (answering a report reports to whoever asked before it).
            const askedIn = (end: readonly Message[]) => end.findLast((m) => m.role === 'user' && m.post?.kind !== 'report')
            const lineage = reply.parentId ? d.lineageUntil(reply.parentId, (end) => askedIn(end) !== undefined) : []
            const asked = askedIn(lineage)
            // A nested worker may have received the user's handover. Relay it with the
            // report without granting another bot control of the desktop.
            const replies = lineage.slice(asked ? lineage.indexOf(asked) + 1 : 0)
            let switchedMode = d.modeSwitch(messageId)
            for (let i = replies.length - 1; !switchedMode && i >= 0; i--) {
              const m = replies[i]!
              switchedMode = m.role === 'assistant' ? d.modeSwitch(m.id) : m.post?.switchedMode
            }
            const outcome = status === 'complete' && replies.some((m) => m.post?.outcome === 'stopped') ? 'stopped' : status
            const delivery: Delivery = { kind: 'report', outcome, switchedMode }
            const requester = asked?.authorBotId ? d.getBot(asked.authorBotId) : undefined
            const files = (d.storedAttachmentsFor([reply.id]).get(reply.id) ?? []).map((a) => a.id)
            // A wake-up the bot scheduled for itself (services/Scheduler.ts): no one asked.
            const selfWake = !!asked && d.isSelfWake(asked.id)
            return job?.threadId && bot ? { reply, job, bot, requester, files, selfWake, delivery } : null
          })
          if (!info) return
          const { reply, job, bot, requester, files, selfWake, delivery } = info
          // Quitting cuts replies off; they report when continued. A reply that asked another bot
          // reports once the answer is in.
          // Paused at a usage limit, it goes on by itself at the reset, and reports when it ends.
          if (!requester || limited || status === 'interrupted' || status === 'streaming' || (wasAsking && status === 'complete')) {
            if (wasAsking && limited) asking.add(messageId)
            return pushPresence()
          }
          const said = reportText(reply.content)
          const text =
            status === 'complete'
              ? said || `${bot.name} finished without saying anything.`
              : status === 'paused'
                ? `${bot.name} paused: ${reply.error ?? 'it seemed stuck.'}${said ? `\n\nSo far:\n${said}` : ''}`
                : status === 'error'
                  ? `${bot.name}'s reply stopped on an error: ${reply.error ?? 'something went wrong.'}\n\nIts work so far is kept in its thread. To pick it up, message ${bot.id === requester.id ? 'the job' : bot.name} asking it to carry on: it continues from where it stopped.${said ? `\n\nSo far:\n${said}` : ''}`
                  : `${bot.name} was stopped.${said ? `\n\nSo far:\n${said}` : ''}`
          if (selfWake) {
            // A scheduled self-wake has no requester. Posting it back would start a loop.
            post(job, bot, text, { ...delivery, to: bot.id, state: null }, false, files)
            changed(job.threadId)
          } else if (!requester.isPrimary && bounced(job, bot, requester, text, 'report')) {
            changed(job.threadId, sync((d) => d.primarySession().id))
          } else {
            post(job, bot, text, { ...delivery, to: requester.id, state: null }, false, files)
            const back = requester.isPrimary
              ? yield* toPrimaryOn(job, bot, reply.sessionId, text, delivery, files)
              : (yield* deliver(job, bot, requester, text, delivery, files))?.id
            changed(job.threadId, back)
          }
          pushPresence()
        }).pipe(quiet("A worker's report failed", undefined))
      const offEnd = chat.onReplyEnd(({ messageId, status, limited }) => void Effect.runFork(report(messageId, status, limited)))
      yield* Effect.addFinalizer(() => Effect.sync(offEnd))

      const resume = Effect.gen(function* () {
        // Posts made for a worker that never reached its thread (the app stopped in between): every
        // post before the newest turn a bot sent the thread was delivered, as they go in order.
        const going = new Set<string>()
        const workers = yield* db.use((d) => d.workerThreads())
        for (const thread of workers) {
          const unread = yield* db.use((d) => {
            const job = d.getJob(thread.jobId!)
            if (!job?.threadId || !d.getBot(thread.botId!)) return []
            return d.postsFor(job.threadId, thread.botId!, Math.max(d.lastPostSeq(job.threadId, thread.botId!), d.lastBotTurnSeq(thread.id)))
          })
          for (const { message } of unread) {
            const turn = yield* chat
              .queue({ sessionId: thread.id, text: message.content, from: message.authorBotId!, post: { ...message.post, kind: message.post?.kind ?? 'message', to: thread.botId!, state: null } })
              .pipe(Effect.orElseSucceed(() => null))
            if (turn?.started) going.add(thread.id)
          }
        }
        for (const id of yield* db.use((d) => d.heldThreads())) if (yield* chat.drain(id).pipe(Effect.orElseSucceed(() => false))) going.add(id)
        changed(...going)
        pushPresence()
        return going.size
      })

      const wake = (input: WakeInput) =>
        Effect.gen(function* () {
          const fail = (message: string) => Effect.fail(new InvalidInput({ message }))
          const { bot, from, primary } = sync((d) => {
            const bot = d.getBot(input.botId)
            return { bot, from: (input.fromBotId ? d.getBot(input.fromBotId) : undefined) ?? bot, primary: d.primaryBot() }
          })
          if (!bot || !from) return yield* fail('Its bot is gone.')
          // No job, set in the primary's chat with the user (a watch set there): back into that chat.
          const chatSession = !input.jobId && input.sessionId ? sync((d) => d.getSession(input.sessionId!)) : undefined
          if (chatSession?.kind === 'primary') {
            if (!bot.isPrimary) return yield* fail('Only the primary bot is woken in its chat.')
            const turn = yield* chat.queue({ sessionId: chatSession.id, text: input.text, from: from.id, post: { kind: 'message', to: bot.id, state: null }, via: chatSession.id })
            changed(chatSession.id)
            pushPresence()
            return { messageId: turn.messageId, jobId: null, threadId: chatSession.id }
          }
          if (!input.jobId) {
            const job = sync((d) => d.transaction(() => {
              const { job } = d.createJob({ title: titleFrom(input.title?.trim() || input.text), botId: bot.id, threadBotId: primary.id })
              // A recurring schedule takes the current composer choices each time it creates a job.
              if (bot.isPrimary && from.id === bot.id) {
                const composer = d.primarySession()
                const worker = d.workerThread(job.id, bot.id, true)!
                d.updateSession(worker.id, { model: composer.model ?? bot.model, effort: composer.effort })
              }
              return job
            }))
            post(job, from, input.text, { kind: 'task', to: bot.id, state: null })
            const thread = yield* deliver(job, from, bot, input.text, { kind: 'task' })
            if (!thread) return yield* fail("The new job's thread couldn't be opened.")
            changed(job.threadId, thread.id)
            pushPresence()
            return { messageId: thread.messageId, jobId: job.id, threadId: thread.id }
          }
          const job = sync((d) => d.getJob(input.jobId!))
          if (!job?.threadId) return yield* fail('Its job is gone.')
          const target = sync((d) => {
            const given = input.sessionId ? d.getSession(input.sessionId) : undefined
            if (given && given.jobId === job.id && given.kind !== 'primary') return given
            if (bot.isPrimary) return d.workerThread(job.id, bot.id) ?? d.getSession(job.threadId!)
            return d.workerThread(job.id, bot.id, true)
          })
          if (!target) return yield* fail("The bot's thread on the job couldn't be opened.")
          const post_: Post = { kind: 'message', to: bot.id, state: null }
          // A bot's own thread hears it as a message posted in the job's shared thread; the shared
          // thread (where the primary answers the user directly) gets it as a turn of its own.
          if (target.kind === 'worker') post(job, from, input.text, post_)
          const turn = yield* chat.queue({ sessionId: target.id, text: input.text, from: from.id, post: post_ })
          changed(job.threadId, target.id)
          pushPresence()
          return { messageId: turn.messageId, jobId: job.id, threadId: target.id }
        })

      const bots = db.use((d) => d.listBots())
      return Team.of({
        wake,
        presence: db.use(presenceWith),
        detail: (jobId) =>
          db.require('Job', (d) => {
            const job = d.getJob(jobId)
            if (!job) return undefined
            const bots = d.botsOnJob(jobId).map((b) => b.threadId ? { ...b, worker: d.workerSettings(b.threadId) } : b)
            return { job, bots, notes: d.jobNotes(jobId), schedules: d.listSchedules({ jobId }) }
          }),
        createBot: (patch) => db.use((d) => d.createBot(patch)).pipe(Effect.andThen(bots), Effect.tap(() => Effect.sync(pushPresence))),
        removeBot: (id) =>
          Effect.gen(function* () {
            for (const r of chat.running().filter((r) => r.botId === id)) yield* chat.stop(r.messageId)
            yield* db.use((d) => d.deleteBot(id))
            changed()
            broadcaster.send({ type: 'schedules' })
            pushPresence()
            return yield* bots
          }),
        setPrimary: (id) =>
          db.use((d) => d.setPrimary(id)).pipe(Effect.andThen(bots), Effect.tap(() => Effect.sync(() => (changed(), pushPresence())))),
        resume
      })
    })
  )
}
