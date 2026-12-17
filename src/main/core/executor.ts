import { randomUUID } from 'node:crypto'
import { Effect } from 'effect'
import { computerEffort, isOpenAIModel, lowerEffort } from '@shared/models'
import { Agent, type PromptBlock, type ReplyHooks, type ReplyRequest } from '../agent/driver'
import type { ToolModuleFactory } from '../agent/module'
import { decide, type Decision } from '../agent/rules'
import { ComputerUse, modeTag } from '../computer'
import { WRITING_GUIDELINES } from '../guidelines'
import { Attachments } from '../services/Attachments'
import { authWith } from '../services/Chat'
import { Db } from '../services/Db'
import { SettingsStore } from '../services/SettingsStore'
import type { CoreExecutor } from './contracts'

const instructions = {
  chat: 'Answer the user directly. You have only this request and no tools or desktop access.',
  background: 'Complete this independent background task using the supplied information. You have no tools or desktop access. State any limits on what you can verify.',
  desktop: 'Apply the user’s corrections in order, with the latest taking precedence. Verify each edit against the live result. If you cannot verify the target or outcome, stop and explain what remains uncertain.'
}

export const makeCoreExecutor = Effect.gen(function* () {
  const db = yield* Db
  const agent = yield* Agent
  const computer = yield* ComputerUse
  const settingsStore = yield* SettingsStore
  const attachments = yield* Attachments

  const execute: CoreExecutor = async attempt => {
    const { signal, sessionId, kind, attachmentIds } = attempt
    signal.throwIfAborted()
    const desktop = kind === 'desktop'
    if (!desktop && attachmentIds.length) throw new Error('Point is only available for desktop tasks.')
    if (desktop && !computer.supported) throw new Error('Computer use is unavailable on this desktop.')

    const messageId = randomUUID()
    let endDesktop: (() => Promise<void>) | undefined
    let unsubscribe: (() => void) | undefined
    const activity = (label: string | null) => {
      if (!signal.aborted) attempt.activity(label)
    }
    const run = Effect.gen(function* () {
      const bot = yield* db.use(d => d.primaryBot())
      if (!attempt.bindOwner(bot.id)) throw new Error('The primary bot changed. Start a new task to continue.')
      if (desktop && !bot.modules.includes('computer')) throw new Error('Turn on Computer for the primary bot in Settings › Bots.')
      const currentRule = (name: string, input: Record<string, unknown>): Decision => {
        // Neither a change of primary nor a failed lookup can transfer authority.
        const current = Effect.runSync(db.use(d => d.getBot(bot.id)).pipe(Effect.orElseSucceed(() => undefined)))
        if (signal.aborted || !current?.isPrimary || !current.modules.includes('computer'))
          return { verdict: 'block', rule: null, title: '', detail: '', reason: 'Computer access is no longer available.' }
        return decide(current, name, input)
      }
      const screenAccess = () => currentRule('mcp__computer__look_at_screen', {}).verdict
      if (desktop && screenAccess() === 'block') throw new Error('Screen access is blocked by the current rules.')
      const settings = yield* settingsStore.get
      const auth = yield* authWith(settingsStore)(settings)
      const model = isOpenAIModel(bot.model) ? bot.model : settings.defaultModel
      const effort = bot.effort ?? settings.effort
      const prompt: PromptBlock[] = []
      if (attachmentIds.length) {
        // Point contains screen data before the first tool call. An approval
        // covers only this selection, never subsequent captures or input.
        let approved = false
        if (screenAccess() === 'ask') {
          approved = yield* computer.ask(
            { sessionId, messageId }, 'Share this Point mark?', 'Send the selected screen area and target details to the model for this task.'
          )
          if (!approved) throw new Error('Sharing the Point mark was denied.')
        }
        const checkAccess = () => {
          const verdict = screenAccess()
          if (verdict === 'block' || (verdict === 'ask' && !approved))
            throw new Error('Screen access is required to share a Point mark.')
        }
        checkAccess()
        // Admission authenticated this exact Point selection. Never expand it
        // by filename, session history or other pending uploads.
        const selected = yield* db.use(d => attachmentIds.map(id => {
          const file = d.getAttachment(id)
          if (!file || file.messageId !== null || (file.kind !== 'image' && file.kind !== 'text'))
            throw new Error('That Point mark is unavailable. Point at the target again.')
          return file
        }))
        prompt.push(...yield* attachments.toBlocks(selected))
        checkAccess()
      }
      prompt.push({ type: 'text', text: desktop ? modeTag('do', attempt.text) : attempt.text })
      for (const correction of attempt.corrections) prompt.push({ type: 'text', text: `User correction: ${correction}` })

      const direct: ToolModuleFactory = ctx => {
        signal.throwIfAborted()
        const module = computer.module(ctx, {
          direct: { revision: attempt.revision, window: attempt.targetWindow },
          intervention: () => signal,
          stop: attempt.stop,
          mode: () => 'do',
          decide: currentRule
        })
        endDesktop = module.end
        return module
      }
      if (desktop) {
        unsubscribe = computer.onDoing(event => {
          if (event.sessionId === sessionId && event.messageId === messageId) activity(event.doing?.label ?? null)
        })
      } else activity(kind === 'background' ? 'Working in the background' : 'Thinking')

      const request: ReplyRequest = {
        sessionId, messageId, model, auth,
        effort: desktop ? lowerEffort(effort, computerEffort(model)) : effort,
        instructions: [bot.instructions ?? settings.systemPrompt, WRITING_GUIDELINES, instructions[kind]].join('\n\n'),
        profile: '',
        prompt,
        session: { id: randomUUID(), persist: false, baseCost: 0, resume: null },
        modules: desktop ? [direct] : []
      }
      const hooks: ReplyHooks = {
        text: delta => {
          if (!signal.aborted) attempt.textDelta(delta)
        },
        retry: count => activity(count ? 'Reconnecting' : null),
        step: async () => {},
        attach: async () => {},
        checkpoint: () => {}
      }
      signal.throwIfAborted()
      const result = yield* Effect.tryPromise({
        try: () => agent.reply(request, hooks, signal),
        catch: cause => cause
      })
      if (result.paused) throw new Error(result.paused.reason)
    })

    try {
      // Interrupt the wait even if a provider ignores cancellation. The driver
      // also receives the original signal, fencing the module synchronously.
      await Effect.runPromise(run, { signal })
    } finally {
      unsubscribe?.()
      // Join the same idempotent cleanup as ComputerUse's abort listener. The
      // next revision must wait for native input release, even on driver timeout.
      await endDesktop?.()
    }
  }
  return execute
})
