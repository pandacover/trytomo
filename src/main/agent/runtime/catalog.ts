import { EFFORTS, isOpenAIModel, modelName, type ChatModel } from '@shared/models'
import { DEFAULT_BASE_URL } from './client'
import type { Options } from './types'

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'
const label = (v: unknown) => typeof v === 'string' ? v.trim().slice(0, 240) : ''

// An API key also lists models for separate endpoints. Keep snapshots and fine-tunes, but
// exclude known non-chat families and completion-only models. The plan has its own visibility.
const otherEndpoint = /^(?:whisper|tts|dall-e|sora|babbage|davinci|curie|ada|text-|omni-moderation|computer-use-preview)|(?:^|-)(?:embedding|realtime|audio|transcribe|tts|image|moderation|instruct|search-preview)(?:-|$)/i

export const parseCatalog = (body: unknown): ChatModel[] | null => {
  if (!record(body)) return null
  const plan = Array.isArray(body.models)
  const rows = plan ? body.models : body.data
  if (!Array.isArray(rows)) return null
  const models = new Map<string, ChatModel>()
  for (const row of rows) {
    if (!record(row) || (plan && row.visibility !== 'list')) continue
    const id = plan ? row.slug : row.id
    if (!isOpenAIModel(id) || models.has(id) || (!plan && otherEndpoint.test(id))) continue
    const levels = row.supported_reasoning_levels ?? row.supported_reasoning_efforts
    const efforts = Array.isArray(levels)
      ? EFFORTS.filter((e) => levels.some((l) => (record(l) ? l.effort : l) === e))
      : undefined
    models.set(id, {
      id,
      name: label(row.display_name) || modelName(id),
      note: label(row.description),
      ...(efforts ? { efforts } : {})
    })
  }
  const list = [...models.values()]
  if (!plan) list.sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }))
  return list
}

/** Use the same credentials, proxy and endpoint as replies. Never expose credentials or raw errors to a window. */
export const fetchCatalog = async (o: Options): Promise<ChatModel[] | null> => {
  const c = o.credentials
  if (!c) return null
  const url = (o.baseURL ?? process.env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '') + '/models'
  const signal = AbortSignal.timeout(10_000)
  const request = (token: string) => (o.fetch ?? fetch)(url, {
    cache: 'no-store',
    headers: { authorization: 'Bearer ' + token, accept: 'application/json', ...(o.clientApp ? { 'user-agent': o.clientApp } : {}) },
    signal
  })
  try {
    const token = c.kind === 'apiKey' ? c.key : await c.token()
    let response = await request(token)
    if (response.status === 401 && c.kind === 'chatgpt' && c.refresh) {
      await response.body?.cancel()
      response = await request(await c.refresh(token))
    }
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    return parseCatalog(await response.json())
  } catch {
    return null
  }
}
