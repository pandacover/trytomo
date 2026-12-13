// If ChatGPT refuses transcription, try a saved API key and then ElevenLabs.
// Video transcripts always use ElevenLabs for speaker labels, word timing and larger files.
import { Context, Effect, Layer } from 'effect'
import { InvalidInput, MissingApiKey, ProviderError, type ConfigError, errorMessage } from '../errors'
import { OPENAI_MAX_AUDIO_BYTES, SttError, transcribeWithOpenAI, type Bearer } from '../stt'
import { ChatGpt } from './ChatGpt'
import { ElevenLabs } from './ElevenLabs'
import { SettingsStore } from './SettingsStore'

export interface SpeechDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  userAgent?: string
}

export class Speech extends Context.Service<
  Speech,
  {
    readonly transcribe: (
      audio: Uint8Array<ArrayBuffer>,
      mime: string
    ) => Effect.Effect<string, ProviderError | MissingApiKey | ConfigError | InvalidInput>
  }
>()('chat-v2/Speech') {
  static readonly layer = (deps: SpeechDeps) =>
    Layer.effect(
      Speech,
      Effect.gen(function* () {
        const settings = yield* SettingsStore
        const chatgpt = yield* ChatGpt
        const eleven = yield* ElevenLabs

        const openAi = (audio: Uint8Array<ArrayBuffer>, mime: string, bearer: Bearer, model: string, language: string) =>
          Effect.tryPromise({
            try: (signal) =>
              transcribeWithOpenAI(audio, mime, { model, language, bearer, fetch: deps.fetch, signal, ...(deps.userAgent ? { userAgent: deps.userAgent } : {}) }),
            catch: (e) =>
              e instanceof SttError
                ? e
                : new ProviderError({ provider: 'OpenAI', message: `Could not reach OpenAI: ${errorMessage(e)}` })
          })

        const transcribe = Effect.fn('Speech.transcribe')(function* (audio: Uint8Array<ArrayBuffer>, mime: string) {
          const config = yield* settings.get
          if (config.sttProvider === 'elevenlabs') return yield* eleven.transcribe(audio, mime)
          if (audio.byteLength === 0) return yield* new InvalidInput({ message: 'No audio was recorded.' })
          if (audio.byteLength > OPENAI_MAX_AUDIO_BYTES) return yield* new InvalidInput({ message: 'Recording is too long to transcribe (over 25 MB).' })
          const view = yield* settings.view
          const signedIn = config.auth === 'login' && chatgpt.account() !== null
          const tries: Bearer[] = []
          if (signedIn) tries.push({ kind: 'chatgpt', token: chatgpt.token, refresh: chatgpt.refresh, invalidate: chatgpt.invalidate })
          if (view.hasOpenAIKey) tries.push({ kind: 'apiKey', key: yield* settings.apiKey('openai') })
          let last: SttError | ProviderError | null = null
          for (const bearer of tries) {
            const result = yield* openAi(audio, mime, bearer, config.sttModel, config.sttLanguage).pipe(Effect.result)
            if (result._tag === 'Success') return result.success
            last = result.failure
            // Only "these credentials may not" is worth another try; a network failure or a bad recording isn't.
            if (!(last instanceof SttError && last.refused)) break
          }
          if ((last === null || (last instanceof SttError && last.refused)) && view.hasElevenLabsKey) {
            if (last) yield* Effect.logWarning(`OpenAI transcription refused, using ElevenLabs: ${last.message}`)
            return yield* eleven.transcribe(audio, mime)
          }
          if (last === null) {
            return yield* new MissingApiKey({
              message: 'Voice input transcribes with OpenAI: sign in with ChatGPT or add an OpenAI API key in Settings (or an ElevenLabs key in Settings › Voice).'
            })
          }
          if (last instanceof ProviderError) return yield* last
          return yield* new ProviderError({
            provider: 'OpenAI',
            ...(last.status !== null ? { status: last.status } : {}),
            message:
              last.refused && signedIn && !view.hasOpenAIKey
                ? `Your ChatGPT sign-in can't transcribe voice (${last.message}). Add an OpenAI API key, or an ElevenLabs key in Settings › Voice.`
                : last.message
          })
        })

        return Speech.of({ transcribe })
      })
    )
}
