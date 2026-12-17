import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { openNative } from '../src/main/computer/native'

test.skipIf(process.platform !== 'darwin')('native macOS helper self-test requires no desktop permissions', () => {
  const script = fileURLToPath(new URL('../src/main/computer/macos.swift', import.meta.url))
  const result = spawnSync('/usr/bin/swift', ['-swift-version', '5', script, '--self-test'],
    { encoding: 'utf8', timeout: 90_000 })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout)
  expect(JSON.parse(result.stdout)).toEqual({ verified: true })
}, 95_000)

test('the Mac helper protocol carries frames and verification and interrupts on takeover', async () => {
  const helper = `
    import { createInterface } from 'node:readline'
    createInterface({ input: process.stdin }).on('line', line => {
      const action = JSON.parse(line)
      if (action.input === true) console.log('{"ready":true}')
      else if (action.kind === 'look_at_screen') console.log('{"frame":{"width":720,"height":480,"mimeType":"image/jpeg","data":"YWJj"}}')
      else if (action.kind === 'verify') console.log('{"verification":{"verified":false,"reason":"password"}}')
      else console.log('{"takeover":true}')
    })`
  const controller = new AbortController()
  const desktop = await openNative('macos', process.execPath, ['-e', helper], '{"input":true}', () => controller.abort())
  try {
    expect(desktop.platform).toBe('macos')
    expect(await desktop.perform({ kind: 'look_at_screen' }, controller.signal)).toMatchObject({ width: 720, height: 480 })
    expect(await desktop.verify!({ focus: 'Search' }, controller.signal)).toEqual({ verified: false, reason: 'password' })
    const result = await desktop.perform({ kind: 'press_keys', keys: ['cmd', 'space'] }, controller.signal).catch(error => error)
    expect(result).toBe(controller.signal.reason)
    expect(controller.signal.aborted).toBe(true)
  } finally {
    await desktop.close()
  }
}, 15_000)
