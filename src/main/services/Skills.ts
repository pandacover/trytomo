// Skills (shared/skills.ts): the user records a stretch of a chat, Tomo drafts a skill from it, and
// the user reviews and saves it. Bots that have skills get find_skill and use_skill (agent/skills.ts),
// and a new task that seems to fit one gets a note in its turn (Chat.ts).
import { Context, Effect, Layer } from 'effect'
import { type Skill, type SkillDraft, cleanDraft, existingTemplate, hasSkillText, skillStepsLimit } from '@shared/skills'
import type { PathNode } from '@shared/types'
import { type ConfigError, type DbError, InvalidInput, type MissingApiKey, type NotFound, ProviderError } from '../errors'
import { Agent } from '../agent/driver'
import { judgeModel } from '../agent/judge'
import { isTopicStart } from '../agent/history'
import { isSensitive } from '../memory'
import { DRAFT_INSTRUCTIONS, draftPrompt, parseDraft, recordingTranscript, skillsModule, type SkillsAccess } from '../agent/skills'
import { Broadcaster, Chat, askWith } from './Chat'
import { Db } from './Db'
import { SettingsStore } from './SettingsStore'

type SkillsError = DbError | NotFound | InvalidInput | ProviderError | MissingApiKey | ConfigError

export interface DraftInput {
  sessionId: string
  latestRun?: boolean
  updateId?: string
  /** The last message shown when recording started: the recording is what came after it. Null: the whole chat. */
  fromMessageId: string | null
  /** What the user said the skill is for, if anything. */
  note?: string | null
}

export class Skills extends Context.Service<
  Skills,
  {
    readonly list: Effect.Effect<Skill[], DbError>
    /** A draft from the recorded part of a chat, for the user to review; nothing is saved. */
    readonly draft: (input: DraftInput) => Effect.Effect<SkillDraft, SkillsError>
    /** Saves a reviewed draft (new, or an edit of the skill with its id). */
    readonly save: (draft: SkillDraft) => Effect.Effect<Skill, DbError | NotFound | InvalidInput>
    readonly remove: (id: string) => Effect.Effect<void, DbError>
  }
>()('chat-v2/Skills') {
  static readonly layer = Layer.effect(
    Skills,
    Effect.gen(function* () {
      const db = yield* Db
      const chat = yield* Chat
      const settingsStore = yield* SettingsStore
      const agent = yield* Agent
      const broadcaster = yield* Broadcaster
      const ask = askWith(settingsStore, agent)

      const changed = () => broadcaster.send({ type: 'skills' })

      // Only a bot with skills gets the tools, so a bot without any has the same tools as before.
      const skillsOf = (sessionId: string) => Effect.runSync(db.use((d) => d.listSkills(d.botOf(sessionId).id)).pipe(Effect.orElseSucceed(() => [] as Skill[])))
      const access: SkillsAccess = {
        list: async (ctx) => skillsOf(ctx.sessionId),
        used: async (id) => {
          Effect.runSync(db.use((d) => d.markSkillUsed(id)).pipe(Effect.ignore))
          changed()
        }
      }
      chat.provideTools((session, _bot, task) => skillsOf(session.id).length ? [skillsModule(access, task)] : [])

      const draft = Effect.fn('Skills.draft')(function* (input: DraftInput) {
        const found = yield* db.require('Chat', (d) => {
          const session = d.getSession(input.sessionId)
          if (!session) return undefined
          const group = session.group
          if (input.latestRun && group?.run?.status !== 'complete') throw new Error('Choose a completed group discussion.')
          if (group?.run?.status === 'running') throw new Error('Wait for the discussion to finish before drafting a skill.')
          const update = input.updateId ? d.getSkill(input.updateId) : undefined
          if (input.updateId && (!group || !input.latestRun || update?.groupId !== session.id || update.templateId))
            throw new Error('Choose a workflow saved for this group.')
          // Group topics are linear. Only the recent end of a recording can fit into
          // the drafting prompt, so avoid materializing the full history and files.
          const path: PathNode[] = group ? d.activeTail(session, 96) : session.kind === 'primary' ? d.primaryPath(session.id) : d.activePath(session)
          const at = input.fromMessageId ? path.findIndex((n) => n.message.id === input.fromMessageId) : -1
          if (input.fromMessageId && at < 0 && (!group || d.getMessage(input.fromMessageId)?.sessionId !== session.id))
            throw new Error('The start of the recording is missing. Return to the original chat branch or start a new recording.')
          const boundary = group ? path.findLastIndex((n) => isTopicStart(n.message)) : -1
          const start = input.latestRun ? path.findLastIndex((n) => n.message.id === group?.run?.sourceId) : Math.max(at, boundary) + 1
          if (input.latestRun && (start <= boundary || path[start]?.message.role !== 'user'))
            throw new Error('The latest discussion is no longer available.')
          const recorded = path.slice(start).filter(({ message }) => !isTopicStart(message) && (!group || !message.post))
          // Streaming rows can still have empty content, or only a few tool
          // calls. Check their status before removing blank and failed replies.
          let streaming = recorded.some(({ message }) => message.status === 'streaming')
          const since = recorded[0]?.message.createdAt ?? 0
          const names = new Map(d.listBots().map((b) => [b.id, b.name]))
          const line = (m: PathNode['message']) => ({
            role: m.role,
            content: group ? m.content.split('\n').filter((s) => !isSensitive(s)).join('\n') : m.content,
            author: m.authorBotId ? (names.get(m.authorBotId) ?? null) : m.formerAuthor ?? null
          })
          const messages = recorded.filter(({ message }) => message.status === 'complete').map((n) => line(n.message))
          // Tomo's chat hands work off (start_job): the steps were taken in the jobs' threads, so
          // what those threads did while recording is read too, each under its job's name.
          if (session.kind === 'primary') {
            // The jobs its replies spoke of, and those started while recording (a report may not be in yet).
            const started = recorded.length > 0 ? d.listJobs().filter((j) => j.createdAt >= since).map((j) => j.id) : []
            const jobIds = [...new Set([...recorded.map((n) => n.jobId).filter((id): id is string => !!id), ...started])]
            for (const jobId of jobIds) {
              const job = d.getJob(jobId)
              for (const thread of d.jobThreads(jobId)) {
                const work = d.activePath(thread).filter(({ message }) => message.createdAt >= since && !isTopicStart(message))
                if (work.some(({ message }) => message.status === 'streaming')) streaming = true
                const done = work.filter(({ message }) => message.status === 'complete' && /\S/.test(message.content))
                if (done.length === 0) continue
                messages.push({ role: 'user', content: `(What was done on the job “${job?.title ?? thread.title}”, in ${thread.kind === 'shared' ? 'its shared thread' : `${names.get(thread.botId ?? '') ?? 'a bot'}'s thread`}:)`, author: 'Note' })
                messages.push(...done.map((n) => line(n.message)))
              }
            }
          }
          // Recorded with Tomo, the work was its bots': the skill is for every bot unless the user narrows it.
          return {
            messages, streaming, update, groupId: group ? session.id : undefined,
            botId: group || session.kind === 'primary' ? null : d.botOf(session.id).id, primaryModel: d.primaryBot().model
          }
        })
        const done = found.messages.filter((m) => hasSkillText(m.content))
        if (found.streaming)
          return yield* new InvalidInput({ message: 'A bot is still replying. Save the recording after it finishes.' })
        if (!done.length)
          return yield* new InvalidInput({ message: 'Nothing recorded yet. Ask for a task in this chat, then save after the reply.' })
        if (!done.some((m) => m.role === 'assistant'))
          return yield* new InvalidInput({ message: 'This recording needs a completed reply. Ask for the task in this chat and let it finish.' })
        const settings = yield* settingsStore.get
        const model = judgeModel(found.primaryModel ?? settings.defaultModel) ?? settings.defaultModel
        const instructions = found.groupId ? DRAFT_INSTRUCTIONS +
          '\nThis is a group workflow. Name the responsible member for each step, what to pass on, and when to ask the user or stop. Keep user corrections. Never infer permission to operate the computer. When revising an existing skill, preserve unaffected steps and apply the corrections from this discussion.' : DRAFT_INSTRUCTIONS
        const prior = found.update ? JSON.stringify({ name: found.update.name, when: found.update.when, steps: found.update.steps }) : ''
        const prompt = draftPrompt(recordingTranscript(done), input.note ?? null)
        const reply = yield* ask(model, instructions, prior ? `Existing skill to revise:\n${prior}\n\n${prompt}` : prompt, '120 seconds').pipe(
          Effect.catchTag('TimeoutError', () => Effect.fail(new ProviderError({ provider: 'OpenAI', message: 'Drafting the skill took too long. Try again.' })))
        )
        const parsed = parseDraft(reply, { botId: found.botId, sourceSessionId: input.sessionId })
        const clean = parsed && cleanDraft(parsed)
        if (!clean) return yield* new ProviderError({ provider: 'OpenAI', message: "Couldn't draft a skill from this recording. Try again, or write it in Settings › Skills." })
        return { ...clean, ...(found.groupId ? { groupId: found.groupId } : {}), ...(found.update ? { id: found.update.id } : {}) }
      })

      const save = Effect.fn('Skills.save')(function* (input: SkillDraft) {
        if (input.groupId !== undefined && (!input.groupId || input.botId !== null))
          return yield* new InvalidInput({ message: 'Choose a group or a bot for this skill.' })
        // An older client can omit the template ID on edits. Keep the stored identity
        // and apply its size limit before cleaning so an app guide cannot be truncated.
        const id = input.id
        const templateId = id ? yield* db.use((d) => d.getSkill(id)?.templateId) : input.templateId
        if (input.steps.length > skillStepsLimit(templateId)) return yield* new InvalidInput({ message: 'These steps are too long. Shorten them before saving.' })
        const clean = cleanDraft({ ...input, templateId })
        if (!clean) return yield* new InvalidInput({ message: 'A skill needs a name and steps.' })
        if (clean.botId && !(yield* db.use((d) => d.listBots().some((b) => b.id === clean.botId)))) {
          return yield* new InvalidInput({ message: 'That bot no longer exists.' })
        }
        // Check overlap and save in a single synchronous operation, including saves from other devices.
        const saved = yield* db.require('Skill', (d) => {
          if (templateId && existingTemplate(d.listSkills(), clean)) return 'duplicate' as const
          return d.saveSkill(clean)
        })
        if (saved === 'duplicate') return yield* new InvalidInput({ message: 'This bot already has this template. Edit the saved skill or choose a different bot.' })
        changed()
        return saved
      })

      return Skills.of({
        list: db.use((d) => d.listSkills()),
        draft,
        save,
        remove: (id) => db.use((d) => d.deleteSkill(id)).pipe(Effect.tap(() => Effect.sync(changed)), Effect.asVoid)
      })
    })
  )
}
