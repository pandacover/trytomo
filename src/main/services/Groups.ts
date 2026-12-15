// A single, visible transcript. Each response receives only this topic and its own
// instructions, so model sessions and private conversations never cross participants.
import { Cause, Context, Effect, Exit, FiberMap, Layer, Option } from 'effect'
import { ARTIFACT_INSTRUCTIONS } from '@shared/artifacts'
import { isOpenAIModel, lowerEffort } from '@shared/models'
import type { Bot, GroupRun, GroupSend, Message, MessageStatus, Session, SessionView, Settings } from '@shared/types'
import { Agent, type Auth, type PromptBlock } from '../agent/driver'
import { isTopicStart } from '../agent/history'
import type { ToolModuleFactory } from '../agent/module'
import { decide as decideAccess } from '../agent/rules'
import { ComputerUse, decideMode, effortFor, modeTag } from '../computer'
import { type ConfigError, type DbError, type MissingApiKey, ProviderError, errorMessage, quiet } from '../errors'
import { addressedText, discussion, discussionOutput, groupHistory, groupInstructions, HISTORY_MESSAGES, PARALLEL_REPLIES } from '../groupDiscussion'
import { turnEvent } from '../turnEvent'
import { Usage } from '../usage/Usage'
import { Attachments } from './Attachments'
import { askWith, authWith, Broadcaster, Chat } from './Chat'
import { Db, type DbApi } from './Db'
import { makeGroupMemorySuggester } from './groupMemory'
import { groupSkills } from './groupSkills'
import { SettingsStore } from './SettingsStore'

type Request = { send: GroupSend } | { retry: string } | { continue: true }
type Started = Effect.Effect<SessionView, DbError | ConfigError | MissingApiKey>

const reserve = (d: DbApi, session: Session, bot: Bot, settings: Settings) => d.insertMessage({
  sessionId: session.id, parentId: d.activeLeaf(session), role: 'assistant', content: '', status: 'streaming',
  authorBotId: bot.id, model: isOpenAIModel(bot.model) ? bot.model : settings.defaultModel
})

/** Validate recipients, bind uploads and claim the first replies together. A competing
 * send or retry therefore sees either the old transcript or a running discussion. */
const begin = (d: DbApi, id: string, request: Request, settings: Settings, supported: boolean) => d.transaction(() => {
  const session = d.getSession(id)
  const group = session?.group
  if (!session || !group) throw new Error('Group not found')
  if (group.archived) throw new Error('Restore this group first.')
  if (group.run?.status === 'running' || d.streamingIds(id).length) throw new Error('Stop the current discussion before sending another message.')
  const members = group.memberIds.map((member) => {
    const bot = d.getBot(member)
    if (!bot) throw new Error('A group member no longer exists.')
    return bot
  })
  const member = (memberId: string) => {
    const bot = members.find((b) => b.id === memberId)
    if (!bot) throw new Error('Choose a bot in this group.')
    return bot
  }
  if (members.length < 2) throw new Error('Add another bot to this group before sending a message.')
  const lead = member(group.leadId)
  const input = 'send' in request ? request.send : null
  const previous = group.run
  const mode = input ? input.mode ?? (input.recipientIds?.length ? 'direct' : group.mode) : previous?.mode
  if (!mode || !['direct', 'roundtable', 'collaborate'].includes(mode)) throw new Error('Unknown group mode.')
  if ('continue' in request && mode !== 'collaborate') throw new Error('Only a collaborative discussion can continue.')
  // Computer access is granted for a single operator reply by this user message.
  // Retry, Continue, a role, a workflow or another speaker cannot restore a grant.
  const operator = input?.computer ? member(input.computer.operatorId) : null
  if (operator) {
    if (!supported) throw new Error('Computer use is unavailable on this device.')
    if (!operator.modules.includes('computer')) throw new Error('Choose a member with Computer enabled in Settings › Bots.')
    if (input?.recipientIds?.length && !input.recipientIds.includes(operator.id))
      throw new Error('The computer operator must be one of the recipients.')
  }

  if (input) {
    if (!input.text.trim() && !input.attachmentIds.length) throw new Error('Message is empty')
    if (new Set(input.attachmentIds).size !== input.attachmentIds.length) throw new Error('Choose each file once.')
    for (const file of input.attachmentIds) {
      const upload = d.getAttachment(file)
      if (!upload || (upload.messageId && d.getMessage(upload.messageId)?.sessionId !== id))
        throw new Error('Choose an available upload.')
    }
    const m = d.insertMessage({ sessionId: id, parentId: d.activeLeaf(session), role: 'user', content: input.text, status: 'complete' })
    d.bindAttachments(input.attachmentIds, m.id)
  }

  // This path is also returned to the caller. Read it once, even for a large roundtable.
  const path = d.activePath(session)
  const start = path.findLastIndex((n) => isTopicStart(n.message)) + 1
  const question = path.findLastIndex((n) => n.message.role === 'user')
  const source = path[question]?.message
  if (!source || question < start || (!input && source.id !== previous?.sourceId)) throw new Error('This discussion is no longer current.')
  const replyTo = input ? input.replyTo : previous?.replyTo
  const quote = replyTo ? path.findLast((n, i) => i >= start && i < question && n.message.id === replyTo)?.message : undefined
  if (replyTo && !quote) throw new Error('Choose a message from this topic.')

  let targets: Bot[]
  let cutoff = mode === 'collaborate' ? path.length : question
  if ('retry' in request) {
    const index = path.findLastIndex((n) => n.message.id === request.retry)
    const failed = path[index]?.message
    if (index <= question || !failed?.authorBotId || !['error', 'stopped', 'interrupted'].includes(failed.status) ||
        path.slice(index + 1).some((n) => n.message.authorBotId === failed.authorBotId))
      throw new Error('Only the latest failed reply from a member can be retried.')
    targets = [member(failed.authorBotId)]
    if (mode === 'collaborate') cutoff = index
  } else if (input?.recipientIds?.length) {
    if (mode !== 'direct') throw new Error('Use Direct to choose individual recipients.')
    targets = [...new Set(input.recipientIds)].map(member)
  } else if (mode === 'roundtable') {
    targets = members
  } else if (operator) {
    targets = [operator]
  } else if ('continue' in request && previous?.nextId && group.memberIds.includes(previous.nextId)) {
    targets = [member(previous.nextId)]
  } else {
    const author = mode === 'direct' && quote?.authorBotId
    targets = [author && group.memberIds.includes(author) ? member(author) : lead]
  }

  const history = path.slice(Math.max(start, cutoff - HISTORY_MESSAGES), cutoff).flatMap(({ message }) => message.id === source.id ? [] : [message])
  const names = new Map(members.map((b) => [b.id, b.name]))
  for (const m of [...history, quote]) {
    const author = m?.authorBotId
    if (author && !names.has(author)) names.set(author, d.getBot(author)?.name ?? m.formerAuthor ?? 'Former member')
  }
  const context = groupHistory(history, names, quote)
  const questionText = addressedText(source.content, targets) || 'Review the shared files.'
  const computerMode = operator ? input?.computer?.mode ?? decideMode(questionText, session.computerMode) : null
  if (computerMode) d.setGroupComputerMode(id, computerMode)
  const memory = settings.memoryModel ? d.groupMemoryPrompt(id, source.content) : ''
  const skillId = input ? input.skillId : previous?.skillId
  const skills = groupSkills(d, session, members, source.content, skillId)
  const run: GroupRun = {
    mode, status: 'running', reason: '', replies: 0, cost: null, sourceId: source.id,
    ...(skillId ? { skillId } : {}), ...(operator ? { operatorId: operator.id } : {}),
    ...(replyTo ? { replyTo } : {}), recipientIds: targets.map((b) => b.id)
  }
  d.setGroupRun(id, run)
  // Cost is reported at the end of a response. Serialize capped rounds to check it
  // before the next request. Otherwise keep up to three independent requests in flight.
  const concurrency = group.maxCost === null ? PARALLEL_REPLIES : 1
  const initial = targets.slice(0, concurrency).map((bot) => {
    const message = reserve(d, session, bot, settings)
    if (path.length) path.at(-1)!.message.activeChildId = message.id
    path.push({ message, siblingIds: [message.id], siblingIndex: 0 })
    return message
  })
  const files = [source, quote].flatMap((m) => m?.attachments.length ? [m.id] : [])
  const stored = [...d.storedAttachmentsFor(files).values()].flat()
  const view = { session: d.getSession(id)!, path }
  const round = { id, session, settings, group, run, members, lead, targets, context, source, initial, concurrency, stored, request,
    questionText, computerMode, memory, skills }
  return { view, round }
})

type Round = ReturnType<typeof begin>['round']

export class Groups extends Context.Service<Groups, {
  readonly send: (input: GroupSend) => Started
  readonly continue: (id: string) => Started
  readonly retry: (id: string, messageId: string) => Started
  readonly stop: (id: string) => Effect.Effect<void>
}>()('chat-v2/Groups') {
  static readonly layer = Layer.effect(Groups, Effect.gen(function* () {
    const db = yield* Db
    const agent = yield* Agent
    const attachments = yield* Attachments
    const settingsStore = yield* SettingsStore
    const broadcaster = yield* Broadcaster
    const chat = yield* Chat
    const computer = yield* ComputerUse
    const scope = yield* Effect.scope
    const suggest = makeGroupMemorySuggester(db, askWith(settingsStore, agent), settingsStore)
    const meter = Option.getOrNull(yield* Effect.serviceOption(Usage))
    const running = yield* FiberMap.make<string>()
    const stopping = new Set<string>()
    const stop = (id: string) => Effect.gen(function* () {
      if (!(yield* FiberMap.has(running, id))) return
      stopping.add(id)
      for (const reply of chat.computerSnapshot().runs) {
        if (reply.sessionId === id) yield* computer.stopReply(reply.messageId)
      }
      yield* FiberMap.remove(running, id).pipe(Effect.ensuring(Effect.sync(() => stopping.delete(id))))
    })
    const changed = (sessionId: string, run: GroupRun, groupTailId: string) =>
      broadcaster.send({ type: 'thread', sessionId, groupRun: { ...run }, groupTailId })

    // Only the computer module is shared with individual chats. Jobs, browser,
    // private memory and the other tool providers stay out of group replies.
    const operatorTools = (botId: string, mode: () => Session['computerMode']): ToolModuleFactory => (ctx) => {
      const current = () => Effect.runSync(db.use((d) => d.getBot(botId)))
      if (!current()?.modules.includes('computer')) throw new Error('This operator no longer has Computer enabled.')
      return computer.module(ctx, {
        mode,
        setMode: (value) => void Effect.runFork(chat.setComputerMode({ sessionId: ctx.sessionId, messageId: ctx.messageId, mode: value })),
        stop: () => void Effect.runFork(chat.stop(ctx.messageId)),
        decide: (name, args) => {
          // Re-read the operator's rules so a revocation takes effect mid-task.
          const bot = current()
          if (!bot?.modules.includes('computer') || name === 'mcp__computer__remember')
            return { verdict: 'block', title: '', detail: '', reason: 'This tool is unavailable in the group.' }
          const rule = decideAccess(bot, name, args)
          if (mode() === 'teach' && ((name === 'Bash' && rule.rule !== 'shell.read') || rule.rule === 'files.write'))
            return { verdict: 'block', title: '', detail: '', reason: 'In Show me mode, guide the user without making changes.' }
          return rule
        }
      })
    }

    const execute = (round: Round, auth: Auth) => {
      const { id, members, lead, targets, run, group, settings, source, context, request } = round
      let tail = round.initial.at(-1)!.id
      const deadline = Date.now() + group.timeoutSeconds * 1000
      const collaborating = run.mode === 'collaborate'
      const interrupted = () => stopping.has(id) || Date.now() >= deadline ? 'stopped' : 'interrupted'
      const spent = () => group.maxCost !== null && run.replies > 0 && (run.cost === null || run.cost >= group.maxCost)
      const budget = () => run.cost === null ? 'Cost unavailable for this budget' : 'Reached the spending limit'
      let failed = false
      let suggestion: Effect.Effect<void> | undefined

      const work = Effect.gen(function* () {
        const predict = yield* chat.suggestions.begin(id)
        // Encode files once, even when several models are answering concurrently.
        const blocks = yield* attachments.toBlocks(round.stored)
        const next = discussion(members, lead)
        let computerMode = round.computerMode

        const respond = Effect.fn('Groups.respond')(function* (bot: Bot, i: number, authorized: boolean) {
          let message = round.initial[i]
          if (!message) {
            message = yield* db.use((d) => d.transaction(() => reserve(d, round.session, bot, settings)))
            tail = message.id
            broadcaster.send({ type: 'thread', sessionId: id, groupReply: message, groupRun: { ...run } })
          }
          const { id: messageId, model } = message
          if (messageId === tail) suggestion = undefined
          const before = context.before()
          const after = context.after()
          const mode = authorized ? computerMode : null
          const prompt: PromptBlock[] = []
          if (round.memory) prompt.push({ type: 'text', text: round.memory })
          if (before) prompt.push({ type: 'text', text: 'Group context:\n' + before })
          prompt.push(...blocks, { type: 'text', text: mode ? modeTag(mode, round.questionText) : round.questionText })
          if ('continue' in request) prompt.push({ type: 'text', text: 'The user chose to continue this discussion. Build on the previous contributions.' })
          if (after) prompt.push({ type: 'text', text: 'Contributions to this request:\n' + after })
          const skill = yield* db.use((d) => round.skills.forBot(d, bot.id))
          if (skill.used) broadcaster.send({ type: 'skills' })
          const startedAt = Date.now()
          const output = discussionOutput(collaborating, (batch) => {
            // A single model delta can contain hundreds of lines of HTML.
            // Commit them together before advertising any offsets to other clients.
            const indices = Effect.runSync(db.use((d) => d.transaction(() => batch.map((text) => d.appendLine(messageId, text)))))
            batch.forEach((text, i) => broadcaster.send({ type: 'line', messageId, index: indices[i]!, text }))
          })
          const instructions = [
            bot.instructions ?? settings.systemPrompt, settings.artifactsEnabled ? ARTIFACT_INSTRUCTIONS : '',
            skill.instructions, groupInstructions(bot, members, lead.id, run.mode, group.roles, !!mode)
          ].filter(Boolean).join('\n\n')
          const owner = { sessionId: id, messageId }
          const activity = chat.groupActivity({ ...owner, botId: bot.id }, mode, stop(id))
          const effort = bot.effort ?? settings.effort
          let contribution: ReturnType<typeof output.end> | null = null
          yield* Effect.tryPromise({
            try: (signal) => agent.reply({
              sessionId: id, messageId, model: model!, effort: mode ? lowerEffort(effort, effortFor(model!)) : effort, instructions,
              profile: '', prompt, auth, modules: mode ? [operatorTools(bot.id, activity.mode)] : [],
              session: { id, resume: null, persist: false, baseCost: 0 }
            }, {
              // Only the last speaker of a successful round can offer a follow-up.
              promptSample: settings.promptSuggestionsEnabled && group.maxCost === null
                ? sample => { if (messageId === tail) suggestion = predict(messageId, source.content, sample) }
                : undefined,
              text: output.push, checkpoint: () => {}, step: output.step, tool: activity.tool, attach: async () => {},
              retry: (attempt) => broadcaster.send({ type: 'retrying', messageId, attempt })
            }, signal),
            catch: (e) => new ProviderError({ provider: 'OpenAI', message: errorMessage(e) })
          }).pipe(
            Effect.onExit((exit) => Effect.gen(function* () {
              if (mode) computerMode = activity.mode()
              activity.close()
              const result = output.end()
              const usage = Exit.isSuccess(exit) ? exit.value.usage : null
              const error = Exit.isFailure(exit)
                ? Cause.hasInterruptsOnly(exit.cause) ? null : errorMessage(Cause.squash(exit.cause))
                : result.answer || result.decision === 'pass' ? null : 'The bot returned no answer.'
              const status: MessageStatus = error ? 'error' : Exit.isFailure(exit) ? interrupted() : 'complete'
              if (status === 'complete') contribution = result
              else failed = true
              // Never present a partial total as the price of the whole discussion.
              const cost = usage?.cost != null && Number.isFinite(usage.cost) ? usage.cost : null
              run.cost = cost === null || (run.replies > 0 && run.cost === null) ? null : (run.cost ?? 0) + cost
              run.replies++
              const usageRun = { sessionId: id, messageId, model, startedAt, endedAt: Date.now(), cost }
              const lines = yield* db.use((d) => d.transaction(() => {
                d.setStatus(messageId, status, error)
                if (usage) d.setUsage(messageId, { ...usage, endedAt: usageRun.endedAt })
                if (!meter) d.addUsageRun({ ...usageRun, auth: auth.kind, cost: usageRun.cost ?? 0 })
                d.setGroupRun(id, run)
                return d.lineCount(messageId)
              }))
              meter?.replyEnded(usageRun)
              broadcaster.send({ type: 'done', messageId, status, error, usage, model, lines, groupRun: { ...run } })
            })),
            // A failed call ends this speaker's turn. Independent teammates still answer.
            Effect.catchTag('ProviderError', () => Effect.void)
          )
          return contribution as ReturnType<typeof output.end> | null
        })

        if (!collaborating || 'retry' in request) {
          yield* Effect.forEach(targets, (bot, i) => spent() ? Effect.void : respond(bot, i, bot.id === run.operatorId).pipe(Effect.asVoid),
            { concurrency: round.concurrency, discard: true })
          if (failed) return 'A reply failed'
          if (spent() && run.replies < targets.length) return budget()
          return targets.length === 1 ? 'Reply complete' : 'Everyone replied'
        }

        let speaker = targets[0]!
        let authorized = !!computerMode
        while (run.replies < group.maxReplies) {
          if (spent()) return budget()
          delete run.nextId
          const result = yield* respond(speaker, run.replies, authorized)
          if (!result) return 'A reply failed'
          const transfer = authorized && result.decision && typeof result.decision === 'object' ? result.decision.computer : null
          const action = next(speaker, result.answer, transfer ?? result.decision)
          if ('reason' in action) return action.reason
          if (result.answer) context.add(speaker.name, result.answer)
          authorized = false
          if (transfer !== null && run.replies < group.maxReplies && !spent()) {
            const candidate = members[transfer - 1]
            if (!candidate || candidate === speaker || !candidate.modules.includes('computer')) return 'Computer handoff unavailable'
            const approved = yield* computer.ask({ sessionId: id, messageId: tail },
              `Let ${candidate.name} use your computer?`,
              `${speaker.name} requested a handoff. ${candidate.name} would use its own permissions in ${computerMode === 'teach' ? 'Show me' : 'Do it for me'} mode for one reply. No screenshots are forwarded.`)
            if (!approved) return 'Computer handoff declined'
            run.operatorId = candidate.id
            authorized = true
          }
          speaker = action.speaker
          run.nextId = speaker.id
        }
        return 'Reached the reply limit'
      })

      return work.pipe(
        Effect.timeoutOption(group.timeoutSeconds * 1000),
        Effect.onExit((exit) => Effect.gen(function* () {
          if (Exit.isFailure(exit)) {
            run.status = Cause.hasInterruptsOnly(exit.cause) ? interrupted() : 'error'
            run.reason = run.status === 'error' ? errorMessage(Cause.squash(exit.cause)) : stopping.has(id) ? 'Stopped by you' : 'Discussion interrupted'
          } else if (Option.isNone(exit.value)) {
            run.status = 'stopped'
            run.reason = 'Reached the time limit'
          } else {
            run.status = failed ? 'error' : 'complete'
            run.reason = exit.value.value
          }
          // Includes rows claimed just before interruption or a failed file read.
          const status = run.status
          yield* db.use((d) => d.transaction(() => {
            for (const messageId of d.streamingIds(id)) d.setStatus(messageId, status, status === 'error' ? run.reason : null)
            d.setGroupRun(id, run)
          }))
          changed(id, run, tail)
          if (status === 'complete' && suggestion) yield* suggestion
          if (run.status === 'complete' && run.replies >= 2 && 'send' in request && settings.memoryModel && group.maxCost === null && !run.operatorId) {
            yield* Effect.forkIn(Effect.interruptible(suggest(settings.memoryModel, id, source.id,
              () => broadcaster.send({ type: 'group-memory', sessionId: id }))), scope)
          }
        })),
        quiet('Group discussion ended early', undefined)
      )
    }

    const start = (id: string, request: Request) => Effect.gen(function* () {
      const settings = yield* settingsStore.get
      const auth = yield* authWith(settingsStore)(settings)
      return yield* Effect.uninterruptible(Effect.gen(function* () {
        const { view, round } = yield* db.use((d) => begin(d, id, request, settings, computer.supported))
        yield* FiberMap.run(running, id, Effect.interruptible(execute(round, auth)))
        const tail = round.initial.at(-1)!.id
        if ('send' in request) broadcaster.send({ ...turnEvent(view), groupRun: { ...round.run }, groupTailId: tail })
        else changed(id, round.run, tail)
        return view
      }))
    })
    return Groups.of({
      send: (input) => start(input.sessionId, { send: input }),
      continue: (id) => start(id, { continue: true }),
      retry: (id, messageId) => start(id, { retry: messageId }),
      stop
    })
  }))
}
