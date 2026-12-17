import type { Effort } from './models'
export type { Effort }

export interface Usage {
  /** Every input token, cached or not. */
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** Input read from the prompt cache. */
  cachedTokens: number
  /** Input written to the prompt cache. */
  cacheWriteTokens?: number
  /** Thinking, counted in completionTokens. */
  reasoningTokens: number
  /** US dollars, as the agent runtime estimates them; null when not reported (a stopped reply). */
  cost: number | null
  /** Model calls behind the reply (more than one when it used tools). */
  requests: number
  /** Last call’s input plus output, including cached input. Older replies may omit it. */
  contextTokens?: number
  /** When the reply ended, in ms since the epoch: the prompt cache was last written then. */
  endedAt?: number
}

export interface NewAttachmentInput {
  name: string
  mime: string
  data: ArrayBuffer
}

export interface Settings {
  defaultModel: string
  systemPrompt: string
  effort: Effort
  auth: 'login' | 'apiKey'
}

export interface ChatGptAccount {
  email: string | null
  /** The ChatGPT plan (plus, pro, …), when the sign-in says. */
  plan: string | null
}

export interface SettingsView {
  settings: Settings
  hasOpenAIKey: boolean
  configPath: string
}

export interface SettingsPatch {
  settings?: Partial<Settings>
  /** undefined leaves the key untouched, an empty string clears it. */
  openaiKey?: string
}
