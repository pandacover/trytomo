import { safeStorage } from 'electron'
import type { SecretCipher } from './services/SettingsStore'

export const cipher: SecretCipher = {
  encrypt: (plain) =>
    safeStorage.isEncryptionAvailable()
      ? `enc:${safeStorage.encryptString(plain).toString('base64')}`
      : `b64:${Buffer.from(plain).toString('base64')}`,
  decrypt: (value) =>
    value.startsWith('enc:')
      ? safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'))
      : Buffer.from(value.replace(/^b64:/, ''), 'base64').toString('utf8')
}
