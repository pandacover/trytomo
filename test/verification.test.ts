import { expect, test } from 'bun:test'
import { normalizeVerification } from '../src/main/computer/desktop'
import { openNative } from '../src/main/computer/native'

const check = {
  mode: 'transition', application: 'Private app', window: 'Private window', role: 'text_field',
  focus: 'Private label', value: '', editable: true, enabled: true, selected: false, focused: true
} as const
const proof = {
  outcome: 'confirmed', reason: 'matched', verified: true, transitioned: true, enabled: true,
  hasKeyboardFocus: true, password: false, editable: true, selected: false,
  application: 'match', window: 'match', focus: 'match', value: 'match', role: 'match'
} as const
const unknown = { outcome: 'unknown', verified: false, reason: 'unavailable', stage: 'response', detail: 'invalid' } as const

test('diagnostic codes cannot supply missing proof or disclose native text', () => {
  const failure = {
    outcome: 'unknown', verified: false, reason: 'unavailable',
    stage: 'baseline_window', detail: 'missing', baselineStage: 'focused_element', baselineDetail: 'timeout'
  } as const
  expect(normalizeVerification(failure, check)).toEqual(failure)
  for (const field of ['stage', 'detail', 'baselineStage', 'baselineDetail']) {
    const parsed = normalizeVerification({ ...failure, [field]: 'Private control data' }, check)
    expect(JSON.stringify(parsed)).not.toContain('Private')
    expect(parsed.verified).toBe(false)
  }
  expect(normalizeVerification({ ...proof, transitioned: null, stage: 'transition' }, check)).toEqual(unknown)
})

test('confirmation requires consistent status, safety evidence and every requested comparison', () => {
  expect(normalizeVerification({ ...proof, name: 'Private observation' }, check)).toEqual(proof)
  for (const field of Object.keys(proof)) {
    expect(normalizeVerification({ ...proof, [field]: undefined }, check)).toEqual(unknown)
    expect(normalizeVerification({ ...proof, [field]: 'Private data' }, check)).toEqual(unknown)
  }
  for (const conflict of [
    { verified: false }, { outcome: 'unknown' }, { outcome: 'contradicted' }, { reason: 'password' },
    { enabled: false }, { hasKeyboardFocus: false }, { password: true }, { selected: true },
    { application: 'mismatch' }, { window: 'empty' }, { role: 'unavailable' }
  ]) expect(normalizeVerification({ ...proof, ...conflict }, check)).toEqual(unknown)
  for (const raw of [null, [], 'Private result', { verified: true, reason: 'matched' }])
    expect(normalizeVerification(raw, check)).toEqual(unknown)
})

test('only legacy title checks can switch windows without a proven transition', () => {
  const title = { window: 'Private window' }
  const result = { ...proof, transitioned: undefined }
  expect(normalizeVerification(result, title).outcome).toBe('confirmed')
  for (const semantic of [{ mode: 'same' }, { role: 'text_field' }, { selected: false }] as const) {
    const expected = { ...title, ...semantic }
    expect(normalizeVerification(result, expected)).toEqual(unknown)
    expect(normalizeVerification({ ...result, sameWindow: true }, expected).outcome).toBe('confirmed')
  }
})

test('a helper crash cannot repeat private verification data on a later input', async () => {
  const helper = `
    import { createInterface } from 'node:readline'
    createInterface({ input: process.stdin }).on('line', line => {
      if (JSON.parse(line).input) console.log('{"ready":true}')
      else {
        console.error(line)
        process.exit(1)
      }
    })`
  const desktop = await openNative('windows', process.execPath, ['-e', helper], '{"input":true}', () => {})
  const signal = new AbortController().signal
  try {
    // Await the pipe directly so the Windows event loop can deliver the child exit.
    const failure = await desktop.verify!(check, signal).catch(error => error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure.message).toBe('Windows desktop helper exited.')
    const next = await desktop.perform({ kind: 'press_keys', keys: ['tab'] }, signal).catch(error => error)
    expect(next).toBe(failure)
  } finally {
    await desktop.close()
  }
})
