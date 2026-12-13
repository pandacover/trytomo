// A ChatGPT plan may refuse transcription. Signal refusal so Speech can try a saved key or ElevenLabs.
import { DEFAULT_BASE_URL } from './agent/runtime/client'
import { requestWithRetry } from './http'

export const OPENAI_STT_MODEL = 'gpt-4o-transcribe'
export const ELEVENLABS_STT_MODEL = 'scribe_v2'
/** OpenAI's upload limit for one transcription. */
export const OPENAI_MAX_AUDIO_BYTES = 25 * 1024 * 1024
/** One try at a voice note (seconds of speech). */
const VOICE_TIMEOUT_MS = 2 * 60_000

export const isElevenLabsModel = (model: string) => /^scribe/i.test(model.trim())

export const extensionFor = (mime: string) =>
  mime.includes('webm') ? 'webm' : mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : mime.includes('wav') ? 'wav' : mime.includes('mpeg') ? 'mp3' : 'audio'

/** OpenAI takes ISO 639-1 (two letters); anything else ("eng", "English") is left to detection. */
export const openAiLanguage = (language: string) => (/^[a-z]{2}$/i.test(language.trim()) ? language.trim().toLowerCase() : null)

export type Bearer =
  | { kind: 'apiKey'; key: string }
  | { kind: 'chatgpt'; token: () => Promise<string>; refresh?: (stale: string) => Promise<string>; invalidate?: () => void }

export interface OpenAiSttOptions {
  model: string
  language: string
  bearer: Bearer
  fetch: (url: string, init: RequestInit) => Promise<Response>
  baseURL?: string
  userAgent?: string
  signal?: AbortSignal
}

/** OpenAI answered, but not with a transcript. `refused`: the credentials may not do this (401, 403, 404). */
export class SttError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly refused: boolean
  ) {
    super(message)
    this.name = 'SttError'
  }
}

const errorText = (status: number, body: string) => {
  try {
    const json = JSON.parse(body) as { error?: { message?: string; code?: string } }
    if (json?.error?.message) return { message: json.error.message, code: json.error.code ?? null }
  } catch {
  }
  return { message: body.slice(0, 300) || `HTTP ${status}`, code: null }
}

export const transcribeWithOpenAI = async (audio: Uint8Array<ArrayBuffer>, mime: string, o: OpenAiSttOptions): Promise<string> => {
  const url = `${(o.baseURL ?? process.env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')}/audio/transcriptions`
  const language = openAiLanguage(o.language)
  const form = () => {
    const f = new FormData()
    f.append('file', new Blob([audio], { type: mime }), `recording.${extensionFor(mime)}`)
    f.append('model', o.model)
    f.append('response_format', 'json')
    if (language) f.append('language', language)
    return f
  }
  /**
   * A ChatGPT sign-in that can't give a token (signed out, refresh refused) is these credentials
   * not doing it, like a 401: Speech falls back to an API key or ElevenLabs.
   */
  const signedIn = async <A>(f: () => Promise<A>): Promise<A> => {
    try {
      return await f()
    } catch (e) {
      throw new SttError(`ChatGPT sign-in: ${(e as Error)?.message ?? String(e)}`, null, true)
    }
  }
  let refreshed = false
  for (;;) {
    const bearer = o.bearer
    const token = bearer.kind === 'apiKey' ? bearer.key : await signedIn(() => bearer.token())
    const res = await requestWithRetry(
      (signal) =>
        o.fetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, ...(o.userAgent ? { 'user-agent': o.userAgent } : {}) },
          // A new body each try: a sent FormData stream can't be sent again.
          body: form(),
          signal
        }),
      { timeoutMs: VOICE_TIMEOUT_MS, ...(o.signal ? { signal: o.signal } : {}) }
    )
    if (res.ok) {
      let json: { text?: unknown } | null = null
      try {
        json = JSON.parse(res.text)
      } catch {
        throw new SttError('OpenAI sent a transcript that could not be read.', res.status, false)
      }
      return String(json?.text ?? '').trim()
    }
    const { message, code } = errorText(res.status, res.text)
    if (o.bearer.kind === 'chatgpt') {
      if (code === 'subscription_sharing_invalid_user') o.bearer.invalidate?.()
      else if (res.status === 401 && o.bearer.refresh && !refreshed) {
        refreshed = true
        const refresh = o.bearer.refresh
        await signedIn(() => refresh(token))
        continue
      }
    }
    throw new SttError(`OpenAI ${res.status}: ${message}`, res.status, res.status === 401 || res.status === 403 || res.status === 404)
  }
}
