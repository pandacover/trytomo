import { expect, test } from 'bun:test'
import { createComputerTask } from '../src/main/computer/run'
import type { Desktop, Verification } from '../src/main/computer/desktop'
import type { Diagnostics } from '../src/main/computer/diagnostics'
import { call, fakeApi, text, type Responder } from './fakeResponses'

const computer = 'mcp__computer__computer'
const propose = (batch: object) => call(computer, { batch })
const screenshot = 'mcp__computer__look_at_screen'
const privateValue = 'private-value-231'
const line = [[1, 2], [3, 4]]
const strokes = [line, [[1, 5], [10, 5]]]
const fill = { kind: 'fill_field', application: 'Editor', window: 'Window', name: 'Label', expected_value: '', text: privateValue }
const enter = { kind: 'press_keys', combo: 'Enter' }
const same = { mode: 'same', focused: true }
const confirmed: Verification = { outcome: 'confirmed', reason: 'matched', verified: true, sameWindow: true,
  password: false, hasKeyboardFocus: true, enabled: true }

function fixture(...script: Responder[]) {
  const api = fakeApi(...script, text('Finished'))
  const task = createComputerTask('Edit the sample', { desktopMode: 'minimal' })
  const events: string[] = []
  const permissions = { screenshots: true, input: true }
  const desktop: Desktop = {
    platform: 'windows',
    async preflightStrokes(paths) { events.push('preflight ' + paths.length) },
    async perform(action, _signal, baseline, position) {
      events.push(position ? [position, baseline].filter(Boolean).join(' ') : action.kind)
      if (action.kind === 'look_at_screen') return { width: 300, height: 200, mimeType: 'image/png', data: 'AA==' }
    },
    async verify(check) {
      events.push('verify ' + check.mode + ' ' + check.focused)
      return confirmed
    },
    async field(request) {
      events.push(request.kind)
      return request.kind === 'write_field' ? { status: 'written' } : { status: 'ready' }
    },
    async close() {}
  }
  const logs: unknown[] = []
  const diagnostics: Diagnostics = {
    directory: '', desktop: 'synthetic',
    record(event) { logs.push(event) },
    recordInteraction() {}, recordVerification() {}, async flush() {}
  }
  async function run(platform: Desktop['platform'] = 'windows') {
    const state = await task.start({
      auth: { kind: 'apiKey', key: 'fake' }, sessionsDir: '', fetch: api.fetch,
      permissions, signal: new AbortController().signal, open: async () => ({ ...desktop, platform }), checkTarget: () => true, diagnostics
    })
    const history = JSON.stringify(api.requests.map(request => request.body.input))
    expect(history + JSON.stringify(logs)).not.toContain(privateValue)
    return { state, history }
  }
  return { run, task, desktop, events, permissions, diagnostics, requests: api.requests }
}

test('minimal advertises only ordinary actions and strokes, and its example executes with same-window checks', async () => {
  const f = fixture(({ body }) => call(computer, JSON.parse(body.instructions.match(/^\{"batch":\{"strokes":.*\}$/m)?.[0] ?? '{}')),
    propose({ strokes: [line] }), propose({ actions: [{ kind: 'drag', from_x: 2, from_y: 3, x: 4, y: 5 }] }))
  const { state } = await f.run()
  const { tools, instructions } = f.requests[0]!.body
  expect(JSON.stringify(tools)).toContain('"strokes"')
  expect(JSON.stringify(tools) + instructions).not.toMatch(/independent_strokes|pointer_path|duration_ms|update_plan/)
  expect(f.events).toEqual(['look_at_screen', 'preflight 2', 'first same', 'verify same true', 'last', 'look_at_screen',
    'pointer_path', 'look_at_screen', 'drag', 'look_at_screen'])
  expect(state.progress.map(e => e.outcome)).toEqual(['confirmed', 'sent', 'sent', 'sent'])
})

test('minimal prevalidates the entire batch before any preflight or dispatch and keeps rejected values private', async () => {
  const invalid = [
    {}, { strokes: [] }, { strokes: [...strokes, ...strokes, line] }, { strokes, [privateValue]: true },
    { strokes, actions: [fill] }, { strokes, independent_strokes: true },
    ...[[[1, 2]], [[1, 2], [1, 2]], [[1, 2], [3, 200]], [[1, 2], [2, 3, 4]],
      [[1, 2], [1.5, 3]], [[1, 2], [privateValue, 3]], [{ x: 1, y: 2 }, [3, 4]]]
      .map(invalid => ({ strokes: [line, invalid] })),
    { actions: [{ kind: 'pointer_path', mode: 'drag', paths: [{ points: line }] }] },
    { actions: [fill, enter] }, { actions: [enter, enter] },
    { actions: [{ ...enter, expect: same }, { kind: 'click', x: 1, y: 1 }] },
    { actions: [{ ...enter, expect: same }, { kind: 'press_keys', combo: privateValue }] }
  ]
  const f = fixture(...invalid.map(input => propose(input)), call(screenshot, { [privateValue]: true }))
  const { state, history } = await f.run()
  expect(f.events).toEqual(['look_at_screen'])
  expect(state.progress).toEqual([])
  expect(history).toContain('strokes[1][1][1]')
  expect(history).not.toContain('If the plan is current')
})

test('minimal blocks the tail without affirmative same-window proof, and refuses unsupported or revoked preflight', async () => {
  for (const fault of ['unknown', 'mismatch', 'unsupported', 'permission', 'revision']) {
    const f = fixture(propose({ strokes }))
    if (fault === 'unknown') f.desktop.verify = async () => ({ outcome: 'unknown', reason: 'unavailable', verified: false })
    if (fault === 'mismatch') f.desktop.verify = async () => ({ ...confirmed, sameWindow: false })
    if (fault === 'unsupported') delete f.desktop.preflightStrokes
    if (fault === 'permission') f.desktop.preflightStrokes = async () => { f.permissions.input = false }
    if (fault === 'revision') f.desktop.preflightStrokes = async () => { f.task.enqueue('Revised') }
    await f.run()
    expect(f.events.filter(e => e !== 'look_at_screen')).toEqual(
      fault === 'unknown' || fault === 'mismatch' ? ['preflight 2', 'first same'] : [])
  }
})

test('minimal reconciles corrections at dispatch, update and verification boundaries, including inside fill_field', async () => {
  for (const boundary of ['dispatch', 'wait', 'verify', 'inspection', 'write']) {
    const field = boundary === 'inspection' || boundary === 'write'
    const f = fixture(propose({ actions: field ? [fill] : [{ ...enter, expect: same }, enter] }))
    const revise = () => f.task.enqueue('Changed direction')
    if (boundary === 'dispatch' || boundary === 'write') f.diagnostics.record = event => {
      if (event.event === 'desktop.action' && event.outcome === 'dispatched') revise()
    }
    if (boundary === 'wait') f.desktop.waitForUpdate = async () => { revise() }
    if (boundary === 'verify') f.desktop.verify = async () => { revise(); return confirmed }
    if (boundary === 'inspection') f.desktop.field = async request => {
      f.events.push(request.kind)
      revise()
      return { status: 'ready' }
    }
    const { history } = await f.run()
    expect(history).toContain('Changed direction')
    const actions = field ? ['inspect_field'] : boundary === 'dispatch' ? [] : ['press_keys']
    expect(f.events).toEqual(['look_at_screen', ...actions, 'look_at_screen'])
  }
})

test('minimal preserves the independent field exception for inconclusive transitions only', async () => {
  for (const eligible of [false, true]) {
    const f = fixture(propose({ actions: [{ ...enter, expect: { mode: 'same', focus: 'Label' } }, fill] }))
    f.desktop.verify = async () => eligible
      ? { verified: false, outcome: 'unknown', reason: 'unavailable', stage: 'baseline_window' }
      : { verified: false, outcome: 'contradicted', reason: 'window_changed' }
    const { state } = await f.run()
    expect(f.events).toEqual(['look_at_screen', 'press_keys', ...(eligible ? ['inspect_field', 'write_field'] : []), 'look_at_screen'])
    expect(state.progress.map(e => e.outcome)).toEqual(eligible ? ['unknown', 'ready', 'written'] : ['contradicted'])
  }
})

test('minimal withholds helper exceptions on a failed drag and a failed standalone screenshot', async () => {
  const f = fixture(propose({ strokes }), call(screenshot, {}))
  const perform = f.desktop.perform
  f.desktop.perform = async (...args) => {
    const result = await perform(...args)
    if (f.events.length > 1) throw new Error(privateValue)
    return result
  }
  const { state, history } = await f.run()
  expect(state.progress.map(e => e.outcome)).toEqual(['dispatched'])
  expect(history).toContain('partial stroke')
  expect(f.events).toEqual(['look_at_screen', 'preflight 2', 'first same', 'look_at_screen', 'look_at_screen'])
})

test('minimal read-only macOS tasks keep field observation without permitting any input', async () => {
  const f = fixture(propose({ strokes }), propose({ actions: [enter] }),
    call(screenshot, { for_field: true }), call('mcp__computer__inspect_field_at', { x: 8, y: 7, expected_value: '' }),
    call('mcp__computer__write_field', { token: 'unused', text: privateValue }))
  f.permissions.input = false
  const { state, history } = await f.run('macos')
  expect(f.events).toEqual(['look_at_screen', 'look_at_screen', 'inspect_field_at'])
  expect(state.progress.map(e => e.outcome)).toEqual(['ready'])
  expect(history).not.toContain('token')
})

test('minimal passes only masked comparison values to host diagnostics', async () => {
  const f = fixture(propose({ actions: [{ ...enter, expect: { focus: privateValue, value: privateValue } }] }))
  const expected: unknown[] = []
  f.diagnostics.recordVerification = (_id, _index, check) => { expected.push(check) }
  await f.run()
  expect(expected).toEqual([{ focus: '[hidden]', value: '[hidden]' }])
})
