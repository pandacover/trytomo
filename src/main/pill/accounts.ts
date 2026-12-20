import { ChatGptAuthError, isTerminal } from '../agent/runtime/chatgpt'
import { computerAccount, ensureLogin, type ComputerAuth } from '../computer/auth'
import type { ChatGpt } from '../services/ChatGpt'
import type { VoiceBackend } from './voice'

const entry = { service: 'tomo-computer', name: 'elevenlabs-api-key' }

interface Ports {
  account: typeof computerAccount
  secrets: {
    get(options: typeof entry): Promise<string | null>
    set(options: typeof entry & { value: string, persist: 'local' }): Promise<void>
    delete(options: typeof entry): Promise<boolean>
  }
}

export interface AccountOptions {
  signal: AbortSignal
  backend?: VoiceBackend
  voice: boolean
  voiceError?: string
  apiKey?: string
  speechKey?: string
}

// Only status crosses the host boundary. Reading a profile never refreshes a
// token, launches OAuth, checks a key with ElevenLabs or enables a microphone.
export class Accounts {
  private readonly signal: AbortSignal
  private readonly backend: VoiceBackend
  private readonly voiceError?: string
  private account?: ChatGpt['Service']
  private pending?: AbortController
  private loading = true
  private saving = false
  private error = ''
  private source: 'none' | 'stored' | 'session' | 'environment' = 'none'
  private voice: boolean
  #key?: string
  #auth?: ComputerAuth

  constructor(options: AccountOptions, private readonly changed: () => void,
    private readonly ports: Ports = { account: computerAccount, secrets: Bun.secrets }) {
    if (options.apiKey) this.#auth = { kind: 'apiKey', key: options.apiKey }
    this.backend = options.backend ?? 'elevenlabs'
    if (this.backend === 'elevenlabs' && options.speechKey) {
      this.#key = options.speechKey
      this.source = 'environment'
    }
    this.voiceError = options.voiceError
    this.voice = options.voice
    options.signal.addEventListener('abort', () => this.cancel(), { once: true })
    this.signal = options.signal
  }

  get auth() { return this.#auth }
  get voiceEnabled() { return this.voice && !this.loading && !this.saving }
  get speechKey() { return this.voiceEnabled ? this.#key : undefined }
  get status() {
    return {
      chat: this.pending ? 'pending' : this.#auth?.kind === 'apiKey' ? 'api-key' : this.#auth ? 'signed-in' : 'out',
      backend: this.backend, voiceError: this.voiceError,
      key: this.source, voice: this.voice && !this.loading, error: this.error, loading: this.loading, saving: this.saving
    } as const
  }

  async init() {
    if (!this.#auth) {
      try {
        this.account = await this.ports.account()
        if (this.account.account()) this.useAccount(this.account)
      } catch {
        this.error = 'Could not open the ChatGPT profile. Check access to protected storage and try signing in.'
      }
    }
    if (this.backend === 'elevenlabs' && !this.#key) await this.loadKey()
    if (this.voice) this.enableVoice()
    this.loading = false
    this.changed()
  }

  private enableVoice() {
    this.voice = (this.backend === 'moonshine' || !!this.#key) && !this.voiceError
    if (this.voiceError) this.error = this.voiceError
    else if (!this.voice && !this.error) this.error = 'Add an ElevenLabs key before enabling voice.'
  }

  private async loadKey() {
    try {
      this.#key = await this.ports.secrets.get(entry) || undefined
      if (this.#key) this.source = 'stored'
    } catch {
      this.error = 'Could not read the ElevenLabs key. Check access to protected storage or add a key for this session.'
    }
  }

  // A rejected refresh must return the UI to sign-in without opening a
  // browser in the middle of a task or switching to API billing.
  private useAccount(account: ChatGpt['Service']) {
    const expired = () => {
      if (this.#auth !== auth) return
      this.#auth = undefined
      this.error = 'Your ChatGPT sign-in expired. Sign in again in Accounts.'
      this.changed()
    }
    const failed = (error: unknown): never => {
      if (isTerminal(error) || error instanceof ChatGptAuthError && error.code === 'plan_not_granted') {
        expired()
        throw new Error('Sign in again in Accounts.')
      }
      throw new Error('Could not refresh ChatGPT. Check your connection and try again.')
    }
    const auth: ComputerAuth = {
      kind: 'login',
      account: {
        token: () => account.token().catch(failed),
        refresh: stale => account.refresh(stale).catch(failed),
        invalidate: () => {
          if (this.#auth !== auth) return
          account.invalidate()
          expired()
        }
      }
    }
    this.#auth = auth
  }

  cancel() {
    if (!this.pending) return
    this.pending.abort()
    this.pending = undefined
    this.changed()
  }

  private async signIn() {
    if (this.#auth) return
    const attempt = this.pending = new AbortController()
    this.changed()
    try {
      const account = this.account ?? await this.ports.account()
      await ensureLogin(account, attempt.signal, true)
      if (attempt.signal.aborted) return
      this.account = account
      this.useAccount(account)
    } catch (error) {
      if (attempt.signal.aborted) return
      // OAuth responses and transport errors can include private details.
      const cause = error instanceof Error ? error.cause : undefined
      const code = cause instanceof ChatGptAuthError ? cause.code : undefined
      this.error = code === 'port_in_use' ? 'Close other ChatGPT sign-in windows and try again.'
        : code === 'network' ? 'Could not reach ChatGPT. Check your connection and try again.'
        : code === 'timeout' ? 'ChatGPT sign-in timed out. Try again.'
        : code === 'access_denied' ? 'ChatGPT sign-in was declined. Try again to connect your account.'
        : 'ChatGPT sign-in did not finish. Try again and allow plan access in your browser.'
    } finally {
      if (this.pending === attempt) {
        this.pending = undefined
        this.changed()
      }
    }
  }

  private async save(key: string) {
    // Accept printable HTTP header tokens without assuming a vendor prefix.
    if (!/^[!-~]+$/.test(key)) {
      this.error = 'Enter an ElevenLabs API key without spaces or line breaks.'
      return
    }
    try {
      await this.ports.secrets.set({ ...entry, value: key, persist: 'local' })
      this.source = 'stored'
    } catch {
      if (this.source === 'stored') {
        this.error = 'Could not replace the saved key. Check access to protected storage and try again.'
        return
      }
      this.source = 'session'
      this.error = 'Protected storage unavailable. This key will only work for this session.'
    }
    this.#key = key
  }

  private async remove() {
    const override = this.source === 'environment'
    if (this.source === 'stored') {
      try { await this.ports.secrets.delete(entry) }
      catch {
        this.error = 'Could not remove the saved key. Check access to protected storage and try again.'
        return
      }
    }
    this.#key = undefined
    this.source = 'none'
    if (override) await this.loadKey()
  }

  async action(action: string, value?: string) {
    if (this.signal.aborted) return
    if (action === 'cancel-login') return this.cancel()
    if (action === 'shortcut-error') {
      this.voice = false
      this.error = 'Could not start the voice shortcut. Check keyboard monitoring permissions and try again.'
      return this.changed()
    }
    if (this.loading || this.saving || this.pending) return
    if (this.backend === 'moonshine' && (action === 'save-key' || action === 'remove-key')) return
    if (action === 'save-key' && this.source === 'environment') return
    this.error = ''
    if (action === 'sign-in') return this.signIn()
    if (action === 'voice-on' || action === 'voice-off') {
      if (action === 'voice-on') this.enableVoice()
      else this.voice = false
    } else if (action === 'save-key' || action === 'remove-key') {
      if (action === 'remove-key') this.voice = false
      this.saving = true
      this.changed()
      if (action === 'save-key') await this.save(value?.trim() ?? '')
      else await this.remove()
      this.saving = false
    }
    this.changed()
  }
}
