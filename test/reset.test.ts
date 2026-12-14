import { expect, test } from 'bun:test'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { completeReset, requestReset } from '../src/main/reset'
import { makeDb } from '../src/main/services/Db'
import { refusal } from '../src/main/remoteChannels'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-reset-')

test('reset clears the local profile only after a request and runs once', async () => {
  const root = tempDir()
  const db = makeDb(join(root, 'chat.db'))
  db.createBot({ name: 'Researcher' })
  db.close()
  for (const name of ['chat.db-wal', 'chat.db-shm', 'chat.db-journal', 'config.json', 'secrets.json', 'secrets.json.123.tmp',
    'mcp.json', 'remote.json', 'chatgpt.json', 'bot-secrets.json', 'keep.txt']) writeFileSync(join(root, name), 'old')
  for (const name of ['attachments', 'sessions']) {
    mkdirSync(join(root, name))
    writeFileSync(join(root, name, 'private'), 'old')
  }
  let clears = 0
  const launch = () => completeReset(root, async () => { clears++ })
  await launch()
  expect(clears).toBe(0)
  expect(readdirSync(root)).toContain('chat.db')
  expect(refusal('settings:deleteAllData')).toBeString()
  requestReset(root)
  await launch()
  expect(readdirSync(root)).toEqual(['keep.txt'])
  const fresh = makeDb(join(root, 'chat.db'))
  expect(fresh.listBots().map((b) => b.name)).toEqual(['Tomo'])
  fresh.createBot({ name: 'New bot' })
  fresh.close()
  await launch()
  expect(clears).toBe(1)
  expect(readdirSync(root)).toContain('chat.db')
})

test('a failed storage clear retries before opening a fresh profile', async () => {
  const root = tempDir()
  requestReset(root)
  await expect(completeReset(root, async () => { throw new Error('locked') })).rejects.toThrow('locked')
  let cleared = false
  await completeReset(root, async () => { cleared = true })
  expect(cleared).toBe(true)
})
