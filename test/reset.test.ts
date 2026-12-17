import { expect, test } from 'bun:test'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { completeReset, requestReset } from '../src/main/reset'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-reset-')

test('reset clears the local profile only after a request and runs once', async () => {
  const root = tempDir()
  for (const name of ['core.db', 'core.db-wal', 'core.db-shm', 'core.db-journal', 'config.json', 'secrets.json', 'secrets.json.123.tmp',
    'chat.db', 'chatgpt.json', 'keep.txt']) writeFileSync(join(root, name), 'old')
  mkdirSync(join(root, 'sessions'))
  writeFileSync(join(root, 'sessions', 'private'), 'old')
  let clears = 0
  const launch = () => completeReset(root, async () => { clears++ })
  await launch()
  expect(clears).toBe(0)
  expect(readdirSync(root)).toContain('core.db')
  requestReset(root)
  await launch()
  expect(readdirSync(root).sort()).toEqual(['chat.db', 'keep.txt'])
  writeFileSync(join(root, 'core.db'), 'new')
  await launch()
  expect(clears).toBe(1)
  expect(readdirSync(root)).toContain('core.db')
})

test('a failed storage clear retries before opening a fresh profile', async () => {
  const root = tempDir()
  requestReset(root)
  await expect(completeReset(root, async () => { throw new Error('locked') })).rejects.toThrow('locked')
  let cleared = false
  await completeReset(root, async () => { cleared = true })
  expect(cleared).toBe(true)
})
