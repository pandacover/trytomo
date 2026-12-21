import { expect, test } from 'bun:test'
import { appIndex, discoverApps } from '../src/main/pill/apps'

test('normalizes display names once and filters paths, controls and oversized inputs', () => {
  expect(appIndex([' Excalidraw ', 'EXCALIDRAW', 'Visual   Studio Code', 'Cafe\u0301', 'Café',
    '/Applications/Private.app', 'C:\\Apps\\Test', 'file:name', 'Chat\nNext', 'Foo\u202eBar',
    '1.23', 'A'.repeat(65), 'C++', '开发工具'])).toEqual(['Excalidraw', 'Visual Studio Code', 'Café', 'C++', '开发工具'])
  expect(appIndex(Array.from({ length: 600 }, (_, n) => 'App ' + n))).toHaveLength(512)
})

test('a fresh snapshot uses just this platform and falls back to ordinary speech on failure', async () => {
  const calls: string[] = []
  const sources = {
    win32: async () => { calls.push('win32'); return ['Excel', 'excel'] },
    darwin: async () => { calls.push('darwin'); return ['Safari'] }
  }
  expect(await discoverApps('linux', sources)).toEqual([])
  expect(await discoverApps('win32', sources)).toEqual(['Excel'])
  expect(await discoverApps('darwin', sources)).toEqual(['Safari'])
  expect(calls).toEqual(['win32', 'darwin'])
  sources.win32 = async () => { throw new Error('private name') }
  expect(await discoverApps('win32', sources)).toEqual([])
})
