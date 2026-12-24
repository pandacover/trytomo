import { expect, mock, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { TimedOut } from '../src/main/bounded'
import { toolLogInput } from '../src/main/agent/runtime/toolLog'
import { createDiagnostics, type Diagnostics } from '../src/main/computer/diagnostics'
import type { Action, Desktop, Frame } from '../src/main/computer/desktop'
import { openNative } from '../src/main/computer/native'
import { createComputerTask, runComputer, type ComputerRequest } from '../src/main/computer/run'
import { call, calls, fakeApi, hanging, httpError, text, type Responder } from './fakeResponses'
import { useTempDirs, wireParameters } from './kit'

const { tempDir } = useTempDirs('tomo-computer-')
const batch = (...actions: object[]) => call('mcp__computer__computer', { actions })
const action = (kind: string, args = {}) => batch({ kind, ...args })
const look = () => call('mcp__computer__look_at_screen', {})
const type = (text: string) => action('type_text', { text })
const confirmed = {
  outcome: 'confirmed', verified: true, reason: 'matched', enabled: true, hasKeyboardFocus: true, password: false
} as const
const matched = { ...confirmed, sameWindow: true, focus: 'match' } as const
const mismatch = { outcome: 'contradicted', verified: false, reason: 'focus_mismatch', focus: 'mismatch' } as const

function fixture(...responses: Responder[]) {
  const api = fakeApi(...responses)
  const controller = new AbortController()
  const sent: Action[] = []
  const frame: Frame = { width: 800, height: 600, mimeType: 'image/png', data: 'YWJj' }
  let closed = false
  let answer = ''
  let takeover: () => void
  const desktop: Desktop = {
    platform: 'windows',
    async perform(a) {
      sent.push(a)
      if (a.kind === 'look_at_screen') return frame
    },
    async close() { closed = true }
  }
  const request: ComputerRequest = {
    instruction: 'Replace moon with sun.', auth: { kind: 'apiKey', key: 'fixture' },
    sessionsDir: tempDir(), fetch: api.fetch, signal: controller.signal,
    permissions: { input: true, screenshots: true },
    open: async stop => { takeover = stop; return desktop },
    onText: delta => { answer += delta }
  }
  async function log(platform = 'fixture') {
    request.diagnostics = await createDiagnostics(platform, tempDir())
    return request.diagnostics
  }
  const output = (index = -1) => api.requests.at(index)!.body.input.at(-1).output
  return {
    request, desktop, sent, controller, api, frame, log, output,
    kinds: () => sent.map(a => a.kind),
    screenshotResult(index?: number) {
      const result = output(index)
      expect(result.at(-1).type).toBe('input_image')
      return result
    },
    async runLogged(platform?: string) {
      const diagnostics = await log(platform)
      await runComputer(request)
      return events(diagnostics)
    },
    run: () => runComputer(request),
    takeover: () => takeover(),
    closed: () => closed,
    answer: () => answer
  }
}

test('desktop requests keep navigation and continuation guidance after a screenshot or a stalled batch', async () => {
  for (const platform of ['macos', 'windows'] as const) {
    const f = fixture(look(), batch(
      { kind: 'click', x: 50, y: 50, expect: { focus: 'Name' } },
      { kind: 'type_text', text: 'Next' }
    ), text('Which item should I use?'))
    f.request.open = async () => ({ ...f.desktop, platform, verify: async () => mismatch })
    await f.run()
    expect(f.api.requests).toHaveLength(3)
    expect(f.output(2)[0].text).toContain('Skipped 1')
    for (const { body } of f.api.requests) {
      const prompt = body.instructions
      for (const phrase of ['inspect an existing example', 'first unfinished', 'specific question',
        'unlabeled icons', 'right name before launching', 'account or profile', 'expect.focus', 'mode: "observe"'])
        expect(prompt).toContain(phrase)
      expect(prompt).toMatch(/reversible change.*[Vv]erify/)
      expect(prompt).toMatch(/mid-transition.*target or its position uncertain.*look_at_screen again/)
      if (platform === 'windows') {
        for (const phrase of ['Windows Search', 'Alt+Tab', 'Win+S', 'Win+Tab', 'process name without .exe'])
          expect(prompt).toContain(phrase)
      }
    }
  }
})

test('the Mac desktop gets Spotlight guidance, Command shortcuts and exact focus checks', async () => {
  const f = fixture(look(), action('press_keys', { combo: 'Cmd+Space' }), batch(
    { kind: 'type_text', text: 'Mail', expect: { focus: 'Spotlight', value: 'Mail' } },
    { kind: 'press_keys', combo: 'Escape' }
  ), text('Ready.'))
  f.request.open = async () => ({ ...f.desktop, platform: 'macos', verify: async () => mismatch })
  await f.run()
  for (const { body } of f.api.requests) {
    expect(body.instructions).toContain('Cmd+Space')
    expect(body.instructions).toContain('mode: "transition", application: "Spotlight", role: "text_field"')
    expect(body.instructions).toContain('Cmd+Tab')
    expect(body.instructions).not.toMatch(/Win\+|Windows Search/)
    expect(JSON.stringify(body.tools)).toContain('Cmd+Space')
  }
  expect(f.sent[1]).toEqual({ kind: 'press_keys', keys: ['cmd', 'space'] })
  expect(f.kinds()).toEqual(['look_at_screen', 'press_keys', 'look_at_screen', 'type_text', 'look_at_screen'])
  expect(f.output()[0].text).toContain('Skipped 1')
})

test('a confirmed overlay transition allows typing before a single screenshot', async () => {
  const target = { mode: 'transition', application: 'Spotlight', role: 'text_field', editable: true, focused: true } as const
  const f = fixture(batch(
    { kind: 'press_keys', combo: 'Cmd+Space', expect: target },
    { kind: 'type_text', text: 'Mail' }
  ), text('Ready.'))
  f.request.open = async () => ({ ...f.desktop, platform: 'macos' })
  const order: string[] = []
  let observedCheck: unknown
  const perform = f.desktop.perform
  f.desktop.perform = async (action, signal, baseline) => {
    order.push(baseline ? `track ${baseline}` : action.kind)
    return perform(action, signal)
  }
  f.desktop.waitForUpdate = async () => { order.push('wait') }
  f.desktop.verify = async check => {
    order.push('verify')
    observedCheck = check
    return { ...confirmed, transitioned: true, application: 'match', role: 'match', editable: true }
  }
  await f.run()
  expect(observedCheck).toEqual(target)
  expect(order).toEqual(['track transition', 'wait', 'verify', 'type_text', 'wait', 'look_at_screen'])
  expect(f.sent).toEqual([
    { kind: 'press_keys', keys: ['cmd', 'space'] },
    { kind: 'type_text', text: 'Mail' },
    { kind: 'look_at_screen' }
  ])
  expect(f.api.requests).toHaveLength(2)
  expect(f.output(1)[0].text).toContain('confirmed')
})

test('only matching evidence of a changed destination allows a transition, with private strings kept local', async () => {
  const target = { mode: 'transition', application: 'Private app', role: 'text_field', editable: true, focused: true }
  const proof = { ...confirmed, application: 'match', role: 'match', editable: true } as const
  for (const result of [
    { outcome: 'contradicted', verified: false, reason: 'application_mismatch', application: 'mismatch' },
    { outcome: 'contradicted', verified: false, reason: 'unchanged' },
    { outcome: 'unknown', verified: false, reason: 'unavailable' },
    proof,
    { ...proof, transitioned: false },
    { ...proof, transitioned: true, editable: undefined },
    { ...proof, transitioned: true, password: undefined },
    { ...proof, transitioned: true, hasKeyboardFocus: false },
    { ...proof, transitioned: true, enabled: false },
    { ...proof, transitioned: true, application: 'unavailable' }
  ] as const) {
    const f = fixture(batch(
      { kind: 'press_keys', combo: 'Win+S', expect: target },
      { kind: 'type_text', text: 'Private query' }
    ), text('Stopped.'))
    f.desktop.verify = async () => ({ ...result, observed: 'Private observed name' })
    const rows = await f.runLogged()
    expect(f.kinds()).toEqual(['press_keys', 'look_at_screen'])
    const output = f.screenshotResult()
    const outcome = result.outcome === 'contradicted' ? 'contradicted' : 'unknown'
    expect(output[0].text).toContain(outcome)
    expect(output[0].text).toContain('Skipped 1')
    expect(rows.find(r => r.event === 'desktop.verify')).toMatchObject({
      expected: ['mode', 'application', 'role', 'editable', 'focused'], result: { outcome }
    })
    expect(JSON.stringify([rows, f.api.requests])).not.toContain('Private')
  }
})

test('same-window checks compare semantic state including false and require window evidence even with a title', async () => {
  const check = { mode: 'same', window: 'Private title', role: 'list_item', selected: false, enabled: true }
  const tab = { kind: 'press_keys', combo: 'Tab', expect: check }
  const next = { kind: 'press_keys', combo: 'Enter' }
  const f = fixture(batch(tab, next), batch(tab, next), batch(tab, next), text('Stopped.'))
  const checks: unknown[] = []
  f.desktop.verify = async actual => {
    checks.push(actual)
    return { ...confirmed, window: 'match', role: 'match', selected: checks.length === 2, sameWindow: checks.length !== 3 }
  }
  await f.run()
  expect(checks).toEqual([check, check, check])
  expect(f.kinds()).toEqual([
    'press_keys', 'press_keys', 'look_at_screen', 'press_keys', 'look_at_screen', 'press_keys', 'look_at_screen'
  ])
})

test('observe waits for readiness, skips queued actions and returns a single screenshot for visual judgment', async () => {
  const f = fixture(batch(
    { kind: 'press_keys', combo: 'Win+S', expect: { mode: 'observe' } },
    { kind: 'type_text', text: 'Private query' }
  ), text('Stopped.'))
  f.desktop.waitForUpdate = mock(async () => {})
  f.desktop.verify = mock(async () => matched)
  const rows = await f.runLogged()
  expect(f.desktop.waitForUpdate).toHaveBeenCalledTimes(1)
  expect(f.desktop.verify).not.toHaveBeenCalled()
  expect(f.kinds()).toEqual(['press_keys', 'look_at_screen'])
  expect(f.api.requests).toHaveLength(2)
  const output = f.screenshotResult(1)
  expect(output[0].text).toContain('Skipped 1')
  expect(output[0].text).not.toMatch(/verified|confirmed/)
  expect(rows.find(r => r.event === 'tool.result').status).toBe('ok')
})

test('observe without screenshot permission sends no input', async () => {
  const f = fixture(action('press_keys', { combo: 'Win+S', expect: { mode: 'observe' } }), text('Stopped.'))
  f.request.permissions.screenshots = false
  await f.run()
  expect(f.sent).toEqual([])
  expect(f.output(1)).toContain('screenshot permission')
})

test('invalid checks and unidentifiable transitions are rejected before input and stay private', async () => {
  const malformed = ['Private text', ['Private entry'], { 'Private key': 'Private value' }, { focus: { name: 'Private name' } }]
  for (const check of [...malformed, { focus: 'Private control', window: 'Private window', value: 'Private value' }]) {
    const logged = toolLogInput('mcp__computer__press_keys', { combo: 'Tab', expect: check })
    expect(JSON.stringify(logged)).not.toContain('Private')
  }
  const invalid = [
    ...malformed,
    {}, { mode: 'same' }, { mode: 'observe', focus: 'Private name' },
    { mode: 'transition', focused: true, role: 'text_field', editable: true },
    { mode: 'transition', focus: 'Private name' }, { mode: 'transition', application: ' ' },
    { mode: 'transition', window: ' ' }, { mode: 'Private mode' }, { role: 'Private role' },
    { window: 'Private title', value: 'Private value' }
  ]
  const f = fixture(...invalid.map(check => action('press_keys', { combo: 'Tab', expect: check })), text('Stopped.'))
  const rows = await f.runLogged()
  expect(f.sent).toEqual([])
  expect(JSON.stringify([rows, f.api.requests])).not.toContain('Private')
})

test('Mac readiness replies gate verification, queued input and automatic screenshots across the native pipe', async () => {
  const tab = { kind: 'press_keys', combo: 'Tab', expect: { focus: 'Name' } }
  const enter = { kind: 'press_keys', combo: 'Enter' }
  const switchApp = { kind: 'press_keys', combo: 'Cmd+Tab', expect: { mode: 'transition', window: 'Editor', focus: 'Name' } }
  const f = fixture(batch(switchApp, { kind: 'type_text', text: 'Ada', expect: { focus: 'Name', value: 'Ada' } }, enter),
    batch(tab, enter))
  // Script only the helper's responses. Run the real batch and JSON transport.
  const steps = [
    ['press_keys', {}, 'transition'],
    ['waitForUpdate', {}],
    ['verify', { verification: { ...confirmed, transitioned: true, window: 'match', focus: 'match' } }],
    ['type_text', {}, 'same'],
    ['waitForUpdate', { error: 'The foreground app is still busy.' }],
    ['look_at_screen', { frame: f.frame }],
    ['press_keys', {}, 'same'],
    ['waitForUpdate', { takeover: true }]
  ]
  const helper = `
    import { createInterface } from 'node:readline'
    const steps = ${JSON.stringify(steps)}
    createInterface({ input: process.stdin }).on('line', line => {
      const action = JSON.parse(line)
      if (action.input) return console.log('{"ready":true}')
      const [kind, result, baseline] = steps.shift()
      if (action.kind !== kind || action.baseline !== baseline) throw new Error('Unexpected action')
      console.log(JSON.stringify(result))
    })`
  f.request.open = stop => openNative('macos', process.execPath, ['-e', helper], '{"input":true}', stop)
  await expect(f.run()).rejects.toThrow('took over')
  expect(f.api.requests).toHaveLength(2)
  expect(f.screenshotResult(1)[1].text).toContain('still busy. Skipped 1')
  expect(JSON.stringify(f.api.requests)).not.toContain('Ada')
}, 15_000)

test('the desktop runner passes the turn 40 screenshot to the next request and continues', async () => {
  const f = fixture(...Array.from({ length: 39 }, look), action('click', { x: 20, y: 30 }),
    action('press_keys', { combo: 'Escape' }), text('Checked.'))
  await f.run()
  expect(f.api.requests).toHaveLength(42)
  expect(f.screenshotResult(40)[0].text).toContain('click sent')
  expect(f.sent.at(-2)).toEqual({ kind: 'press_keys', keys: ['escape'] })
  expect(f.answer()).toBe('Checked.')
  expect(f.closed()).toBe(true)
})

test('single inputs return an automatic frame, and look_at_screen still refreshes it', async () => {
  const p = { x: 20, y: 30 }
  const f = fixture(look(), action('move_mouse', p), action('click', p), type('Blue moon'),
    action('press_keys', { combo: 'Ctrl+Shift+Left' }), type('sun'),
    action('scroll', { ...p, direction: 'up', amount: 2 }), action('drag', { from_x: 10, from_y: 15, ...p }),
    look(), text('Finished.'))
  await f.run()
  const inputs: Action[] = [
    { kind: 'move_mouse', ...p }, { kind: 'click', ...p, button: 'left', count: 1 },
    { kind: 'type_text', text: 'Blue moon' }, { kind: 'press_keys', keys: ['ctrl', 'shift', 'left'] },
    { kind: 'type_text', text: 'sun' }, { kind: 'scroll', ...p, direction: 'up', amount: 2 },
    { kind: 'drag', ...p, from_x: 10, from_y: 15 }
  ]
  const screen: Action = { kind: 'look_at_screen' }
  expect(f.sent).toEqual([screen, ...inputs.flatMap(a => [a, screen]), screen])
  for (const req of f.api.requests.slice(1)) {
    expect(req.body.input.at(-1).output.at(-1)).toMatchObject({ type: 'input_image', image_url: 'data:image/png;base64,YWJj' })
  }
  const first = f.api.requests[0]!.body
  expect(first.tools.map((t: { name: string }) => t.name).sort()).toEqual(
    ['mcp__computer__computer', 'mcp__computer__look_at_screen'])
  for (const { body } of f.api.requests) {
    expect(body).toMatchObject({ model: 'gpt-6.1-terra', reasoning: { effort: 'medium' }, parallel_tool_calls: false })
  }
  expect(first.tools.find((t: { name: string }) => t.name === 'mcp__computer__computer')
    .parameters.properties.actions).toMatchObject({ type: 'array', minItems: 1 })
  expect(first.store).toBe(false)
  expect(JSON.stringify(f.api.requests.at(-1)!.body.input)).not.toContain('Blue moon')
  expect(f.answer()).toBe('Finished.')
  expect(f.closed()).toBe(true)
  expect(readdirSync(f.request.sessionsDir)).toEqual([])
})

test('no input permission, even when the model claims success', async () => {
  const f = fixture(look(), type('disallowed'), text('Done!'))
  f.request.permissions.input = false
  await f.run()
  expect(f.api.requests[0]!.body.instructions).toContain('not authorized')
  expect(f.api.requests[0]!.body.instructions).not.toContain('Win+S')
  expect(f.api.requests[0]!.body.instructions).not.toContain('reversible change')
  expect(f.sent).toEqual([{ kind: 'look_at_screen' }])
  expect(f.output(2)).toContain('permission unavailable')
  expect(f.answer()).toBe('Done!')
})

test('no screenshot permission, bad inputs and unknown tools never reach the desktop', async () => {
  const f = fixture(look(), action('click', { x: 2, y: 1 }), action('click', { x: -1, y: 2 }), action('open'), text('Stopped.'))
  f.request.permissions.screenshots = false
  await f.run()
  expect(f.sent).toEqual([])
})

test('check both drag endpoints against the observed screenshot', async () => {
  const f = fixture(look(), action('drag', { x: 0, y: 0, from_x: 800, from_y: 0 }), action('click', { x: 0, y: 600 }), text('Stopped.'))
  await f.run()
  expect(f.sent).toEqual([{ kind: 'look_at_screen' }])
})

const typeThenLook = () => calls([
  { name: 'mcp__computer__computer', args: { actions: [{ kind: 'type_text', text: 'Blue moon' }] }, id: 'type' },
  { name: 'mcp__computer__look_at_screen', id: 'inspect' }
])

test('an extra tool call cannot duplicate an automatic screenshot', async () => {
  const f = fixture(typeThenLook(), text('Finished.'))
  await f.run()
  expect(f.kinds()).toEqual(['type_text', 'look_at_screen'])
})

test('verified inputs execute in order and return one screenshot under the batch ID', async () => {
  const focus = 'Address and search bar'
  const value = 'example.org'
  const f = fixture(call('mcp__computer__computer', { actions: [
    { kind: 'press_keys', combo: 'Ctrl+L', expect: { focus } },
    { kind: 'type_text', text: value, expect: { focus, value } },
    { kind: 'press_keys', combo: 'Enter' }
  ] }, 'go'), text('Finished.'))
  const waits: number[] = []
  f.desktop.waitForUpdate = async () => { waits.push(f.sent.length) }
  const checks: unknown[] = []
  f.desktop.verify = async check => {
    checks.push([waits.length, check])
    return check.value === undefined ? matched : { ...matched, value: 'match' }
  }
  const rows = await f.runLogged()
  expect(waits).toEqual([1, 2, 3])
  expect(checks).toEqual([[1, { focus }], [2, { focus, value }]])
  expect(f.sent).toEqual([
    { kind: 'press_keys', keys: ['ctrl', 'l'] }, { kind: 'type_text', text: value },
    { kind: 'press_keys', keys: ['enter'] }, { kind: 'look_at_screen' }
  ])
  expect(rows.filter(r => r.event === 'model.request').at(-1).imageCallIds).toEqual(['go'])
  const timing = rows.filter(r => r.event === 'desktop.wait')
  expect(timing.map(r => [r.callId, r.actionIndex, r.kind, r.outcome])).toEqual([
    ['go', 1, 'press_keys', 'returned'], ['go', 2, 'type_text', 'returned'], ['go', 3, 'press_keys', 'returned']
  ])
  for (const row of timing) expect(row.durationMs).toBeGreaterThanOrEqual(0)
  expect(rows.filter(r => r.event === 'tool.result').map(r => r.status)).toEqual(['ok'])
  expect(rows.filter(r => r.event === 'desktop.verify').map(r => [r.callId, r.actionIndex, r.expected, r.result])).toEqual([
    ['go', 1, ['focus'], matched],
    ['go', 2, ['focus', 'value'], { ...matched, value: 'match' }]
  ])
  expect(JSON.stringify(rows)).not.toContain(value)
  expect(JSON.stringify(rows)).not.toContain(focus)
  expect(JSON.stringify(f.api.requests.at(-1)!.body.input)).not.toContain(value)
})

test('a focused control with a different accessible name stops input and leaves only local comparison evidence', async () => {
  const check = { window: 'Private title', focus: 'Private recipient', value: 'Private value' }
  const f = fixture(look(), call('mcp__computer__computer', { actions: [
    { kind: 'click', x: 22, y: 17, expect: check },
    { kind: 'type_text', text: 'Private text', expect: { window: 'Private skipped title', focus: 'Private skipped label' } },
    { kind: 'press_keys', combo: 'Enter' }
  ] }, 'recipient'), text('Stopped.'))
  const result = { ...mismatch, window: 'match' as const, enabled: true, hasKeyboardFocus: true, controlTypeId: 50004 }
  let received: unknown
  f.desktop.verify = async expected => {
    received = expected
    return { ...result, name: 'Private observed label', title: 'Private observed window' }
  }
  const rows = await f.runLogged('windows')
  expect(received).toEqual(check)
  expect(f.kinds()).toEqual(['look_at_screen', 'click', 'look_at_screen'])
  expect(f.api.requests).toHaveLength(3)
  const checks = rows.filter(r => r.event === 'desktop.verify')
  expect(checks).toHaveLength(1)
  expect(checks[0]).toMatchObject({ turn: 2, request: 2, callId: 'recipient', actionIndex: 1, expected: ['window', 'focus', 'value'] })
  expect(checks[0].result).toEqual(result)
  expect(JSON.stringify([rows, f.api.requests])).not.toContain('Private')
  expect(JSON.stringify(f.api.requests)).not.toMatch(/focus_mismatch|hasKeyboardFocus|50004/)
  expect(f.output()[0].text).toContain('Skipped 2')
})

test('Windows draft recipient distinguishes a name mismatch from missing value evidence after replanning', async () => {
  // Replay the recipient batch from the Windows run. The second batch is a
  // scripted alternative after inspecting the screenshot, never an automatic retry.
  const address = 'recipient@example.invalid'
  const exact = { focus: 'To recipients' }
  const field = { mode: 'same', role: 'text_field', editable: true, focused: true }
  const recipient = (id: string, target: object) => call('mcp__computer__computer', { actions: [
    { kind: 'click', x: 973, y: 346, expect: target },
    { kind: 'type_text', text: address, expect: { ...target, value: address } },
    { kind: 'press_keys', combo: 'Enter' }
  ] }, id)
  for (const readable of [true, false]) {
    const f = fixture(look(), recipient('exact', exact), recipient('semantic', field), text('Draft only.'))
    f.frame.width = 1440
    f.request.instruction = 'Fill in the recipient of this draft. Do not send.'
    const edit = { ...confirmed, sameWindow: true, role: 'match', editable: true } as const
    const checks: unknown[] = []
    f.desktop.verify = async check => {
      checks.push(check)
      if (check.focus) return {
        ...mismatch, sameWindow: true, enabled: true, password: false, hasKeyboardFocus: true, controlTypeId: 50004,
        stage: 'focus_name', detail: 'mismatch', name: 'Private observed recipient name'
      }
      if (check.value === undefined) return edit
      if (!readable) return {
        ...edit, verified: false, outcome: 'unknown', reason: 'unavailable',
        value: 'unavailable', stage: 'value', detail: 'unsupported'
      }
      return { ...edit, value: 'match' }
    }
    const rows = await f.runLogged('windows')
    expect(checks).toEqual([exact, field, { ...field, value: address }])
    const screen: Action = { kind: 'look_at_screen' }
    const click: Action = { kind: 'click', x: 973, y: 346, button: 'left', count: 1 }
    const enter: Action = { kind: 'press_keys', keys: ['enter'] }
    expect(f.sent).toEqual([
      screen, click, screen, click, { kind: 'type_text', text: address }, ...(readable ? [enter] : []), screen
    ])
    const evidence = rows.filter(r => r.event === 'desktop.verify')
    expect(evidence).toHaveLength(3)
    for (const row of evidence) expect(row.durationMs).toBeGreaterThanOrEqual(0)
    expect(evidence[0]).toMatchObject({
      callId: 'exact', actionIndex: 1, expected: ['focus'],
      result: { stage: 'focus_name', detail: 'mismatch', reason: 'focus_mismatch', hasKeyboardFocus: true }
    })
    expect(evidence[2]).toMatchObject({
      callId: 'semantic', actionIndex: 2, result: readable ? { outcome: 'confirmed', value: 'match' }
        : { outcome: 'unknown', stage: 'value', detail: 'unsupported' }
    })
    expect(rows.find(r => r.event === 'model.request' && r.turn === 3).imageCallIds).toContain('exact')
    expect(f.screenshotResult(2)[0].text).toMatch(/contradicted.*Skipped 2/)
    expect(f.screenshotResult(3)[1].text).toMatch(readable ? /type_text confirmed/ : /unknown.*Skipped 1/)
    expect(JSON.stringify([rows, f.api.requests])).not.toMatch(/To recipients|Private observed|recipient@example/)
    expect(JSON.stringify(f.api.requests)).not.toMatch(/focus_name|focus_mismatch|hasKeyboardFocus|50004|"unsupported"|"mismatch"/)
  }
})

test('replay preserves validated verification metadata and hides private strings', () => {
  const safe = { mode: 'transition', role: 'text_field', editable: true, focused: true, enabled: true, selected: false }
  const check = { ...safe, application: 'Private app', window: 'Private title', focus: 'Private name', value: 'Private text' }
  const key = { kind: 'press_keys', combo: 'Tab' }
  const logged = toolLogInput('mcp__computer__computer', { actions: [{ ...key, expect: check }] })
  const hidden = '[text hidden]'
  expect(logged).toEqual({ actions: [{ ...key, expect: { ...safe, application: hidden, window: hidden, focus: hidden, value: hidden } }] })
  for (const field of Object.keys(safe)) {
    const invalid = toolLogInput('mcp__computer__press_keys', { expect: { ...check, [field]: 'Private text' } })
    expect(JSON.stringify(invalid)).not.toContain('Private')
  }
})

test('missing, unavailable and mismatched checks stop the batch and show the last attempted input', async () => {
  const cases = {
    missing: { reason: 'missing_check', stage: 'expectation', detail: 'missing' },
    unavailable: { reason: 'unavailable', stage: 'transport', detail: 'unsupported' },
    mismatch: { reason: 'focus_mismatch' },
    error: { reason: 'unavailable', stage: 'transport', detail: 'exception' },
    timeout: { reason: 'timeout', stage: 'transport', detail: 'timeout' }
  }
  for (const [mode, evidence] of Object.entries(cases)) {
    const f = fixture(batch(
      { kind: 'press_keys', combo: 'Ctrl+L', expect: mode === 'missing' ? undefined : { focus: 'Address' } },
      { kind: 'type_text', text: 'unwanted' },
      { kind: 'press_keys', combo: 'Enter' }
    ), text('Stopped.'))
    if (mode === 'mismatch') f.desktop.verify = async () => mismatch
    if (mode === 'error') f.desktop.verify = async () => { throw new Error('Private verification error') }
    if (mode === 'timeout') f.desktop.verify = async () => { throw new TimedOut('Private check', 100) }
    const rows = await f.runLogged()
    const check = rows.find(r => r.event === 'desktop.verify')
    expect(check.result).toMatchObject({ verified: false, ...evidence })
    expect(check.durationMs).toBeGreaterThanOrEqual(0)
    expect(JSON.stringify([rows, f.api.requests])).not.toContain('Private')
    expect(f.kinds()).toEqual(['press_keys', 'look_at_screen'])
    expect(f.screenshotResult()[0].text).toContain('Skipped 2')
  }
})

test.each(['verification', 'readiness'])('takeover during %s stops queued input and automatic capture', async stage => {
  const f = fixture(batch(
    { kind: 'press_keys', combo: 'Tab', expect: { focus: 'Name' } },
    { kind: 'type_text', text: 'unwanted' }
  ))
  if (stage === 'readiness') f.desktop.waitForUpdate = async () => f.takeover()
  else f.desktop.verify = async () => {
    f.takeover()
    return matched
  }
  await expect(f.run()).rejects.toThrow('took over')
  expect(f.kinds()).toEqual(['press_keys'])
  expect(f.closed()).toBe(true)
})

test('without diagnostics a protected field still stops the batch without extra captures, requests or saved history', async () => {
  const f = fixture(batch(
    { kind: 'press_keys', combo: 'Tab', expect: { focus: 'Private label', value: 'Private value' } },
    { kind: 'type_text', text: 'Private text' }
  ), text('Stopped.'))
  f.desktop.verify = async () => ({ outcome: 'contradicted', verified: false, reason: 'password', enabled: true })
  await f.run()
  expect(f.kinds()).toEqual(['press_keys', 'look_at_screen'])
  expect(f.api.requests).toHaveLength(2)
  expect(JSON.stringify(f.api.requests)).not.toMatch(/Private|password|desktop\.verify/)
  expect(readdirSync(f.request.sessionsDir)).toEqual([])
})

test('even a verified action cannot authorize stale pixel targets', async () => {
  const f = fixture(look(), batch(
    { kind: 'click', x: 2, y: 5, expect: { window: 'Editor' } },
    { kind: 'click', x: 4, y: 6 }
  ), text('Stopped.'))
  f.desktop.verify = async () => ({ ...confirmed, window: 'match' })
  await f.run()
  expect(f.kinds()).toEqual(['look_at_screen', 'click', 'look_at_screen'])
  expect(f.output()[1].text).toContain('screen may have changed')
})

test('partial input returns a frame, while failed capture leaves no usable pixel coordinates', async () => {
  const f = fixture(look(), type('partial'), type('next'), action('click', { x: 5, y: 5 }), text('Stopped.'))
  const perform = f.desktop.perform
  f.desktop.perform = async (a, signal) => {
    const result = await perform(a, signal)
    if (a.kind === 'type_text' && a.text === 'partial') throw new Error('Partial input')
    if (f.sent.length === 5) throw new Error('Capture failed')
    return result
  }
  await f.run()
  expect(f.screenshotResult(2)[0].text).toContain('Partial input')
  expect(f.output(3)).toContain('Screenshot failed')
  expect(f.kinds()).toEqual(['look_at_screen', 'type_text', 'look_at_screen', 'type_text', 'look_at_screen'])
})

test('automatic feedback requires screenshot permission and stops on takeover', async () => {
  const f = fixture(type('allowed'), text('Sent.'))
  f.request.permissions.screenshots = false
  await f.run()
  expect(f.kinds()).toEqual(['type_text'])

  const stopped = fixture(type('allowed'))
  const perform = stopped.desktop.perform
  stopped.desktop.perform = async (a, signal) => {
    if (a.kind === 'look_at_screen') stopped.takeover()
    return perform(a, signal)
  }
  await expect(stopped.run()).rejects.toThrow('took over')
  expect(stopped.api.requests).toHaveLength(1)
  expect(stopped.closed()).toBe(true)
})

test('Stop during an action aborts it, skips subsequent calls and closes the desktop', async () => {
  const f = fixture(typeThenLook())
  let aborted = false
  f.desktop.perform = async (a, signal) => {
    f.sent.push(a)
    signal.addEventListener('abort', () => { aborted = true })
    f.controller.abort(new Error('Stopped by user'))
  }
  await expect(f.run()).rejects.toThrow('Stopped by user')
  expect(aborted).toBe(true)
  expect(f.sent).toHaveLength(1)
  expect(f.closed()).toBe(true)
})

test('the runner uses the ChatGPT session throughout the tool loop, including after a 401', async () => {
  const f = fixture(httpError(401, { code: null, type: 'invalid_request_error', message: 'Expired' }), look(), text('Ready.'))
  let token = 'stale'
  let stale: string | undefined
  f.request.auth = { kind: 'login', account: {
    token: async () => token,
    refresh: async value => { stale = value; token = 'fresh'; return token },
    invalidate() { throw new Error('Unexpected invalidation') }
  } }
  const rows = await f.runLogged()
  expect(stale).toBe('stale')
  expect(f.api.requests.map(r => r.headers.get('authorization'))).toEqual(['Bearer stale', 'Bearer fresh', 'Bearer fresh'])
  expect(f.api.requests[0]!.body.truncation).toBeUndefined()
  expect(rows.filter(r => r.event === 'model.request').map(r => [r.turn, r.request])).toEqual([[1, 1], [1, 2], [2, 3]])
  expect(rows.filter(r => r.event === 'model.retry')).toHaveLength(1)
  expect(JSON.stringify(rows)).not.toMatch(/Bearer stale|Bearer fresh/)
  expect(f.sent).toEqual([{ kind: 'look_at_screen' }])
})

test('a disconnected ChatGPT account is invalidated without switching to an API key', async () => {
  const f = fixture(httpError(401, { code: 'subscription_sharing_invalid_user', type: 'invalid_request_error', message: 'Disconnected' }))
  let invalidated = false
  f.request.auth = { kind: 'login', account: {
    token: async () => 'disconnected',
    refresh: async () => { throw new Error('Unexpected refresh') },
    invalidate() { invalidated = true }
  } }
  await expect(f.run()).rejects.toThrow()
  expect(invalidated).toBe(true)
  expect(f.api.requests).toHaveLength(1)
  expect(f.sent).toEqual([])
  expect(f.closed()).toBe(true)
})

function events(log: Diagnostics) {
  return readFileSync(join(log.directory, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
}

test('ordinary tool captures with content enabled link each returned image once to the dispatch timeline', async () => {
  const f = fixture(look(), action('click', { x: 24, y: 42 }), text('Done'))
  const log = await createDiagnostics('windows', tempDir(), { captureContent: true })
  f.request.diagnostics = log
  await f.run()
  const rows = events(log)
  const views = rows.filter(row => row.event === 'desktop.observe')
  const results = rows.filter(row => row.event === 'tool.result')
  expect(views).toHaveLength(2)
  expect(views.map(row => row.callId)).toEqual(results.map(row => row.callId))
  expect(views.map(row => row.screenshot)).toEqual(results.map(row => row.content.at(-1).screenshot))
  expect(readdirSync(log.directory).sort()).toEqual(['001.png', '002.png', 'events.jsonl'])
  const pointers = rows.filter(row => row.event === 'desktop.pointer')
  expect(pointers).toHaveLength(1)
  expect(pointers[0]).toMatchObject({ callId: views[1].callId, latestObservation: views[0].screenshot,
    kind: 'click', width: 800, height: 600,
    paths: [{ points: [{ x: 24, y: 42 }] }] })
  expect(rows.indexOf(views[0])).toBeLessThan(rows.indexOf(pointers[0]))
  expect(rows.indexOf(pointers[0])).toBeLessThan(rows.indexOf(views[1]))
})

test('diagnostics link screenshot files to the requests that actually included them', async () => {
  const f = fixture(call('mcp__computer__look_at_screen', {}, 'screen1'), action('click', { x: 43, y: 57 }),
    type('private typed content'), action('press_keys', { combo: 'Ctrl+Z' }), look(), text('I checked.'))
  const log = await f.log()
  f.request.auth = { kind: 'apiKey', key: 'never-log-this-credential' }
  await f.run()
  const rows = events(log)
  expect(rows[0]).toMatchObject({ event: 'run.start', instruction: f.request.instruction, desktop: 'fixture' })
  expect(rows.at(-1)).toMatchObject({ event: 'run.end', outcome: 'returned', turn: 6 })
  expect(rows.every((r, i) => Number.isFinite(Date.parse(r.at)) && r.elapsedMs >= (rows[i - 1]?.elapsedMs ?? 0))).toBe(true)
  const requests = rows.filter(r => r.event === 'model.request')
  expect(requests).toHaveLength(f.api.requests.length)
  expect(requests[0].imageCallIds).toEqual([])
  expect(requests[1].imageCallIds).toEqual(['screen1'])
  const replies = rows.filter(r => r.event === 'model.response')
  expect(replies[1].calls[0].input.actions).toEqual([{ kind: 'click', x: 43, y: 57 }])
  expect(replies[3].calls[0].input.actions[0].combo).toBe('Ctrl+Z')
  expect(replies.at(-1).text).toBe('I checked.')
  const capture = rows.find(r => r.event === 'tool.result' && r.callId === 'screen1')
  expect(capture.durationMs).toBeGreaterThanOrEqual(0)
  expect(capture.content[1]).toEqual({ screenshot: '001.png' })
  const click = replies[1].calls[0].id
  expect(rows.find(r => r.event === 'tool.result' && r.callId === click).content.at(-1)).toEqual({ screenshot: '002.png' })
  expect(requests[2].imageCallIds).toEqual(['screen1', click])
  expect(readdirSync(log.directory).sort()).toEqual(['001.png', '002.png', '003.png', '004.png', '005.png', 'events.jsonl'])
  const png = join(log.directory, '001.png')
  expect(readFileSync(png).toString('base64')).toBe(f.output(1)[1].image_url.split(',')[1])
  if (process.platform !== 'win32') {
    expect(statSync(log.directory).mode & 0o077).toBe(0)
    expect(statSync(png).mode & 0o077).toBe(0)
    expect(statSync(join(log.directory, 'events.jsonl')).mode & 0o077).toBe(0)
  }
  expect(JSON.stringify(rows)).not.toMatch(/never-log-this-credential|private typed content|YWJj|data:image/)
})

test.each([false, true])('takeover cancels the pending stream and closes the desktop (diagnostics %s)', async diagnostics => {
  const f = fixture(look(), () => {
    setTimeout(f.takeover, 20)
    return hanging([])
  })
  const log = diagnostics ? await f.log('windows') : null
  if (log) f.frame.mimeType = 'image/jpeg'
  await expect(f.run()).rejects.toThrow('took over')
  expect(f.sent).toEqual([{ kind: 'look_at_screen' }])
  expect(f.closed()).toBe(true)
  if (!log) return
  const rows = events(log)
  expect(rows.find(r => r.event === 'run.stop')).toMatchObject({ lastEvent: 'model.stream', turn: 2, request: 2 })
  expect(rows.at(-1).outcome).toBe('takeover')
  expect(readFileSync(join(log.directory, '001.jpg')).toString('base64')).toBe(f.frame.data)
  expect(rows.filter(r => r.event === 'model.response')).toHaveLength(1)
})

test('takeover during capture leaves a start and stop without inventing a screenshot', async () => {
  const f = fixture(look())
  const log = await f.log()
  f.desktop.perform = async () => { f.takeover() }
  await expect(f.run()).rejects.toThrow('took over')
  expect(events(log).find(r => r.event === 'run.stop')).toMatchObject({ lastEvent: 'tool.start', request: 1 })
  expect(readdirSync(log.directory)).toEqual(['events.jsonl'])
})

test('diagnostics distinguish denied, skipped and failed calls and failed model requests', async () => {
  const f = fixture(calls([
    { name: 'mcp__computer__computer', id: 'deny', args: { actions: [{ kind: 'click', x: 2, y: 5 }] } },
    { name: 'mcp__computer__look_at_screen', id: 'skip' }
  ]), look(), httpError(400, { type: 'invalid_request_error', code: 'invalid_request', message: 'Invalid request' }))
  f.request.permissions.input = false
  f.desktop.perform = async () => { throw new Error('Capture failed') }
  const log = await f.log()
  await expect(f.run()).rejects.toThrow()
  const rows = events(log)
  const results = rows.filter(r => r.event === 'tool.result')
  expect(results.map(r => r.status)).toEqual(['denied', 'skipped', 'error'])
  expect(results[2].content.join(' ')).toContain('Capture failed')
  expect(rows.find(r => r.event === 'model.error').status).toBe(400)
  expect(rows.at(-1).outcome).toBe('failed')
})

test('a busy app stops the array and returns the current screen for a new decision', async () => {
  const f = fixture(batch(
    { kind: 'press_keys', combo: 'Enter', expect: { window: 'Editor' } },
    { kind: 'type_text', text: 'unwanted' }
  ), text('Still loading.'))
  f.desktop.waitForUpdate = async () => { throw new Error('Still loading') }
  f.desktop.verify = async () => matched
  const rows = await f.runLogged()
  expect(rows.filter(r => r.event === 'desktop.wait').map(r => r.outcome)).toEqual(['failed'])
  expect(f.kinds()).toEqual(['press_keys', 'look_at_screen'])
  expect(f.screenshotResult(1)[0].text).toContain('Still loading')
})

test('malformed arrays are rejected before dispatch and nested text and printable keys stay private', async () => {
  const f = fixture(batch(), batch(
    { kind: 'type_text', text: 'secret', expect: { focus: 'Test', value: 'private' } },
    { kind: 'press_keys', combo: 'z' },
    { kind: 'click', x: -1, y: 1 }
  ), text('Stopped.'))
  f.request.model = 'gpt-6.2-sol'
  await f.run()
  expect(f.api.requests[0]!.body.model).toBe('gpt-6.2-sol')
  expect(f.sent).toEqual([])
  const history = f.api.requests.at(-1)!.body.input
  const plan = JSON.parse(history.at(-2).arguments)
  expect(plan.actions[0]).toMatchObject({ text: '[text hidden]', expect: { value: '[text hidden]' } })
  expect(plan.actions[1].combo).toBe('[key hidden]')
  expect(JSON.stringify(history)).not.toMatch(/secret|private/)
})

test('invalid shortcuts stop the entire batch and give a private, actionable diagnostic', async () => {
  const f = fixture(batch(
    { kind: 'press_keys', combo: 'Tab', expect: { focus: 'Name' } },
    { kind: 'press_keys', combo: 'Ctrl+privateValue' }
  ), text('Stopped.'))
  f.desktop.verify = async () => matched
  const rows = await f.runLogged()
  expect(f.sent).toEqual([])
  const history = f.api.requests[1]!.body.input
  const reason = history.at(-1).output
  expect(reason).toContain('Input 2 (press_keys)')
  expect(reason).toContain('type_text')
  expect(reason).toContain('No inputs sent')
  expect(rows.find(r => r.event === 'tool.result').content[0]).toContain('Unsupported shortcut key')
  expect(JSON.stringify([history, rows])).not.toContain('privateValue')
})

test('the tool accepts compact paths with local timing and long explicit overrides', async () => {
  const paths = [
    { points: [[10, 20], [50, 20], [50, 60]] },
    { points: [[10, 20], [50, 20]], duration_ms: 7600 }
  ]
  const f = fixture(look(), action('pointer_path', { mode: 'drag', paths }), text('Finished.'))
  await f.run()
  const sent = f.sent[1]!
  if (sent.kind !== 'pointer_path') throw new Error('Expected a pointer path')
  expect(sent.paths[0]!.points.at(-1)).toMatchObject({ x: 50, y: 60 })
  expect(sent.paths[0]!.points.at(-1)!.ms).toBeGreaterThan(0)
  expect(sent.paths[1]!.points.at(-1)).toEqual({ x: 50, y: 20, ms: 7600 })
  const variants = wireParameters(f.api.requests[0]!.body, 'mcp__computer__computer').properties.actions.items.anyOf
  const schema = (kind: string) => variants.find((v: { properties: { kind: { enum: string[] } } }) =>
    v.properties.kind.enum[0] === kind).properties
  const pathList = schema('pointer_path').paths
  expect(pathList.maxItems).toBeUndefined()
  const path = pathList.items
  expect(path.required).toEqual(['points', 'duration_ms'])
  expect(path.properties.points.maxItems).toBeUndefined()
  expect(path.properties.points.items.anyOf).toContainEqual(expect.objectContaining({
    type: 'array', minItems: 2, maxItems: 2
  }))
  expect(schema('press_keys').combo.description).toContain('Ctrl+Plus')
})

const route = { points: [{ x: 10, y: 20 }, { x: 50, y: 20 }, { x: 50, y: 60 }], duration_ms: 160 }
const hover = { kind: 'pointer_path', mode: 'move', paths: [route] }

test('the computer tool runs 11 strokes in one dispatch with one wait and one automatic frame', async () => {
  const paths = Array.from({ length: 11 }, (_, i) => ({
    points: [{ x: 120, y: 140 + i * 10 }, { x: 250, y: 140 + i * 10 }], duration_ms: 200
  }))
  const draw = { kind: 'pointer_path', mode: 'drag', paths }
  const f = fixture(look(), batch(draw), text('Finished.'))
  f.desktop.waitForUpdate = mock(async () => {})
  const rows = await f.runLogged()
  expect(f.kinds()).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
  expect(f.desktop.waitForUpdate).toHaveBeenCalledTimes(1)
  const sent = f.sent[1]!
  if (sent.kind !== 'pointer_path') throw new Error('Expected a pointer path')
  expect(sent.mode).toBe('drag')
  expect(sent.paths).toHaveLength(11)
  expect(sent.paths[10]!.points.at(-1)).toEqual({ x: 250, y: 240, ms: 200 })
  expect(f.output().filter((b: { type: string }) => b.type === 'input_image')).toHaveLength(1)
  // Log model waypoints, not every native motion sample.
  expect(rows.find(r => r.event === 'model.response' && r.turn === 2).calls[0].input.actions).toEqual([draw])
  expect(rows.find(r => r.event === 'tool.result' && r.turn === 2).content.at(-1)).toEqual({ screenshot: '002.png' })
})

test('a verified hover path can precede a keyboard action without reusing pixels', async () => {
  const f = fixture(look(), batch({ ...hover, expect: { focus: 'Menu' } }, { kind: 'press_keys', combo: 'Enter' }), text('Done.'))
  f.desktop.verify = async check => check.focus === 'Menu' ? matched : mismatch
  await f.run()
  expect(f.kinds()).toEqual(['look_at_screen', 'pointer_path', 'press_keys', 'look_at_screen'])
  expect(f.sent[1]).toMatchObject({ mode: 'move' })
})

test('paths require permission, a fresh frame and in-bounds waypoints throughout the group', async () => {
  const invalid = { ...route, points: [...route.points, { x: 800, y: 10 }] }
  const f = fixture(batch(hover), look(), batch({ ...hover, paths: [route, invalid] }),
    batch({ kind: 'press_keys', combo: 'Tab', expect: { window: 'Editor' } }, hover), text('Stopped.'))
  f.desktop.verify = async () => ({ ...confirmed, window: 'match' })
  await f.run()
  expect(f.kinds()).toEqual(['look_at_screen', 'press_keys', 'look_at_screen'])
  expect(f.output(1)).toContain('Look at the screen first')
  expect(f.output(3)).toContain('outside the screenshot')
  expect(f.output(4)[1].text).toContain('screen may have changed')
  const denied = fixture(look(), batch(hover), text('No permission.'))
  denied.request.permissions.input = false
  await denied.run()
  expect(denied.kinds()).toEqual(['look_at_screen'])
})

test('partial strokes stop the batch and return a fresh screenshot without replaying input', async () => {
  const f = fixture(look(), batch({ ...hover, mode: 'drag', paths: [route, route], expect: { window: 'Editor' } },
    { kind: 'press_keys', combo: 'Tab' }), text('Stopped.'))
  const perform = f.desktop.perform
  f.desktop.perform = async (a, signal) => {
    const result = await perform(a, signal)
    if (a.kind === 'pointer_path') throw new Error('Window changed. Completed 1 of 2 paths.')
    return result
  }
  await f.run()
  expect(f.kinds()).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
  expect(f.screenshotResult(2)[0].text).toContain('Completed 1 of 2 paths.')
})

const fieldQuery = {
  application: 'PrivateEditor', window: 'Private draft', name: 'Private subject', expected_value: 'Private old'
}
const readyField = () => mock(async () => ({ status: 'ready' as const }))
const inspectField = () => call('mcp__computer__inspect_field', fieldQuery)
const writeField = (token: string) => call('mcp__computer__write_field', { token, text: 'Private new' })

test('scripted model discovers a field from pixels, compares, replaces once and gets readback via the native pipe', async () => {
  // Both startup protocols use the same line-oriented requests after ready.
  const helper = `
    import { createInterface } from 'node:readline'
    let bound
    createInterface({ input: process.stdin }).on('line', line => {
      const a = JSON.parse(line)
      if (a.start) console.log('{"ready":true}')
      else if (a.kind === 'look_at_screen') console.log('{"frame":{"width":640,"height":480,"mimeType":"image/png","data":"YWJj"}}')
      else if (a.kind === 'inspect_field_at' && a.window === 'Private draft' && a.x === 150 && a.y === 90 && a.expected_value === 'Private old') {
        bound = a.token
        console.log('{"field":{"status":"ready"}}')
      } else if (a.kind === 'write_field' && bound && a.token === bound && a.text === 'Private new') {
        bound = undefined
        console.log('{"field":{"status":"written"}}')
      } else console.log('{"error":"Private data"}')
    })`
  for (const platform of ['windows', 'macos'] as const) {
    let token = ''
    const f = fixture(look(), call('mcp__computer__inspect_field_at', {
      x: 150, y: 90, window: fieldQuery.window, expected_value: fieldQuery.expected_value
    }), ({ body }) => {
      token = JSON.parse(body.input.at(-1).output).token
      return writeField(token)
    }, () => writeField(token), text('Finished.'))
    f.request.open = takeover => openNative(platform, process.execPath, ['-e', helper], '{"start":true}', takeover)
    const actions: string[] = []
    f.request.onAction = kind => actions.push(kind)
    const rows = await f.runLogged()
    expect(token).toMatch(/^[a-f0-9]{24}$/)
    const first = f.api.requests[0]!.body
    expect(first.instructions).toContain('inspect_field_at')
    expect(first.tools.map((t: { name: string }) => t.name)).toContain('mcp__computer__inspect_field')
    expect(f.screenshotResult(3)[0].text).toBe('{"status":"written"}')
    expect(f.output(4)).toBe('{"status":"stale"}')
    expect(actions).toEqual(['look_at_screen', 'inspect_field_at', 'write_field', 'look_at_screen'])
    expect(JSON.stringify([f.api.requests, rows])).not.toContain('Private')
    expect(JSON.stringify(rows)).not.toContain(token)
  }
}, 15_000)

test('field comparisons require observation, replacements require input too and use no implicit keyboard actions', async () => {
  for (const screenshots of [true, false]) {
    const f = fixture(inspectField(), writeField('invalid'), text('Stopped.'))
    f.request.permissions = { screenshots, input: !screenshots }
    f.desktop.field = readyField()
    await f.run()
    expect(f.desktop.field).toHaveBeenCalledTimes(Number(screenshots))
    if (screenshots) expect(f.desktop.field).toHaveBeenCalledWith(
      expect.objectContaining({ ...fieldQuery, kind: 'inspect_field' }), expect.any(AbortSignal))
    expect(f.output(1)).toContain(screenshots ? '{"status":"ready"}' : 'permission unavailable')
    expect(f.output(2)).toContain('permission unavailable')
    expect(f.sent).toEqual([])
    expect(JSON.stringify(f.api.requests)).not.toContain('Private')
  }
})

test('missing value, unknown constraints, invalid strings and stale pixels cannot bind or disclose field arguments', async () => {
  const f = fixture(...[
    { ...fieldQuery, expected_value: undefined }, { ...fieldQuery, other: 'Private extra' },
    { ...fieldQuery, window: '  ' }, { ...fieldQuery, name: 'Private\0name' }
  ].map(args => call('mcp__computer__inspect_field', args)),
  call('mcp__computer__inspect_field_at', { x: 0, y: 0, expected_value: '' }),
  look(), call('mcp__computer__inspect_field_at', { x: 800, y: 0, expected_value: '' }), text('Stopped.'))
  f.desktop.field = readyField()
  await f.run()
  expect(f.desktop.field).not.toHaveBeenCalled()
  expect(JSON.stringify(f.api.requests)).not.toContain('Private')
  expect(f.sent).toEqual([{ kind: 'look_at_screen' }])
})

test('a capture, intervening input, permission loss or a rejected token invalidates the inspection', async () => {
  for (const change of ['capture', 'input', 'permission', 'invalid']) {
    let token = ''
    const f = fixture(inspectField(), ({ body }) => {
      token = JSON.parse(body.input.at(-1).output).token
      if (change === 'permission') f.request.permissions.input = false
      if (change === 'capture') return look()
      if (change === 'input') return action('press_keys', { combo: 'Tab' })
      return writeField(change === 'invalid' ? 'invalid' : token)
    }, () => {
      f.request.permissions.input = true
      return writeField(token)
    }, text('Stopped.'))
    const requests: string[] = []
    f.desktop.field = async r => { requests.push(r.kind); return { status: 'ready' } }
    await f.run()
    expect(requests).toEqual(['inspect_field'])
    expect(f.output(3)).toContain('stale')
  }
})

test('inconsistent field evidence or exceptions never authorize queued inputs or leak raw fields', async () => {
  for (const invalid of ['inspect', 'write', 'exception']) {
    const f = fixture(inspectField(), ({ body }) => {
      const { token } = JSON.parse(body.input.at(-1).output)
      return calls([
        { name: 'mcp__computer__write_field', args: { token: token ?? 'invalid', text: 'Private new' }, id: 'replace' },
        { name: 'mcp__computer__computer', args: { actions: [{ kind: 'type_text', text: 'Private fallback' }] }, id: 'fallback' }
      ])
    }, text('Stopped.'))
    f.desktop.field = async r => {
      if (r.kind !== 'write_field') return invalid === 'inspect'
        ? { status: 'ready', value: 'Private result' } : { status: 'ready' }
      if (invalid === 'exception') throw new Error('Private result')
      return { status: 'ready' }
    }
    await f.run()
    const history = f.api.requests.at(-1)!.body.input
    expect(JSON.stringify(history)).toContain(invalid === 'inspect' ? 'incomplete' : 'uncertain')
    expect(history.at(-1).output).toContain('Skipped')
    expect(JSON.stringify(f.api.requests)).not.toContain('Private')
    expect(f.kinds()).toEqual(invalid === 'inspect' ? [] : ['look_at_screen'])
  }
})

test('Stop and takeover during a field operation cancel without capture', async () => {
  for (const operation of ['inspect_field', 'write_field']) {
    const f = fixture(inspectField(), ({ body }) => writeField(JSON.parse(body.input.at(-1).output).token))
    f.desktop.field = async request => {
      if (operation === request.kind) {
        if (operation === 'inspect_field') f.controller.abort(new Error('Stopped.'))
        else f.takeover()
      }
      return { status: 'ready' }
    }
    await expect(f.run()).rejects.toThrow(operation === 'inspect_field' ? 'Stopped' : 'took over')
    expect(f.sent).toEqual([])
  }
})

test('malformed field calls cannot expose selectors or replacement text under a different tool name', () => {
  const malformed = { kind: 'field', ...fieldQuery, text: 'Private new', token: 'Private token' }
  expect(JSON.stringify(toolLogInput('mcp__computer__computer', { actions: [malformed] }))).not.toContain('Private')
  expect(JSON.stringify(toolLogInput('mcp__computer__field', malformed))).not.toContain('Private')
})

test('a successful field inspection and a successful write each require a fresh model decision', async () => {
  const extra = { name: 'mcp__computer__computer', args: { actions: [{ kind: 'press_keys', combo: 'Enter' }] } }
  const f = fixture(calls([
    { name: 'mcp__computer__inspect_field', args: fieldQuery, id: 'inspect' },
    { ...extra, id: 'too-early' }
  ]), ({ body }) => calls([
    { name: 'mcp__computer__write_field', id: 'write', args: { token: JSON.parse(body.input.at(-2).output).token, text: '' } },
    { ...extra, id: 'too-late' }
  ]), text('Checked.'))
  const dispatched: string[] = []
  f.desktop.field = async r => {
    dispatched.push(r.kind)
    return { status: r.kind === 'write_field' ? 'written' : 'ready' }
  }
  await f.run()
  expect(dispatched).toEqual(['inspect_field', 'write_field'])
  for (const req of f.api.requests.slice(1)) expect(req.body.input.at(-1).output).toContain('Skipped')
  expect(f.sent).toEqual([{ kind: 'look_at_screen' }])
})

test('macOS observation-only captures prepare for point inspection only on request', async () => {
  const f = fixture(look(), call('mcp__computer__look_at_screen', { for_field: true }),
    call('mcp__computer__inspect_field_at', { x: 40, y: 10, expected_value: '' }), text('Checked.'))
  f.request.permissions.input = false
  f.request.open = async () => ({ ...f.desktop, platform: 'macos', field: async () => ({ status: 'ready' }) })
  await f.run()
  expect(f.api.requests[0]!.body.instructions).toContain('for_field true')
  expect(f.sent).toEqual([{ kind: 'look_at_screen' }, { kind: 'look_at_screen', for_field: true }])
  expect(f.output()).toBe('{"status":"ready"}')
})

const fill = { kind: 'fill_field', ...fieldQuery, section: 'Private section', text: 'Private new' }
const openFind = {
  kind: 'press_keys', combo: 'Ctrl+F',
  expect: { mode: 'transition', application: fieldQuery.application, focus: fieldQuery.name }
}
const noBaseline = {
  verified: false, outcome: 'unknown', reason: 'unavailable', stage: 'baseline_window', detail: 'missing'
} as const

test('one model call checks the current field independently and preserves an unknown transition in receipts and diagnostics', async () => {
  for (const proof of [noBaseline, { ...confirmed, application: 'match', focus: 'match', transitioned: true }] as const) {
    const f = fixture(look(), batch(openFind, fill), text('Checked.'))
    f.desktop.verify = async () => proof
    const requests: object[] = []
    let token = ''
    f.desktop.field = async r => {
      requests.push(r)
      if (r.kind === 'write_field') return { status: 'written', method: 'direct' }
      token = r.token
      return { status: 'ready' }
    }
    const rows = await f.runLogged()
    expect(requests).toEqual([
      { kind: 'inspect_field', ...fieldQuery, section: fill.section, token },
      { kind: 'write_field', token, text: fill.text }
    ])
    expect(token).toHaveLength(24)
    expect(f.kinds()).toEqual(['look_at_screen', 'press_keys', 'look_at_screen'])
    expect(f.api.requests).toHaveLength(3)
    const output = f.screenshotResult()
    expect(output[0].text).toContain(proof.outcome)
    expect(output[1].text).toContain('fill_field {"status":"written","method":"direct"}')
    expect(rows.find(r => r.event === 'desktop.verify').result.outcome).toBe(proof.outcome)
    const history = JSON.stringify([rows, f.api.requests])
    expect(history).not.toContain('Private')
    expect(history).not.toContain(token)
  }
})

test('a field cannot bypass observe, a missing check, contradictory evidence, malformed replies or pending typing', async () => {
  for (const [action, proof] of [
    [{ ...openFind, expect: { mode: 'observe' } }, noBaseline],
    [{ ...openFind, expect: undefined }, noBaseline],
    [{ ...openFind, expect: { focus: 'Private other' } }, noBaseline],
    [{ ...openFind, expect: { window: 'Private other' } }, noBaseline],
    [{ ...openFind, expect: { selected: true } }, noBaseline],
    [{ ...openFind, expect: { selected: true, focus: fieldQuery.name } },
      { ...noBaseline, selected: true, stage: 'focus_name', focus: 'unavailable' }],
    [{ kind: 'type_text', text: 'Private new', expect: openFind.expect }, noBaseline],
    [openFind, mismatch], [openFind, { ...noBaseline, password: true }],
    [openFind, { ...noBaseline, value: 'mismatch' }], [openFind, { ...noBaseline, enabled: false }],
    [openFind, { ...noBaseline, verified: true }], [openFind, { ...noBaseline, reason: 'missing_check' }]
  ] as const) {
    const f = fixture(batch(action, fill), text('Stopped.'))
    f.desktop.verify = async () => proof
    f.desktop.field = readyField()
    await f.run()
    expect(f.desktop.field).not.toHaveBeenCalled()
    expect(f.output()[0].text).toContain('Skipped 1')
    expect(JSON.stringify(f.api.requests)).not.toContain('Private')
  }
})

test('fill requires a complete destination and both permissions before the first input', async () => {
  for (const [screenshots, input] of [[true, false], [false, true], [true, true]] as const) {
    const f = fixture(...(screenshots && input ? [
      batch(openFind, { ...fill, name: undefined }), batch(openFind, { ...fill, expected_value: undefined }),
      batch(openFind, { ...fill, section: '' }), batch(openFind, { ...fill, extra: 'Private argument' }),
      batch(openFind, fill, { kind: 'press_keys', combo: 'Enter' })
    ] : [batch(openFind, fill)]), text('Stopped.'))
    f.request.permissions = { screenshots, input }
    f.desktop.field = readyField()
    await f.run()
    expect(f.desktop.field).not.toHaveBeenCalled()
    expect(f.sent).toEqual([])
    expect(JSON.stringify(f.api.requests)).not.toContain('Private')
  }
})

test('conditional fill respects loss of permission, Stop and takeover between inspection and dispatch', async () => {
  for (const loss of ['screenshots', 'input', 'stop', 'takeover'] as const) {
    const f = fixture(batch(openFind, fill), text('Stopped.'))
    f.desktop.verify = async () => noBaseline
    const requests: string[] = []
    f.desktop.field = async r => {
      requests.push(r.kind)
      if (loss === 'stop') f.controller.abort(new Error('Stopped.'))
      else if (loss === 'takeover') f.takeover()
      else f.request.permissions[loss] = false
      return { status: 'ready' }
    }
    if (loss === 'stop' || loss === 'takeover') await expect(f.run()).rejects.toThrow(/Stopped|took over/)
    else await f.run()
    expect(requests).toEqual(['inspect_field'])
    expect(f.kinds()).toEqual(loss === 'input' ? ['press_keys', 'look_at_screen'] : ['press_keys'])
  }
})

test('after clarification a field edit checks the live target and records uncertain delivery without retrying', async () => {
  for (const status of ['ambiguous', 'written', 'uncertain'] as const) {
    const f = fixture(call('mcp__task__ask_user', { question: 'Which field?' }), batch(fill), text('Review the result.'))
    const requests: string[] = []
    f.desktop.field = async r => {
      requests.push(r.kind)
      if (r.kind !== 'write_field') return { status: status === 'ambiguous' ? 'ambiguous' : 'ready' }
      return status === 'uncertain' ? { status, evidence: 'changed' } : { status }
    }
    const task = createComputerTask('Update the draft.')
    const request = { ...f.request, checkTarget: () => true }
    const { question } = await task.start(request)
    task.answer(question!, 'Subject.')
    const { progress } = await task.resume(request)
    expect(f.kinds()[0]).toBe('look_at_screen')
    expect(requests).toEqual(status === 'ambiguous' ? ['inspect_field'] : ['inspect_field', 'write_field'])
    if (status === 'uncertain') expect(progress.at(-1)).toMatchObject({ outcome: status, evidence: 'changed' })
    if (status === 'written') expect(progress.at(-1)?.outcome).toBe(status)
    expect(JSON.stringify(task.snapshot)).not.toContain('Private')
  }
})

test('fill returns refusal or uncertain readback without replay, leaking private details or issuing other actions', async () => {
  for (const status of ['ambiguous', 'protected', 'value_mismatch', 'unchanged', 'changed', 'invalid', 'exception'] as const) {
    const f = fixture(batch(fill), text('Stopped.'))
    const requests: string[] = []
    const attempted = ['unchanged', 'changed', 'invalid', 'exception'].includes(status)
    f.desktop.field = async r => {
      requests.push(r.kind)
      if (status === 'ambiguous' || status === 'protected' || status === 'value_mismatch') return { status }
      if (r.kind !== 'write_field') return { status: 'ready' }
      if (status === 'exception') throw new Error('Private error')
      if (status === 'invalid') return { status: 'written', evidence: 'changed', raw: 'Private value' }
      return { status: 'uncertain', evidence: status, method: 'keyboard' }
    }
    await f.run()
    expect(requests).toEqual(attempted ? ['inspect_field', 'write_field'] : ['inspect_field'])
    expect(f.kinds()).toEqual(['look_at_screen'])
    const output = f.output()[0].text
    expect(output).toContain(attempted ? 'uncertain' : status)
    if (status === 'unchanged' || status === 'changed') expect(output).toContain('"evidence":"' + status + '"')
    expect(JSON.stringify(f.api.requests)).not.toContain('Private')
  }
})

test.each(['pause', 'guide', 'stop', 'abort', 'takeover'] as const)(
  '%s yields even when the model ignores cancellation, then drops its late call', async event => {
    const pending = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    const f = fixture(() => {
      started.resolve()
      return pending.promise
    }, text('Fresh reply.'))
    const task = createComputerTask(f.request.instruction)
    const request = { ...f.request, checkTarget: () => true }
    const result = task.start(request)
    await started.promise
    if (event === 'guide') task.guide('Use the original style.')
    else if (event === 'takeover') f.takeover()
    else if (event === 'abort') f.controller.abort()
    else task[event]()
    expect(f.api.requests[0]!.signal?.aborted).toBe(true)
    const expected = event === 'guide' ? 'returned' : event === 'pause' ? 'paused' : event === 'takeover' ? 'takeover' : 'stopped'
    const snapshot = await result
    expect(snapshot.status).toBe(expected)
    expect(f.closed()).toBe(true)
    expect(f.sent).toEqual(event === 'guide' ? [{ kind: 'look_at_screen' }] : [])
    if (event === 'guide') expect(JSON.stringify(f.api.requests[1]!.body.input)).toContain('Use the original style.')
    else if (expected === 'stopped') await expect(task.resume(request)).rejects.toThrow()
    else expect(await task.resume(request)).toMatchObject({ id: snapshot.id, attempt: 2, status: 'returned' })
    pending.resolve(type('stale'))
    await Bun.sleep(0)
    expect(f.answer()).toBe(expected === 'stopped' ? '' : 'Fresh reply.')
    expect(f.sent.every(action => action.kind === 'look_at_screen')).toBe(true)
    expect(task.snapshot.progress).toEqual([])
  }
)

test('an old monitor cannot cancel a new attempt and resume cannot race desktop shutdown', async () => {
  const task = createComputerTask('Test the draft.')
  const closing = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const f = fixture(text('First.'), text('Second.'))
  const monitors: (() => void)[] = []
  const request = { ...f.request, checkTarget: () => true, open: async (takeover: () => void) => {
    monitors.push(takeover)
    monitors[0]!()
    if (monitors.length > 1) return f.desktop
    return { ...f.desktop, async close() { closing.resolve(); await closed.promise } }
  } }
  const first = task.start(request)
  await closing.promise
  await expect(task.resume(request)).rejects.toThrow()
  closed.resolve()
  expect((await first).status).toBe('takeover')
  expect((await task.resume(request)).status).toBe('returned')
  expect(f.answer()).toBe('First.')
})

test('a failed desktop shutdown prevents automatic continuation after a correction', async () => {
  const task = createComputerTask('Test the draft.')
  const f = fixture(() => {
    task.guide('Use smaller text.')
    return text('Superseded')
  }, text('Unwanted'))
  f.desktop.close = async () => { throw new Error('Shutdown failed') }
  await expect(task.start({ ...f.request, checkTarget: () => true })).rejects.toThrow('Shutdown failed')
  expect(task.snapshot.status).toBe('failed')
  expect(f.api.requests).toHaveLength(1)
})

test('a late helper close stays with the failed run and leaves the next Stop context alone', async () => {
  const f = fixture(text('First'), text('Second'))
  const log = await f.log()
  let lateClose: () => void
  f.desktop.close = async report => {
    report!({ timeoutMs: 5120, termination: 'already_exited', exitMs: 150 })
    lateClose = () => report!({ closeMs: 5900, exitMs: 150 })
    throw new TimedOut('Windows desktop shutdown', 5000)
  }
  await expect(f.run()).rejects.toThrow('shutdown')
  f.desktop.close = async () => {}
  f.request.open = async () => {
    lateClose()
    f.controller.abort()
    return f.desktop
  }
  await expect(f.run()).rejects.toThrow()
  const rows = events(log)
  expect(rows.filter(e => e.event === 'desktop.shutdown')).toMatchObject([
    { run: 1, termination: 'already_exited', timeoutMs: 5120 }, { run: 1, closeMs: 5900 }
  ])
  expect(rows.find(e => e.event === 'run.stop')).toMatchObject({ run: 2, lastEvent: 'run.start' })
  expect(rows.filter(e => e.event === 'desktop.closed').map(e => e.outcome)).toEqual(['failed', 'closed'])
})

test('task diagnostics omit the composed prompt and clarification arguments', async () => {
  const name = 'mcp__task__ask_user'
  expect(toolLogInput(name, { question: 'private', extra: 'private' })).toEqual({ question: '[hidden]' })
  const f = fixture(call(name, { question: 'Private question?' }), text('Thanks.'))
  const log = await f.log()
  const request = { ...f.request, checkTarget: () => true }
  const task = createComputerTask('Private instruction')
  const { question } = await task.start(request)
  task.answer(question!, 'Private answer')
  await task.resume(request)
  expect(events(log).filter(e => e.event === 'run.end').map(e => e.outcome)).toEqual(['waiting', 'returned'])
  expect(JSON.stringify(events(log))).not.toMatch(/Private|YWJj/)
})

test('task diagnostics group attempts and save the fresh continuation image in sequence with tool frames', async () => {
  const f = fixture(look(), call('mcp__task__ask_user', { question: 'Continue?' }), look(), text('Thanks.'))
  const log = await f.log()
  const request = { ...f.request, checkTarget: () => true }
  const task = createComputerTask('Private instruction')
  const { id, question } = await task.start(request)
  task.answer(question!, 'Yes')
  f.frame.mimeType = 'image/jpeg'
  f.frame.data = Buffer.from('latest frame').toString('base64')
  await task.resume(request)

  const rows = events(log)
  const starts = rows.filter(row => row.event === 'run.start')
  expect(starts).toHaveLength(2)
  expect(starts[0]).toMatchObject({ run: 1, taskId: id, attempt: 1, version: 1, turn: 0, request: 0 })
  expect(starts[1]).toMatchObject({ run: 2, taskId: id, attempt: 2, version: 4, turn: 0, request: 0 })
  const resumed = rows.filter(row => row.run === 2)
  expect(resumed.find(row => row.event === 'desktop.observe')).toMatchObject({
    screenshot: '002.jpg', width: 800, height: 600, turn: 0, request: 0
  })
  expect(resumed.find(row => row.event === 'model.request')).toMatchObject({ turn: 1, request: 1 })
  expect(resumed.at(-1)).toMatchObject({ event: 'run.end', outcome: 'returned' })
  expect(f.kinds()).toEqual(['look_at_screen', 'look_at_screen', 'look_at_screen'])
  expect(readdirSync(log.directory).sort()).toEqual(['001.png', '002.jpg', '003.jpg', 'events.jsonl'])
  expect(readFileSync(join(log.directory, '002.jpg')).toString('base64')).toBe(f.frame.data)
  expect(JSON.stringify(rows)).not.toContain(f.frame.data)
})

test('a target change during continuation capture keeps the rejected frame out of diagnostics', async () => {
  const f = fixture(call('mcp__task__ask_user', { question: 'Continue?' }))
  const log = await f.log()
  let active = true
  const request = { ...f.request, checkTarget: () => active }
  const task = createComputerTask('Read the draft.')
  const { question } = await task.start(request)
  task.answer(question!, 'Yes')
  f.desktop.perform = async () => { active = false; return f.frame }
  expect((await task.resume(request)).status).toBe('paused')
  expect(events(log).some(row => row.event === 'desktop.observe')).toBe(false)
  expect(readdirSync(log.directory)).toEqual(['events.jsonl'])
})

test('takeover diagnostics retain an unresolved dispatch without the input payload', async () => {
  const f = fixture(look(), type('Private input'))
  const log = await f.log()
  const task = createComputerTask('Write a draft.')
  f.desktop.perform = async action => {
    if (action.kind === 'look_at_screen') return f.frame
    f.takeover()
  }
  expect((await task.start({ ...f.request, checkTarget: () => true })).status).toBe('takeover')
  const rows = events(log)
  expect(rows.filter(row => row.event === 'desktop.action')).toMatchObject([
    { kind: 'type_text', outcome: 'dispatched' }
  ])
  expect(rows.find(row => row.event === 'run.stop').lastEvent).toBe('desktop.action')
  expect(JSON.stringify(rows)).not.toContain('Private input')
})

test('an attempt timeout stops the task and retains its diagnostic cause', async () => {
  const f = fixture(() => {
    f.controller.abort(new DOMException('Expired', 'TimeoutError'))
    return text('Too late')
  })
  const log = await f.log()
  const task = createComputerTask('Wait for a reply.')
  expect((await task.start({ ...f.request, checkTarget: () => true })).status).toBe('stopped')
  expect(events(log).at(-1)).toMatchObject({ event: 'run.end', outcome: 'timeout' })
})

test('a replan cannot reuse a field binding from the superseded reply', async () => {
  const task = createComputerTask('Edit one field.')
  let oldToken = ''
  const f = fixture(inspectField(), ({ body }) => {
    oldToken = JSON.parse(body.input.at(-1).output).token
    task.guide('Leave the earlier field alone.')
    return writeField(oldToken)
  }, () => writeField(oldToken), text('Stopped.'))
  const field = readyField()
  f.desktop.field = field
  const result = await task.start({ ...f.request, checkTarget: () => true })
  expect(oldToken).toHaveLength(24)
  expect(field).toHaveBeenCalledTimes(1)
  expect(f.output()).toContain('stale')
  expect(JSON.stringify(f.api.requests[2]!.body.input)).not.toContain(oldToken)
  expect(JSON.stringify(result)).not.toMatch(/Private|token/)
})

test('a correction during local inspection cancels the pending fill and keeps only newer guidance', async () => {
  const task = createComputerTask('Edit one field.')
  const f = fixture(batch(fill), text('Replanned.'))
  const sent: string[] = []
  f.desktop.field = async request => {
    sent.push(request.kind)
    task.guide('Use a smaller size.')
    task.guide('Actually, keep the previous size.')
    return { status: 'ready' }
  }
  const result = await task.start({ ...f.request, checkTarget: () => true })
  expect(sent).toEqual(['inspect_field'])
  expect(result.progress).toEqual([])
  expect(f.api.requests).toHaveLength(2)
  expect(JSON.stringify(f.api.requests[1]!.body.input)).toMatch(/smaller size.*previous size/)
  expect(JSON.stringify(f.api.requests[1]!.body.input)).not.toContain('Private')
})
