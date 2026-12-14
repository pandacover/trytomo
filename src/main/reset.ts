import { existsSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeAtomic } from './atomic'

const marker = (root: string) => join(root, '.tomo-reset-pending')
export const requestReset = (root: string) => writeAtomic(marker(root), 'reset\n')

// Run after acquiring the single-instance lock, before opening SQLite or starting
// any services. Even a timed-out shutdown cannot write old state back afterwards.
export const completeReset = async (root: string, clearStorage: () => Promise<void>) => {
  if (!existsSync(marker(root))) return
  // Only Tomo-owned files. The profile may also contain unrelated user files,
  // and Electron owns the lock and its open Chromium databases.
  const settings = /^(config|secrets|bot-secrets|chatgpt|mcp|remote)\.json(?:\.\d+\.tmp)?$/
  for (const name of await readdir(root)) {
    if (name === 'attachments' || name === 'sessions' || /^chat\.db(?:-wal|-shm|-journal)?$/.test(name) || settings.test(name)) {
      await rm(join(root, name), { recursive: true, force: true, maxRetries: 3 })
    }
  }
  await clearStorage()
  // Leave the request in place on failure. Retry before recovery on the next launch.
  await rm(marker(root))
}
