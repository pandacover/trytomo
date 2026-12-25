import { expect, test } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { isNativeError, openNative } from '../src/main/computer/native'
import { planPath } from '../src/main/computer/paths'

const signal = new AbortController().signal
const stroke = planPath({
  kind: 'pointer_path', mode: 'drag', paths: [{ points: [[0, 1], [8, 1]] }]
}, { width: 10, height: 10 })

function helper(respond: string, ready: object = { ready: true }) {
  return openNative('windows', process.execPath, ['--no-env-file', '-e', `
    import { createInterface } from 'node:readline'
    const reply = value => console.log(JSON.stringify(value))
    createInterface({ input: process.stdin }).on('line', line => {
      if (line === 'start') return reply(${JSON.stringify(ready)})
      const action = JSON.parse(line)
      ${respond}
    })
  `], 'start', () => {})
}

test('failure evidence belongs to the sending command, independent of release and later replies', async () => {
  const desktop = await helper(`
    if (action.kind === 'preflight_strokes') return reply({ preflighted: true })
    if (action.kind === 'pointer_path') {
      reply({ released: false })
      return reply({ error: 'private failure', command: 'press_keys', failure: {
        stage: 'sample', reason: 'covered', activeMatchesFrame: false, focusRoot: 'same',
        pathIndex: 0, sampleIndex: 1, moves: 1, downs: 1, completedPaths: 0, release: 'failed',
        window: 'private window', handle: 1234, paths: action.paths, event: 'run.end'
      } })
    }
    if (action.kind === 'waitForUpdate') return reply({ error: 'legacy failure' })
    reply({ verification: { verified: false, outcome: 'unknown', reason: 'unavailable' } })
  `)
  const context = new AsyncLocalStorage<number>()
  const events: unknown[] = []
  desktop.onDragRelease!(outcome => events.push(outcome))
  desktop.onNativeFailure!((command, failure) => {
    events.push([context.getStore(), command, failure])
    throw new Error('sink failure')
  })
  try {
    await desktop.preflightStrokes!([stroke], signal)
    const error = await context.run(1, () => desktop.perform(stroke, signal, 'same', 'first')).catch(e => e)
    expect(error.message).toBe('private failure')
    expect(isNativeError(error)).toBeTrue()
    expect(isNativeError(new Error(error.message))).toBeFalse()
    const legacy = await context.run(2, () => desktop.waitForUpdate!(signal)).catch(e => e)
    expect(legacy.message).toBe('legacy failure')
    expect(isNativeError(legacy)).toBeTrue()
    expect((await desktop.verify!({ focused: true }, signal)).outcome).toBe('unknown')
    expect(events).toEqual([
      'failed',
      [1, 'pointer_path', {
        stage: 'sample', reason: 'covered', activeMatchesFrame: false, focusRoot: 'same',
        pathIndex: 0, sampleIndex: 1, moves: 1, downs: 1, completedPaths: 0, release: 'failed'
      }],
      [2, 'waitForUpdate', { stage: 'command', reason: 'failed' }]
    ])
  } finally { await desktop.close() }
})

test('the failure allowlist preserves known lookup evidence and drops malformed fields independently', async () => {
  const desktop = await helper(`
    reply({ error: 'private', failure: {
      stage: 'private', reason: 'private', baselineStage: 'focused_element', baselineDetail: 'missing',
      recheckStage: 'target_identity', recheckDetail: 'changed', activeMatchesFrame: 'true',
      focusRoot: 'zero', pathIndex: -1, sampleIndex: 1.1, moves: 1e100, downs: '0', completedPaths: 0,
      release: 'private', hwnd: 54321, text: action.text
    } })
  `)
  const events: unknown[] = []
  desktop.onNativeFailure!((command, failure) => events.push([command, failure]))
  try {
    await desktop.perform({ kind: 'type_text', text: 'private' }, signal).catch(() => {})
    await desktop.perform({ kind: 'private' as 'look_at_screen' }, signal).catch(() => {})
    expect(JSON.parse(JSON.stringify(events))).toEqual([['type_text', {
      stage: 'command', reason: 'failed', baselineStage: 'focused_element', baselineDetail: 'missing',
      recheckStage: 'target_identity', recheckDetail: 'changed', focusRoot: 'zero', completedPaths: 0
    }]])
  } finally { await desktop.close() }
})

test('missing acknowledgements and transport errors stay distinct from command failures', async () => {
  const desktop = await helper(`
    if (action.kind === 'press_keys') return console.log('private malformed reply')
    reply({})
  `)
  const events: unknown[] = []
  desktop.onNativeFailure!((command, failure) => events.push([command, failure]))
  try {
    const preflight = await desktop.preflightStrokes!([stroke], signal).catch(e => e)
    expect(preflight.message).toBe('Could not confirm the drawing target.')
    const field = await desktop.field!({ kind: 'write_field', token: 'private', text: 'private' }, signal).catch(e => e)
    expect(field.message).toBe('Missing field response.')
    expect(await desktop.checkClick!(1, 1, signal)).toBeFalse()
    expect(await desktop.perform({ kind: 'look_at_screen' }, signal)).toBeUndefined()
    expect((await desktop.verify!({ enabled: true }, signal)).stage).toBe('response')
    const error = await desktop.perform({ kind: 'press_keys', keys: ['tab'] }, signal).catch(e => e)
    expect(error.message).toBe('Unexpected response from Windows desktop helper.')
    expect(isNativeError(error)).toBeFalse()
    expect(events).toEqual([
      ...['preflight_strokes', 'write_field', 'check_click', 'look_at_screen', 'verify'].map(command =>
        [command, { stage: 'transport', reason: 'missing' }]),
      ['press_keys', { stage: 'transport', reason: 'failed' }]
    ])
  } finally { await desktop.close() }
})

test('startup errors are identifiable and local cancellation is not a failed native command', async () => {
  const error = await helper('', { error: 'private startup failure' }).catch(e => e)
  expect(error.message).toBe('private startup failure')
  expect(isNativeError(error)).toBeTrue()
  const desktop = await helper(`reply({ error: 'too late' })`)
  const controller = new AbortController()
  const events: unknown[] = []
  desktop.onNativeFailure!((command, failure) => events.push([command, failure]))
  try {
    const pending = desktop.perform(stroke, controller.signal)
    controller.abort()
    expect(await pending.catch(e => e)).toBe(controller.signal.reason)
  } finally { await desktop.close() }
  expect(events).toEqual([])
})
