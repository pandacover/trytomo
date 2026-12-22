import { expect, test } from 'bun:test'
import { appIndex, appLauncher } from '../src/main/pill/apps'

test('normalizes display names once and filters paths, controls and oversized inputs', () => {
  expect(appIndex([' Excalidraw ', 'EXCALIDRAW', 'Visual   Studio Code', 'Cafe\u0301', 'Café',
    '/Applications/Private.app', 'C:\\Apps\\Test', 'file:name', 'Chat\nNext', 'Foo\u202eBar',
    '1.23', 'A'.repeat(65), 'C++', '开发工具'])).toEqual(['Excalidraw', 'Visual Studio Code', 'Café', 'C++', '开发工具'])
  expect(appIndex(Array.from({ length: 600 }, (_, n) => 'App ' + n))).toHaveLength(512)
})

test('unsupported systems and discovery failures leave local launch disabled', async () => {
  const adapter = {
    discover: async () => { throw Error('private details') },
    launch: async () => { throw Error('unexpected launch') }
  }
  expect(await appLauncher('linux').discoverTargets()).toEqual([])
  expect(await appLauncher('win32', adapter).discoverTargets()).toEqual([])
  expect(await appLauncher('darwin', adapter).discoverTargets()).toEqual([])
})

test('different identities remain ambiguous even beyond the name cap and repeated rows collapse', async () => {
  const all = [{ name: '  Editor  ', id: '1' }, { name: 'EDITOR', id: '1' },
    ...Array.from({ length: 512 }, (_, i) => ({ name: 'App ' + i, id: 'app' + i })),
    { name: 'editor', id: '2' }, { name: 'a/b', id: '3' }]
  const host = appLauncher('win32', { discover: async () => all, launch: async () => {} })
  const targets = await host.discoverTargets()
  expect(targets).toHaveLength(513)
  expect(targets.filter(t => t.name.toLowerCase() === 'editor')).toEqual([
    { name: 'Editor', platform: 'win32', id: '1' },
    { name: 'editor', platform: 'win32', id: '2' }
  ])
})

test('local dispatch requires an immutable identity from this snapshot and hides native errors', async () => {
  const requested: string[] = []
  const host = appLauncher('darwin', {
    discover: async () => [{ name: 'Editor', id: '/Applications/Editor.app' }],
    launch: async id => { requested.push(id); throw Error('Private app path') }
  })
  const old = (await host.discoverTargets())[0]!
  const target = (await host.discoverTargets())[0]!
  const signal = new AbortController().signal
  expect(Object.isFrozen(target)).toBe(true)
  await expect(host.launchApp(old, signal)).rejects.toThrow('Unknown application.')
  await expect(host.launchApp({ ...target }, signal)).rejects.toThrow('Unknown application.')
  await expect(host.launchApp(target, AbortSignal.abort())).rejects.toThrow()
  expect(requested).toHaveLength(0)
  await expect(host.launchApp(target, signal)).rejects.toThrow(/^Could not request application launch\.$/)
  expect(requested).toEqual([target.id])
})
