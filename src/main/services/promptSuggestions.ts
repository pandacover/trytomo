import { Effect, FiberMap } from 'effect'
import type { StreamEvent } from '@shared/types'
import type { PromptSample } from '../agent/runtime'
import { hasSecretRef, scrubSecrets } from '../agent/secrets'
import type { UsageApi } from '../usage/Usage'
import type { Db } from './Db'
import type { SettingsStore } from './SettingsStore'

export function suggestionText(raw: string, previous: string) {
  const text = raw.trim()
  if (!/[\p{L}\p{N}]/u.test(text) || text.length > 240 || /[\r\n]/.test(text) || text.split(/\s+/).length >= 20) return null
  if (text.toLowerCase() === previous.trim().toLowerCase() || text === 'Review the shared files.') return null
  if (hasSecretRef(text) || scrubSecrets(text, 1) !== text) return null
  return text
}

export const makePromptSuggestions = (
  db: Db['Service'], settings: SettingsStore['Service'], send: (event: StreamEvent) => void, meter: UsageApi | null
) => Effect.gen(function* () {
  const running = yield* FiberMap.make<string>()
  // Account changes and disabling the setting also invalidate replies still being written.
  let revision = 0
  const clear = Effect.gen(function* () {
    revision++
    send({ type: 'clearPromptSuggestions' })
    yield* FiberMap.clear(running)
  })

  const begin = (sessionId: string) => Effect.gen(function* () {
    const started = revision
    yield* FiberMap.remove(running, sessionId)
    return (messageId: string, previous: string, sample: PromptSample) => {
      const current = Effect.gen(function* () {
        if (revision !== started || !(yield* settings.get).promptSuggestionsEnabled) return false
        return yield* db.use(d => {
          const session = d.getSession(sessionId)
          return !!session && d.activeLeaf(session) === messageId && d.getMessage(messageId)?.status === 'complete'
        })
      })
      const predict = Effect.gen(function* () {
        if (!(yield* current)) return
        const startedAt = Date.now()
        const { model, text, cost } = yield* Effect.tryPromise(sample).pipe(Effect.timeout('15 seconds'))
        meter?.replyEnded({ sessionId, messageId, model, cost, startedAt, endedAt: Date.now() })
        const suggestion = suggestionText(text, previous)
        if (suggestion && (yield* current)) send({ type: 'promptSuggestion', sessionId, messageId, text: suggestion })
      })
      // Optional work must never delay the reply or report a provider error to the chat.
      return FiberMap.run(running, sessionId, predict.pipe(Effect.ignore, Effect.interruptible)).pipe(Effect.asVoid)
    }
  })
  return { begin, clear }
})
