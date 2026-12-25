import { expect, test } from 'bun:test'
import { join } from 'node:path'
import type { Desktop } from '../src/main/computer/desktop'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { openNative } from '../src/main/computer/native'
import { createComputerTask, runComputer } from '../src/main/computer/run'
import { call, fakeApi, hanging, text, type Req } from './fakeResponses'
import { useTempDirs } from './kit'
import { screen } from './visual-screen'

const { tempDir } = useTempDirs('tomo-native-log-')
const computer = 'mcp__computer__computer'
const strokes = [[[15, 25], [45, 25]], [[15, 50], [45, 50]]]
const actions = strokes.map((points, index) => ({
  kind: 'pointer_path', mode: 'drag', paths: [{ points }],
  ...(index === 0 && { expect: { mode: 'same', focused: true } })
}))

// Exercise the JSON pipes, tool server and log together. No OS adapter runs.
async function run(mode: 'minimal' | 'planned' | 'cli', fault: string, failure?: object, captureContent = false) {
  const platform = mode === 'planned' ? 'macos' : 'windows'
  const diagnostics = await createDiagnostics(platform, tempDir(), { captureContent })
  const proposal = mode === 'planned' ? call('mcp__plan__update_plan', {
    version: 0, steps: [{ id: 'bars', goal: 'Draw bars', status: 'pending' }],
    computer: { actions, independent_strokes: true }
  }, 'plan') : call(computer, mode === 'minimal' ? { batch: { strokes } } : { actions: [actions[1]] }, 'draw')
  const api = fakeApi(...(mode === 'cli' ? [call('mcp__computer__look_at_screen', {}, 'look')] : []), proposal, text('Checking'))
  const request = {
    auth: { kind: 'apiKey' as const, key: 'fake' }, fetch: api.fetch, sessionsDir: tempDir(), diagnostics,
    permissions: { screenshots: true, input: true }, signal: AbortSignal.timeout(4000), checkTarget: () => true,
    open: () => openNative(platform, process.execPath, ['--no-env-file', '-e', `
      import { createInterface } from 'node:readline'
      const send = response => console.log(JSON.stringify(response))
      createInterface({ input: process.stdin }).on('line', line => {
        if (line === 'start') return send({ ready: true })
        const { kind, stroke } = JSON.parse(line)
        if ((stroke ?? kind) === ${JSON.stringify(fault)}) {
          if (stroke === 'last') send({ released: true })
          return send(${JSON.stringify({ error: 'private-native-error', failure })})
        }
        if (kind === 'look_at_screen') return send({ frame: ${JSON.stringify(screen(20))} })
        if (kind === 'preflight_strokes') return send({ preflighted: true })
        if (kind === 'verify') return send({ verification: { verified: true, outcome: 'confirmed',
          reason: 'matched', sameWindow: true, hasKeyboardFocus: true, enabled: true, password: false } })
        if (kind === 'pointer_path') send({ released: true })
        send({})
      })
    `], 'start', () => {})
  }
  if (mode === 'cli') await runComputer({ ...request, instruction: 'Draw bars' })
  else {
    const result = createComputerTask('Draw bars', {
      desktopMode: mode, continuousObservation: false, planAction: true, strokeBatch: true
    }).start(request)
    if (fault === 'look_at_screen') await expect(result).rejects.toThrow('private-native-error')
    else await result
  }
  const raw = await Bun.file(join(diagnostics.directory, 'events.jsonl')).text()
  const rows = raw.trim().split('\n').map(line => JSON.parse(line))
  const errors = rows.filter(r => r.event === 'desktop.native_failure')
  const history = JSON.stringify(api.requests.map(r => r.body.input))
  expect(raw).not.toContain('private-native-error')
  expect(raw + history).not.toContain('private-helper-field')
  expect(history).not.toContain('activeMatchesFrame')
  if (!captureContent) expect(rows.some(r => r.event === 'desktop.pointer')).toBeFalse()
  const callId = rows.find(r => r.event === 'tool.start' && r.name === computer)?.callId
  if (mode === 'minimal') expect(callId).toBeString()
  return { rows, errors, history, callId }
}

test('a masked first-stroke rejection retains focus evidence and proposal identity in metadata', async () => {
  const { rows, errors, history, callId } = await run('minimal', 'first', {
    stage: 'drawing_target', reason: 'unavailable', baselineStage: 'focused_element', baselineDetail: 'missing',
    activeMatchesFrame: true, focusRoot: 'missing', moves: 0, downs: 0, release: 'not_attempted',
    handle: 'private-helper-field', callId: 'private-helper-field', actionIndex: 99, event: 'fake', request: 99
  })
  expect(errors).toMatchObject([{
    platform: 'windows', run: 1, request: 1, callId, actionIndex: 1, version: 1, attempt: 1,
    kind: 'pointer_path', command: 'pointer_path', mode: 'drag', stroke: 'first', strokeCount: 2, resumed: false,
    stage: 'drawing_target', reason: 'unavailable', baselineStage: 'focused_element', baselineDetail: 'missing',
    activeMatchesFrame: true, focusRoot: 'missing', moves: 0, downs: 0, release: 'not_attempted'
  }])
  expect(errors[0]).not.toHaveProperty('paths')
  expect(rows.some(r => ['desktop.release', 'desktop.wait', 'desktop.verify'].includes(r.event))).toBeFalse()
  expect(history).toContain('partial stroke')
  expect(history).not.toContain('private-native-error')
})

test('a failed preflight identifies only a known in-range stroke and never logs dispatch', async () => {
  for (const pathIndex of [1, 2, undefined]) {
    const { rows, errors, callId } = await run('minimal', 'preflight_strokes',
      pathIndex === undefined ? undefined : { stage: 'validate', reason: 'covered', pathIndex, sampleIndex: 3 })
    expect(errors).toMatchObject([{ command: 'preflight_strokes', kind: 'pointer_path', callId, strokeCount: 2 }])
    if (pathIndex === 1) expect(errors[0]).toMatchObject({ stroke: 'last', actionIndex: 2, sampleIndex: 3, pathIndex: 1 })
    else {
      expect(errors[0]).not.toHaveProperty('actionIndex')
      expect(errors[0]).not.toHaveProperty('stroke')
    }
    expect(rows.some(r => r.event === 'desktop.action' || r.event === 'desktop.release')).toBeFalse()
  }
})

test('combined planned dispatch correlates partial delivery with the second stroke and its release', async () => {
  const { rows, errors, history } = await run('planned', 'last', {
    stage: 'sample', reason: 'rejected', pathIndex: 0, sampleIndex: 3, moves: 3, downs: 1, release: 'posted'
  }, true)
  const pointers = rows.filter(r => r.event === 'desktop.pointer')
  expect(pointers).toHaveLength(2)
  expect(pointers[1].callId).toBe('plan')
  expect(errors).toMatchObject([{
    platform: 'macos', command: 'pointer_path', callId: pointers[1].callId, actionIndex: 2, stroke: 'last', strokeCount: 2,
    stage: 'sample', reason: 'rejected', pathIndex: 0, sampleIndex: 3, moves: 3, downs: 1, release: 'posted'
  }])
  expect(rows.filter(r => r.event === 'desktop.release')).toHaveLength(2)
  expect(rows.filter(r => r.event === 'desktop.verify')).toMatchObject([{ actionIndex: 1 }])
  expect(history).not.toContain('private-native-error')
})

test('a planned initial capture failure omits helper text and has no tool association', async () => {
  const { rows, errors } = await run('planned', 'look_at_screen', { stage: 'capture', reason: 'unavailable' })
  expect(errors).toMatchObject([{ run: 1, request: 0, command: 'look_at_screen', stage: 'capture' }])
  expect(errors[0]).not.toHaveProperty('callId')
  expect(rows.find(r => r.event === 'run.end')).toMatchObject({ outcome: 'failed', error: '[hidden]' })
})

test('successful strokes leave no failure event', async () => {
  const { rows, errors } = await run('minimal', 'none')
  expect(errors).toEqual([])
  expect(rows.filter(r => r.event === 'desktop.release')).toHaveLength(2)
  expect(rows.filter(r => r.event === 'desktop.wait')).toHaveLength(2)
})

test('legacy CLI errors keep their model receipt but local diagnostics omit raw helper text', async () => {
  const { rows, errors, history } = await run('cli', 'pointer_path')
  expect(errors).toMatchObject([{
    run: 1, request: 2, callId: 'draw', actionIndex: 1, kind: 'pointer_path', command: 'pointer_path',
    mode: 'drag', strokeCount: 1, stage: 'command', reason: 'failed'
  }])
  expect(errors[0]).not.toHaveProperty('stroke')
  expect(errors[0]).not.toHaveProperty('moves')
  expect(history).toContain('private-native-error')
  expect(rows.find(r => r.event === 'tool.result' && r.callId === 'draw').content.at(-1)).toHaveProperty('screenshot')
})

test('wait and verification exceptions retain the dispatched action and existing outcome events', async () => {
  for (const command of ['waitForUpdate', 'verify']) {
    const { rows, errors, callId } = await run('minimal', command)
    expect(errors).toMatchObject([{ command, callId, kind: 'pointer_path', actionIndex: 1, stroke: 'first' }])
    expect(rows.filter(r => r.event === 'desktop.wait')).toMatchObject([{ outcome: command === 'verify' ? 'returned' : 'failed' }])
    const checks = rows.filter(r => r.event === 'desktop.verify')
    if (command === 'verify') expect(checks).toMatchObject([{ result: { outcome: 'unknown', stage: 'transport' } }])
    else expect(checks).toEqual([])
  }
})

test('a resumed dispatch refers back to its proposal and a later capture has no stale action context', async () => {
  const task = createComputerTask('Draw bars', { desktopMode: 'minimal', concurrent: true, continuousObservation: false })
  const diagnostics = await createDiagnostics('windows', tempDir())
  const compete = (req: Req) => req.body.model === 'gpt-6-luna' ? text('C') : hanging([])
  const api = fakeApi(call(computer, { batch: { strokes } }), compete, compete)
  let report!: Parameters<NonNullable<Desktop['onNativeFailure']>>[0]
  let resumed = false
  await expect(task.start({
    auth: { kind: 'login', account: { token: async () => 'fixture', refresh: async () => 'fixture', invalidate() {} } },
    fetch: api.fetch, sessionsDir: tempDir(), diagnostics, checkTarget: () => true,
    permissions: { screenshots: true, input: true }, signal: AbortSignal.timeout(3500),
    open: async () => ({
      platform: 'windows', async close() {}, onNativeFailure(callback) { report = callback },
      async preflightStrokes() {},
      async verify() {
        return { outcome: 'confirmed', verified: true, reason: 'matched', sameWindow: true,
          enabled: true, password: false, hasKeyboardFocus: true }
      },
      async perform(action, _signal, _baseline, stroke) {
        if (action.kind === 'look_at_screen') {
          if (!resumed) return screen(10)
          report(action.kind, { stage: 'capture', reason: 'unavailable' })
          throw new Error('Refresh failed')
        }
        if (stroke === 'first') return task.enqueue('Yes, continue')
        resumed = true
        report(action.kind, { stage: 'recheck', reason: 'changed', recheckStage: 'target_identity' })
        throw new Error('Binding lost')
      }
    })
  })).rejects.toThrow('Refresh failed')
  const log = await Bun.file(join(diagnostics.directory, 'events.jsonl')).text()
  const rows = log.trim().split('\n').map(line => JSON.parse(line))
  const failures = rows.filter(r => r.event === 'desktop.native_failure')
  expect(failures).toMatchObject([
    { proposalRequest: 1, request: 2, callId: rows.find(r => r.event === 'tool.start').callId,
      actionIndex: 2, stroke: 'last', resumed: true, command: 'pointer_path', stage: 'recheck' },
    { command: 'look_at_screen', stage: 'capture' }
  ])
  expect(failures[1]).not.toHaveProperty('callId')
  expect(failures[1]).not.toHaveProperty('actionIndex')
})
