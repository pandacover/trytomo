// Ordered from least to most reasoning. A model may support only a subset.
export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]
export const effortNames: Record<Effort, string> = {
  none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max'
}

export interface ChatModel {
  id: string
  name: string
  note: string
  /** Absent on ordinary API-key catalogs. An explicit empty list means no reasoning parameter. */
  efforts?: Effort[]
}

/** Startup and offline choices. A successful /models response replaces these in its entirety. */
export const MODELS: readonly ChatModel[] = [
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', note: 'For complex tasks' },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', note: 'For complex tasks' },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', note: 'Fast and capable, for most chats' },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', note: 'For quick tasks' },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', note: '' },
  { id: 'gpt-6-astra', name: 'GPT-6 Astra', note: '' }
]

export const DEFAULT_MODEL = 'gpt-6.2-sol'
export const SMALL_MODEL = 'gpt-6-luna'

// Accept new slugs and fine-tunes without an allowlist of model generations. Older chats may
// contain Claude or OpenRouter (provider/model) identifiers which must still fall back.
export const isOpenAIModel = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-zA-Z0-9][\w.:-]{0,255}$/.test(id) && !/^(claude|gemini|deepseek|mistral)(-|$)/i.test(id)

export const modelName = (id: string) => MODELS.find((m) => m.id === id)?.name ?? id

/** Computer work favors short turns unless the user explicitly sets a thread's effort. */
export const computerEffort = (model: string): 'low' | 'medium' => (/luna|sol/i.test(model) ? 'low' : 'medium')
export const lowerEffort = (a: Effort, b: Effort): Effort => (EFFORTS.indexOf(a) <= EFFORTS.indexOf(b) ? a : b)

/** The API-key list only supplies ids. Prefer the plan's explicit levels whenever supplied. */
export const modelEfforts = (id: string, advertised?: readonly Effort[]): readonly Effort[] => {
  if (advertised) return advertised
  const base = id.replace(/^ft:([^:]+):.*/, '$1')
  if (/^(gpt-[34]o?|chatgpt-4o?)(?:[.-]|$)/.test(base)) return []
  if (/^(o1-pro|o3-pro|gpt-5-pro)(-|$)/.test(base)) return ['high']
  if (/^o\d/.test(base)) return ['low', 'medium', 'high']
  if (/^gpt-5(-|$)/.test(base)) return ['minimal', 'low', 'medium', 'high']
  if (/^gpt-5\./.test(base)) return ['none', 'low', 'medium', 'high', 'xhigh']
  if (/luna/.test(base)) return ['none', 'low', 'medium', 'high', 'xhigh', 'max']
  return ['low', 'medium', 'high', 'xhigh', 'max']
}

/** Use a supported level when switching models, including one-off calls asking for no thinking. */
export const supportedEffort = (levels: readonly Effort[], requested: Effort) =>
  levels.findLast((level) => EFFORTS.indexOf(level) <= EFFORTS.indexOf(requested)) ?? levels[0]
