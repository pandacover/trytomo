import { execFile, spawnSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { ChatGptAuthError, isTerminal } from '../agent/runtime/chatgpt'
import { makeChatGpt, type ChatGpt } from '../services/ChatGpt'
import { desktopPlatform } from './desktop'
import type { SecretCipher } from '../services/SettingsStore'

export type ComputerAuth =
  | { kind: 'login'; account: Pick<ChatGpt['Service'], 'token' | 'refresh' | 'invalidate'> }
  | { kind: 'apiKey'; key: string }

const ps = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']
const childOptions = () => {
  const env = { ...process.env }
  delete env.OPENAI_API_KEY
  return { windowsHide: true, timeout: 15_000, env }
}

// Keep URLs and credentials out of PowerShell source and diagnostics.
function openExternal(url: string) {
  console.log('Finish signing in to ChatGPT in your browser, then return to this terminal.')
  return new Promise<void>((resolve, reject) => {
    const windows = desktopPlatform() === 'windows'
    const command = windows ? 'powershell.exe' : '/usr/bin/open'
    const args = windows ? [...ps, "$ErrorActionPreference = 'Stop'; Start-Process -FilePath ([Console]::ReadLine())"] : [url]
    const p = execFile(command, args, childOptions(), error => {
      if (error) reject(new Error(`Could not open the sign-in page with ${command}.`))
      else resolve()
    })
    p.stdin?.on('error', () => {}).end(windows ? url + '\n' : undefined)
  })
}

// Use the Windows user's DPAPI protection from native Windows or WSL.
function dpapi(method: 'Protect' | 'Unprotect', input: string) {
  const result = spawnSync('powershell.exe', [...ps, `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $data = [Convert]::FromBase64String([Console]::ReadLine())
    $out = [Security.Cryptography.ProtectedData]::${method}($data, $null, 'CurrentUser')
    [Console]::Write([Convert]::ToBase64String($out))
  `], { input: input + '\n', encoding: 'utf8', ...childOptions() })
  if (result.status !== 0 || !result.stdout) throw new Error('Windows could not access the protected Tomo sign-in.')
  return result.stdout.trim()
}

export const windowsCipher: SecretCipher = {
  encrypt: value => dpapi('Protect', Buffer.from(value).toString('base64')),
  decrypt: value => Buffer.from(dpapi('Unprotect', value), 'base64').toString('utf8')
}

export function profileCipher(key: Buffer): SecretCipher {
  return {
    encrypt(plain) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
    },
    decrypt(value) {
      const data = Buffer.from(value, 'base64')
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      cipher.setAuthTag(data.subarray(12, 28))
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8')
    }
  }
}

export async function computerAccount() {
  const platform = desktopPlatform()
  const root = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'tomo-computer')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  let cipher = windowsCipher
  if (platform === 'macos') {
    const entry = { service: 'tomo-computer', name: 'chatgpt-profile-key' }
    let key = await Bun.secrets.get(entry)
    if (!key) {
      key = randomBytes(32).toString('base64')
      await Bun.secrets.set({ ...entry, value: key })
    }
    cipher = profileCipher(Buffer.from(key, 'base64'))
  }
  return makeChatGpt(join(root, 'chatgpt.json'), cipher, { openExternal })
}

// Finish OAuth before starting the desktop countdown. Never switch billing
// methods on a failed refresh or prompt for sign-in in the middle of a task.
export async function ensureLogin(account: ChatGpt['Service'], signal: AbortSignal, force = false) {
  signal.throwIfAborted()
  if (!force && account.account()) {
    try {
      await account.token()
      return
    } catch (error) {
      if (!isTerminal(error) && !(error instanceof ChatGptAuthError && error.code === 'plan_not_granted')) throw error
    }
  }
  signal.throwIfAborted()
  signal.addEventListener('abort', account.cancel, { once: true })
  try {
    await Effect.runPromise(account.signIn)
  } finally {
    signal.removeEventListener('abort', account.cancel)
  }
}
