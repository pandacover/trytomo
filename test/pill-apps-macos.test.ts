import { expect, test } from 'bun:test'
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { macApps, requestMacApp } from '../src/main/pill/apps/macos'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-mac-apps-')

test('finds system, shared and user bundles without indexing their contents', async () => {
  const shared = tempDir(), system = tempDir(), user = tempDir()
  mkdirSync(join(shared, 'Python 3.13', 'IDLE.app'), { recursive: true })
  mkdirSync(join(system, 'Utilities', 'Activity Monitor.app'), { recursive: true })
  mkdirSync(join(user, 'Chrome Apps.localized', 'Excalidraw.app'), { recursive: true })
  mkdirSync(join(shared, 'Café.APP', 'Contents', 'Helper.app'), { recursive: true })
  mkdirSync(join(system, 'Test.framework', 'Helper.app'), { recursive: true })
  mkdirSync(join(user, '.Private', 'Hidden.app'), { recursive: true })
  writeFileSync(join(user, 'Loose File.app'), '')
  expect((await macApps([shared, system, user])).map(app => app.name).sort())
    .toEqual(['Activity Monitor', 'Café', 'Excalidraw', 'IDLE'])
})

test('skips symbolic links, missing roots and very deep folders', async () => {
  const apps = tempDir(), other = tempDir()
  mkdirSync(join(other, 'Outside.app'))
  mkdirSync(join(apps, 'a', 'b', 'c', 'd', 'Deep.app'), { recursive: true })
  mkdirSync(join(apps, 'Editor.app'))
  symlinkSync(other, join(apps, 'Link'), 'junction')
  symlinkSync(other, join(apps, 'Link.app'), 'junction')
  expect(await macApps([join(apps, 'Missing'), join(apps, 'Link'), apps]))
    .toEqual([{ name: 'Editor', id: join(apps, 'Editor.app') }])
})

test('macOS requests the exact absolute bundle and rejects a replaced directory, URL or an abort', async () => {
  // Windows runners can supply an 8.3 temp alias. Bun realpathSync keeps
  // the short name, while the launcher resolves the expanded directory.
  const root = await realpath(tempDir())
  const id = join(root, 'App with $ymbols & spaces.app')
  mkdirSync(id)
  const [target] = await macApps([root])
  expect(target?.id).toBe(id)
  const requests: string[] = []
  const signal = new AbortController().signal
  const run = async (path: string, received: AbortSignal) => {
    expect(received).toBe(signal)
    requests.push(path)
  }
  await requestMacApp(target!.id, signal, run)
  await expect(requestMacApp(id, AbortSignal.abort(), run)).rejects.toThrow()
  await expect(requestMacApp('file:///Editor.app', signal, run)).rejects.toThrow()
  await expect(requestMacApp(root, signal, run)).rejects.toThrow()
  renameSync(id, join(root, 'Other'))
  symlinkSync(join(root, 'Other'), id, 'junction')
  await expect(requestMacApp(id, signal, run)).rejects.toThrow()
  expect(requests).toEqual([id])
})
