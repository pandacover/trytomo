// Store tokens, client ID and host ID together in encrypted chatgpt.json. Never log them.
import { writeAtomic } from '../atomic'
import { existsSync, readFileSync } from 'node:fs'
import { Context, Effect, Layer } from 'effect'
import type { ChatGptAccount } from '@shared/types'
import { ConfigError, errorMessage } from '../errors'
import { ChatGptAuthError, ChatGptSession, type AuthDeps, type ChatGptCredentials, type CredentialStore, newHostId, signIn } from '../agent/runtime/chatgpt'
import type { SecretCipher } from './SettingsStore'

interface Saved {
  credentials: ChatGptCredentials | null
  clientId: string | null
  hostId: string
}

export const fileStore = (file: string, cipher: SecretCipher) => {
  let cache: Saved | null = null
  const read = (): Saved => {
    if (cache) return cache
    try {
      if (existsSync(file)) {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as { data?: string }
        if (typeof raw.data === 'string') return (cache = JSON.parse(cipher.decrypt(raw.data)) as Saved)
      }
    } catch {
      // Unreadable (another machine's keychain): start over, with a new host id.
    }
    return (cache = { credentials: null, clientId: null, hostId: newHostId() })
  }
  const write = (next: Saved) => {
    writeAtomic(file, JSON.stringify({ data: cipher.encrypt(JSON.stringify(next)) }) + '\n')
    cache = next
  }
  const store: CredentialStore & { hostId(): string } = {
    load: () => read().credentials,
    save: (c) => {
      const s = read()
      write({ ...s, credentials: c, clientId: c?.clientId ?? s.clientId })
    },
    clientId: () => read().clientId,
    hostId: () => {
      const s = read()
      if (!existsSync(file)) write(s)
      return s.hostId
    }
  }
  return store
}

export class ChatGpt extends Context.Service<
  ChatGpt,
  {
    readonly account: () => ChatGptAccount | null
    /** Opens the browser to sign in and waits for it (up to 5 minutes, or until cancel). */
    readonly signIn: Effect.Effect<ChatGptAccount, ConfigError>
    readonly cancel: () => void
    readonly signOut: Effect.Effect<void>
    readonly token: () => Promise<string>
    /** A new access token now: the API refused `stale` before its expiry time (the current one if a refresh already replaced it). */
    readonly refresh: (stale?: string) => Promise<string>
    /** The sign-in was refused by OpenAI (disconnected): drop it, so Settings asks to sign in again. */
    readonly invalidate: () => void
  }
>()('tomo/ChatGpt') {
  static readonly layer = (svc: ChatGpt['Service']) => Layer.succeed(ChatGpt, svc)
}

export const makeChatGpt = (file: string, cipher: SecretCipher, deps: AuthDeps): ChatGpt['Service'] => {
  const store = fileStore(file, cipher)
  const session = new ChatGptSession(store, deps)
  let pending: AbortController | null = null
  const account = (): ChatGptAccount | null => {
    const a = session.account()
    return a ? { email: a.email, plan: a.plan } : null
  }
  return ChatGpt.of({
    account,
    signIn: Effect.tryPromise({
      try: async () => {
        pending?.abort()
        const abort = (pending = new AbortController())
        const hints = session.hints()
        try {
          const c = await signIn(deps, {
            hostId: store.hostId(),
            clientId: session.clientId(),
            ...(hints?.email ? { loginHint: hints.email } : {}),
            signal: abort.signal
          })
          // Verification can still be awaiting shared signing keys after cancellation.
          if (abort.signal.aborted) throw new ChatGptAuthError('aborted', 'Sign-in was cancelled.')
          session.replace(c)
          return account()!
        } finally {
          if (pending === abort) pending = null
        }
      },
      catch: (cause) =>
        new ConfigError({
          message: cause instanceof ChatGptAuthError ? signInMessage(cause) : `Couldn't sign in with ChatGPT: ${errorMessage(cause)}`,
          cause
        })
    }),
    cancel: () => pending?.abort(),
    signOut: Effect.promise(() => session.signOut().catch(() => false)).pipe(Effect.asVoid),
    token: () => session.token(),
    refresh: (stale) => session.refreshNow(stale),
    invalidate: () => session.invalidate()
  })
}

export const signInMessage = (e: ChatGptAuthError) => {
  switch (e.code) {
    case 'access_denied':
      return 'Sign-in was cancelled in the browser.'
    case 'aborted':
      return 'Sign-in was cancelled.'
    case 'timeout':
      return 'Sign-in took too long. Try again.'
    case 'plan_not_granted':
      return "ChatGPT didn't grant Tomo use of your plan. Sign in again and allow it."
    case 'port_in_use':
      return "Tomo couldn't open a local port for the sign-in. Close other apps signing in to ChatGPT and try again."
    case 'network':
      return "Couldn't reach OpenAI to sign in. Check your connection and try again."
    default:
      return `Couldn't sign in with ChatGPT: ${e.message}`
  }
}
