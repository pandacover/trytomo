import { writeAtomic } from '../atomic'
import { existsSync, readFileSync } from 'node:fs'
import { Context, Effect, Layer } from 'effect'
import { DEFAULT_MODEL, isOpenAIModel, EFFORTS } from '@shared/models'
import type { Settings, SettingsPatch, SettingsView } from '@shared/types'
import { ConfigError, MissingApiKey, errorMessage } from '../errors'
import { AppPaths } from './AppPaths'

export const DEFAULT_SETTINGS: Settings = {
  defaultModel: DEFAULT_MODEL,
  systemPrompt: 'You are a helpful, concise assistant. Format answers with Markdown.',
  effort: 'medium',
  auth: 'login'
}

export { EFFORTS }

/**
 * Merges whatever is in config.json over the defaults. Values of the wrong type fall back to the
 * default, and keys the app doesn't know (from earlier versions) are dropped.
 */
export const normalizeSettings = (raw: unknown): Settings => {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const str = (k: keyof Settings, fallback: string) => (typeof input[k] === 'string' ? (input[k] as string) : fallback)
  const model = str('defaultModel', '').trim()
  return {
    defaultModel: isOpenAIModel(model) ? model : DEFAULT_SETTINGS.defaultModel,
    systemPrompt: str('systemPrompt', DEFAULT_SETTINGS.systemPrompt),
    effort: EFFORTS.find((e) => e === input.effort) ?? DEFAULT_SETTINGS.effort,
    auth: input.auth === 'apiKey' ? 'apiKey' : 'login'
  }
}

/** The host provides encryption for saved API keys. */
export interface SecretCipher {
  encrypt(plain: string): string
  decrypt(cipher: string): string
}

export type KeyName = 'openai'

const KEY_NAMES: readonly KeyName[] = ['openai']
const ENV_KEYS: Record<KeyName, string> = { openai: 'OPENAI_API_KEY' }
const LABELS: Record<KeyName, string> = { openai: 'OpenAI' }

const configText = (settings: Settings) => JSON.stringify(settings, null, 2) + '\n'

export class SettingsStore extends Context.Service<
  SettingsStore,
  {
    readonly get: Effect.Effect<Settings, ConfigError>
    readonly view: Effect.Effect<SettingsView, ConfigError>
    readonly update: (patch: SettingsPatch) => Effect.Effect<SettingsView, ConfigError>
    readonly apiKey: (name: KeyName) => Effect.Effect<string, MissingApiKey | ConfigError>
  }
>()('tomo/SettingsStore') {
  static readonly layer = (cipher: SecretCipher) =>
    Layer.effect(
      SettingsStore,
      Effect.gen(function* () {
        const paths = yield* AppPaths

        const attempt = <A>(what: string, f: () => A) =>
          Effect.try({ try: f, catch: (cause) => new ConfigError({ message: `${what}: ${errorMessage(cause)}`, cause }) })

        // config.json is meant to be hand-editable, so it is re-read on every access.
        const readConfig = attempt('Could not read config.json', () => {
          if (!existsSync(paths.configFile)) {
            writeAtomic(paths.configFile, configText(DEFAULT_SETTINGS))
            return DEFAULT_SETTINGS
          }
          return normalizeSettings(JSON.parse(readFileSync(paths.configFile, 'utf8')))
        })

        const readSecrets = attempt('Could not read secrets.json', (): Partial<Record<KeyName, string>> => {
          if (!existsSync(paths.secretsFile)) return {}
          const raw = JSON.parse(readFileSync(paths.secretsFile, 'utf8')) as Record<string, unknown>
          const out: Partial<Record<KeyName, string>> = {}
          for (const name of KEY_NAMES) {
            const value = raw[name]
            if (typeof value === 'string' && value) out[name] = cipher.decrypt(value)
          }
          return out
        })

        const resolveKey = (secrets: Partial<Record<KeyName, string>>, name: KeyName) => secrets[name] || process.env[ENV_KEYS[name]] || ''

        const view = Effect.gen(function* () {
          const settings = yield* readConfig
          const secrets = yield* readSecrets
          return {
            settings,
            hasOpenAIKey: resolveKey(secrets, 'openai') !== '',
            configPath: paths.configFile
          } satisfies SettingsView
        })

        const update = Effect.fn('SettingsStore.update')(function* (patch: SettingsPatch) {
          if (patch.settings) {
            const current = yield* readConfig
            const next = normalizeSettings({ ...current, ...patch.settings })
            yield* attempt('Could not write config.json', () => writeAtomic(paths.configFile, configText(next)))
          }
          if (patch.openaiKey !== undefined) {
            const secrets = yield* readSecrets
            const next: Partial<Record<KeyName, string>> = { ...secrets }
            next.openai = patch.openaiKey.trim()
            yield* attempt('Could not write secrets.json', () => {
              const encrypted: Record<string, string> = {}
              for (const [k, v] of Object.entries(next)) if (v) encrypted[k] = cipher.encrypt(v)
              writeAtomic(paths.secretsFile, JSON.stringify(encrypted, null, 2) + '\n')
            })
          }
          return yield* view
        })

        const apiKey = Effect.fn('SettingsStore.apiKey')(function* (name: KeyName) {
          const key = resolveKey(yield* readSecrets, name)
          if (!key) {
            return yield* new MissingApiKey({ message: `Add your ${LABELS[name]} API key in Settings (or set ${ENV_KEYS[name]}).` })
          }
          return key
        })

        return SettingsStore.of({ get: readConfig, view, update, apiKey })
      })
    )
}
