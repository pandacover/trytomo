import { expect, test } from 'bun:test'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { macAppNames } from '../src/main/pill/apps/macos'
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
  expect((await macAppNames([shared, system, user])).sort())
    .toEqual(['Activity Monitor', 'Café', 'Excalidraw', 'IDLE'])
})

test('skips symbolic links, missing roots and very deep folders', async () => {
  const apps = tempDir(), other = tempDir()
  mkdirSync(join(other, 'Outside.app'))
  mkdirSync(join(apps, 'a', 'b', 'c', 'd', 'Deep.app'), { recursive: true })
  mkdirSync(join(apps, 'Editor.app'))
  symlinkSync(other, join(apps, 'Link'), 'junction')
  symlinkSync(other, join(apps, 'Link.app'), 'junction')
  expect(await macAppNames([join(apps, 'Missing'), join(apps, 'Link'), apps])).toEqual(['Editor'])
})
