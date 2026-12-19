import { expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'
import { scoreTransport, scoreValidation } from '../scripts/desktop-bench/hands-free/pilot'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask, type ComputerTaskRequest } from '../src/main/computer/run'
import type { Action } from '../src/main/computer/desktop'
import { call, calls, fakeApi, sse, text, type Responder } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-plan-actions-')
const update = 'mcp__plan__update_plan'
const computer = 'mcp__computer__computer'
const look = 'mcp__computer__look_at_screen'
const ask = 'mcp__task__ask_user'
const steps = [{ id: 'line', goal: 'Draw one line', status: 'pending' }]
const plan = (version = 0) => ({ id: 'plan' + version, name: update, args: { version, steps } })
const draw = { kind: 'pointer_path', mode: 'drag', paths: [{ points: [[5, 8], [40, 30]] }] }
const input = (...actions: object[]) => ({ id: 'candidate', name: computer, args: { actions } })

function fixture(...responses: Responder[]) {
  const api = fakeApi(...responses)
  const actions: Action[] = []
  const task = createComputerTask('Draw one line', { planning: true })
  const request: ComputerTaskRequest = {
    sessionsDir: tempDir(), auth: { kind: 'apiKey', key: 'fake' }, fetch: api.fetch,
    checkTarget: () => true, signal: new AbortController().signal, permissions: { screenshots: true, input: true },
    open: async () => ({
      platform: 'windows', async close() {},
      async perform(action) {
        actions.push(action)
        if (action.kind === 'look_at_screen')
          return { width: 640, height: 400, mimeType: 'image/png', data: 'YQ==' }
      }
    })
  }
  return { task, request, actions, requests: api.requests }
}

async function run(...responses: Responder[]) {
  const { task, request, actions, requests } = fixture(...responses)
  const snapshot = await task.start(request)
  return { snapshot, actions: actions.map(a => a.kind), requests }
}

async function runLogged(f: ReturnType<typeof fixture>) {
  const log = await createDiagnostics('fixture', tempDir())
  f.request.diagnostics = log
  const snapshot = await f.task.start(f.request)
  const path = log.directory + '/events.jsonl'
  const contents = await Bun.file(path).text()
  const rows = contents.trim().split('\n').map(line => JSON.parse(line))
  return { snapshot, rows, validation: rows.filter(row => row.event === 'computer.validation'), score: await scoreValidation(path) }
}

test('the worked example uses the actual tools, updates a prior plan and delivers only its first step', async () => {
  const box = { id: 'box', goal: 'Draw rectangle', status: 'pending' }
  const result = await run(call(update, { version: 0, steps: [box] }), ({ body }) => {
    const example = [...body.instructions.matchAll(/^(mcp__\w+) (\{.*\})$/gm)]
    return calls(example.map(([, name, args], i) => ({ id: 'example' + i, name: name!, args: JSON.parse(args!) })))
  }, text('Checking'))
  expect(result.actions).toEqual(['look_at_screen', 'drag', 'look_at_screen'])
  expect(result.snapshot).toMatchObject({ plan: { version: 2, steps: [box, { id: 'circle', dependsOn: ['box'] }] },
    progress: [{ stepId: 'box', planVersion: 2, outcome: 'sent' }] })
  const prompt = result.requests[0]!.body.instructions
  expect(prompt).toContain('Draw one stroke per decision')
  expect(prompt).not.toContain('Prefer one pointer_path with several paths')
})

test('the drawing example dispatches a full stroke and planned history retains only kind and validated mode', async () => {
  const f = fixture(calls([plan()]), ({ body }) => {
    const example = body.instructions.match(/^\{.*"pointer_path".*\}$/m)?.[0]
    return call(computer, JSON.parse(example ?? '{}'), 'stroke')
  }, call(computer, { actions: [{ ...draw, mode: 'move', expect: { mode: 'observe' } }] }, 'hover'), text('Checking'))
  const { rows } = await runLogged(f)
  expect(f.actions.filter(a => a.kind === 'pointer_path').map(a => a.mode)).toEqual(['drag', 'move'])
  for (const [index, [id, mode]] of [['stroke', 'drag'], ['hover', 'move']].entries()) {
    const history = f.requests[index + 2]!.body.input.find((item: { call_id?: string }) => item.call_id === id)
    const logged = rows.find(row => row.event === 'model.response' && row.calls[0]?.id === id)
    const masked = { actions: [{ kind: 'pointer_path', mode }] }
    expect(JSON.parse(history.arguments)).toEqual(masked)
    expect(logged.calls[0].input).toEqual(masked)
  }
})

test('transport measurements stay local and opting into reconnect never enables diagnostics', async () => {
  const state = process.env.XDG_STATE_HOME
  const reconnect = process.env.TOMO_WS_RECONNECT_IDLE
  const root = tempDir()
  try {
    process.env.XDG_STATE_HOME = root
    process.env.TOMO_WS_RECONNECT_IDLE = '1'
    const silent = fixture(call(look, {}), text('Finished'))
    await silent.task.start(silent.request)
    expect(readdirSync(root)).toEqual([])
    expect(readdirSync(silent.request.sessionsDir)).toEqual([])

    const logged = fixture(call(look, {}, 'private-call-id'), text('Finished'))
    const { rows } = await runLogged(logged)
    expect(rows.find(r => r.event === 'run.start').reconnectIdle).toBe(true)
    const report = await scoreTransport(logged.request.diagnostics!.directory + '/events.jsonl')
    expect(report).toMatchObject({ requests: 2, incremental: 0, inputTokens: 2000, cachedTokens: 400 })
    expect(report.details.map(r => r.payloadBytes)).toEqual(logged.requests.map(r => Buffer.byteLength(JSON.stringify(r.body))))
    expect(JSON.stringify(report)).not.toMatch(/private-call-id|Draw one line|Finished/)
  } finally {
    if (state === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = state
    if (reconnect === undefined) delete process.env.TOMO_WS_RECONNECT_IDLE
    else process.env.TOMO_WS_RECONNECT_IDLE = reconnect
  }
})

test('planning, a fresh observation and clarification can each stand alone', async () => {
  const result = await run(calls([plan()]), call(look, {}), call(ask, { question: 'Which line?' }))
  expect(result.actions).toEqual(['look_at_screen', 'look_at_screen'])
  expect(result.snapshot).toMatchObject({ status: 'waiting', question: { question: 'Which line?' }, plan: { version: 1 }, progress: [] })
})

test('a malformed revision cannot authorize a paired action and can be corrected at the same version', async () => {
  const result = await run(calls([{ ...plan(), id: 'bad', args: { ...plan().args, privateKey: 'privateValue' } }, input(draw)]),
    calls([plan(), { ...input(draw), id: 'corrected' }]), text('Checking'))
  expect(result.requests[1]!.body.input.at(-1).output).toContain('Skipped')
  expect(JSON.stringify(result.requests[1]!.body.input)).not.toContain('private')
  expect(result.actions).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
  expect(result.snapshot).toMatchObject({ plan: { version: 1, steps }, progress: [{ stepId: 'line', outcome: 'sent' }] })
})

test('a current earlier plan cannot authorize input before a revision, clarification or additional call', async () => {
  const result = await run(calls([plan()]),
    calls([input(draw), plan(1)]),
    calls([{ ...input(draw), id: 'first' }, { name: ask, id: 'question', args: { question: 'Which line?' } }]),
    calls([{ ...input(draw), id: 'second' }, { ...input(draw), id: 'third' }]),
    calls([{ ...plan(), id: 'stale' }, { ...input(draw), id: 'fourth' }]), text('Stopped'))
  expect(result.actions).toEqual(['look_at_screen'])
  expect(result.snapshot).toMatchObject({ status: 'returned', progress: [], plan: { version: 1 } })
  expect(result.requests).toHaveLength(6)
})

const tab = { kind: 'press_keys', combo: 'Tab', expect: { focused: true } }
for (const [error, candidate, feedback] of [
  ['omitted path mode', input({ kind: draw.kind, paths: draw.paths, expect: { mode: 'observe' } }),
    /Input 1 \(pointer_path\).*Missing actions\[0\]\.mode.*move or drag/i],
  ['unknown path mode', input({ ...draw, mode: 'privateMode' }),
    /Input 1 \(pointer_path\).*actions\[0\]\.mode.*move or drag/i],
  ['unknown batch constraint', { ...input(draw), args: { actions: [draw], privateConstraint: 'private' } }, /actions/],
  ['malformed nested argument', input({ ...draw, paths: [{ points: [['private', 8], [40, 30]] }] }),
    /Input 1 \(pointer_path\).*paths\[0\]\.points\[0\].*\[x,\s*y\]/i],
  ['out-of-bounds waypoint', input({ ...draw, paths: [{ points: [[5, 8], { x: 40, y: 400 }] }] }),
    /Input 1 \(pointer_path\).*paths\[0\]\.points\[1\]\.y.*outside/i],
  ['degenerate path', input({ ...draw, paths: [{ points: [[5, 8], [5, 8]] }] }),
    /Input 1 \(pointer_path\).*paths\[0\]\.points.*distinct points/i],
  ['missing intermediate check', input({ kind: 'press_keys', combo: 'Tab' }, { kind: 'press_keys', combo: 'Enter' }),
    /Input 1 \(press_keys\).*expect.*intermediate/i],
  ['invalid shortcut', input(tab, { kind: 'press_keys', combo: 'Ctrl+private' }), /Input 2 \(press_keys\).*combo/i],
  ['late pixel target', input(tab, draw), /Input 2 \(pointer_path\).*first.*fresh/i],
  ['multiple uninterruptible strokes', input({ ...draw, paths: [...draw.paths, ...draw.paths] }),
    /Input 1 \(pointer_path\).*one path.*stroke/i]
] as const) {
  test(error + ' preserves the plan and rejects the entire input before a fresh decision', async () => {
    const result = await run(calls([plan(), candidate]), call(computer, { actions: [draw] }), text('Finished'))
    expect(result.actions).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
    expect(result.snapshot).toMatchObject({ plan: { version: 1, steps }, progress: [
      { stepId: 'line', kind: 'pointer_path', outcome: 'sent', planVersion: 1 }
    ] })
    const history = result.requests[1]!.body.input
    expect(history.at(-1).output).toMatch(feedback)
    expect(history.at(-1).output).toContain('No inputs sent')
    expect(JSON.stringify(history)).not.toContain('private')
  })
}

test('malformed JSON in a paired action keeps a valid plan and supplies a skipped receipt for recovery', async () => {
  const output = [plan(), input(draw)].map(({ id, name, args }) => ({
    type: 'function_call', call_id: id, name, arguments: name === computer ? '{"actions":["private' : JSON.stringify(args)
  }))
  const f = fixture(sse([{ type: 'response.completed', response: { id: 'bad', status: 'completed', output } }]),
    call(computer, { actions: [draw] }, 'corrected'), text('Finished'))
  const { snapshot, validation, rows, score } = await runLogged(f)
  expect(snapshot).toMatchObject({ plan: { version: 1, steps }, progress: [{ stepId: 'line', outcome: 'sent' }] })
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
  const history = f.requests[1]!.body.input
  expect(history.at(-1).output).toMatch(/Skipped.*JSON object.*actions/i)
  expect(validation).toMatchObject([
    { callId: 'candidate', status: 'rejected', category: expect.stringMatching(/json/i) },
    { callId: 'corrected', status: 'accepted' }
  ])
  expect(score).toMatchObject({ evaluated: 2, rejected: 1, acceptedNextDecision: 1, recovered: 1 })
  expect(JSON.stringify([history, rows])).not.toContain('private')
})

test('malformed plan JSON blocks paired dispatch under a prior plan and allows later recovery', async () => {
  const output = [plan(1), input(draw)].map(({ id, name, args }) => ({
    type: 'function_call', call_id: id, name, arguments: name === update ? '{"steps":["private' : JSON.stringify(args)
  }))
  const result = await run(calls([plan()]),
    sse([{ type: 'response.completed', response: { id: 'bad', status: 'completed', output } }]),
    call(computer, { actions: [draw] }), text('Finished'))
  expect(result.actions).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
  expect(result.snapshot.plan?.version).toBe(1)
  expect(JSON.stringify(result.requests[2]!.body.input)).not.toContain('private')
})

const partialDrag = { kind: 'drag', from_x: 5, x: 40, y: 30 } as const
const missingStart = input(partialDrag)
const drag = { ...partialDrag, from_y: 8 }

test('successive validation failures give local feedback and only the corrected action runs under the original plan', async () => {
  const f = fixture(calls([plan(), missingStart]),
    call(computer, { actions: [tab, { kind: 'click', x: 3, y: 2, button: 'privateButton' }] }, 'again'),
    call(computer, { actions: [drag] }, 'corrected'), text('Checking'))
  const { snapshot, validation, rows, score } = await runLogged(f)
  expect(f.requests).toHaveLength(4)
  const first = f.requests[1]!.body.input.at(-1).output
  expect(first).toMatch(/Input 1 \(drag\).*from_y.*start.*end/i)
  expect(first).toMatch(/No inputs sent.*plan.*corrected computer/i)
  const second = f.requests[2]!.body.input.at(-1).output
  expect(second).toMatch(/Input 2 \(click\).*button.*left.*right.*middle/i)
  expect(second).toContain('No inputs sent')
  expect(JSON.stringify([f.requests[2]!.body.input, rows])).not.toContain('privateButton')
  expect(f.actions).toEqual([{ kind: 'look_at_screen' }, drag, { kind: 'look_at_screen' }])
  expect(snapshot).toMatchObject({ plan: { version: 1, steps }, progress: [
    { kind: 'drag', stepId: 'line', outcome: 'sent', planVersion: 1 }
  ] })
  expect(validation).toMatchObject([
    { run: 1, turn: 1, request: 1, version: 1, attempt: 1, callId: 'candidate', status: 'rejected', category: expect.any(String),
      actionIndex: 1, kind: 'drag', path: 'actions[0].from_y' },
    { run: 1, turn: 2, request: 2, callId: 'again', status: 'rejected', category: expect.any(String),
      actionIndex: 2, kind: 'click', path: 'actions[1].button' },
    { run: 1, turn: 3, request: 3, callId: 'corrected', status: 'accepted' }
  ])
  expect(score).toMatchObject({
    evaluated: 3, rejected: 2, acceptedNextDecision: 1, repeated: 1, bursts: 1, recovered: 1,
    knownRecoveryMs: validation[2].elapsedMs - validation[0].elapsedMs,
    knownGenerationMs: rows.filter(r => r.event === 'model.end' && r.turn <= 2).reduce((ms, r) => ms + r.durationMs, 0)
  })
})

test('untrusted kinds, keys, tokens, plan goals and valid prefixes stay out of feedback, history and diagnostics', async () => {
  const prefix = { kind: 'type_text', text: 'privateText', expect: { focus: 'privateName', value: 'privateValue' } }
  const f = fixture(calls([
    { ...plan(), args: { version: 0, steps: [{ ...steps[0], goal: 'privateGoal' }] } },
    input(prefix, { kind: 'privateKind', token: 'privateToken' })
  ]), call(computer, { actions: [{ kind: 'press_keys', combo: 'Enter', expect: { privateKey: 'privateValue' } }] }),
    call(computer, { actions: [{ ...drag, from_x: 1234567 }] }), text('Stopped'))
  const { snapshot, rows, validation } = await runLogged(f)
  expect(f.actions).toEqual([{ kind: 'look_at_screen' }])
  expect(snapshot.plan?.steps[0]?.goal).toBe('privateGoal')
  expect(snapshot.progress).toEqual([])
  expect(validation).toHaveLength(3)
  expect(validation[0]).toMatchObject({ status: 'rejected', actionIndex: 2, path: 'actions[1].kind' })
  expect(validation[0]).not.toHaveProperty('kind')
  expect(validation[1]).toMatchObject({ status: 'rejected', kind: 'press_keys', path: 'actions[0].expect' })
  expect(validation[2]).toMatchObject({ status: 'rejected', kind: 'drag' })
  const tools = f.requests.flatMap(r => r.body.input.filter((item: { type: string }) => item.type !== 'message'))
  expect(JSON.stringify([tools, rows])).not.toMatch(/private|1234567|ZodError/)
})

test('guidance during correction discards the obsolete fix and requires a new observation and current plan', async () => {
  const f = fixture(calls([plan(), missingStart]), () => {
    f.task.enqueue('Draw vertically instead')
    return call(computer, { actions: [drag] }, 'obsolete')
  }, call(computer, { actions: [drag] }, 'oldPlan'),
    calls([plan(1), { ...input({ ...drag, x: 5 }), id: 'revised' }]), text('Checking'))
  const { snapshot, rows, validation, score } = await runLogged(f)
  expect(f.requests).toHaveLength(5)
  expect(f.requests[1]!.body.input.at(-1).output).toContain('from_y')
  const refreshed = f.requests[2]!.body.input.findLast((item: { role?: string }) => item.role === 'user')
  expect(JSON.stringify(refreshed)).toContain('Draw vertically instead')
  expect(refreshed.content.at(-1).type).toBe('input_image')
  expect(f.requests[3]!.body.input.at(-1).output).toContain('update_plan')
  expect(rows.find(row => row.event === 'model.discard')).toMatchObject({ turn: 2 })
  expect(validation.map(v => v.callId)).toEqual(['candidate', 'revised'])
  expect(score).toMatchObject({ superseded: 1, recovered: 0 })
  expect(f.actions).toEqual([{ kind: 'look_at_screen' }, { kind: 'look_at_screen' }, { ...drag, x: 5 }, { kind: 'look_at_screen' }])
  expect(snapshot.progress).toMatchObject([{ kind: 'drag', outcome: 'sent', planVersion: 2, version: 2 }])
})

test('pause during recovery leaves the rejection unresolved even after a fresh attempt succeeds', async () => {
  const f = fixture(calls([plan(), missingStart]), () => {
    f.task.pause()
    return call(computer, { actions: [drag] }, 'obsolete')
  }, calls([plan(1), { ...input(drag), id: 'resumed' }]), text('Checking'))
  const { snapshot, score } = await runLogged(f)
  expect(snapshot).toMatchObject({ status: 'paused', progress: [] })
  expect(f.actions).toEqual([{ kind: 'look_at_screen' }])
  expect(score).toMatchObject({ rejected: 1, interrupted: 1, recovered: 0 })
  const resumed = await f.task.resume(f.request)
  expect(resumed.progress).toMatchObject([{ attempt: 2, kind: 'drag', outcome: 'sent', planVersion: 2 }])
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'look_at_screen', 'drag', 'look_at_screen'])
  const combined = await scoreValidation(f.request.diagnostics!.directory + '/events.jsonl')
  expect(combined).toMatchObject({ evaluated: 2, rejected: 1, interrupted: 1, recovered: 0 })
})

test('permission loss and a failed intermediate check are distinct from validation failures', async () => {
  const f = fixture(calls([plan(), missingStart]), () => {
    f.request.permissions.input = false
    return call(computer, { actions: [drag] }, 'denied')
  }, () => {
    f.request.permissions.input = true
    return call(computer, { actions: [tab, { kind: 'press_keys', combo: 'Enter' }] }, 'unverified')
  }, text('Stopped'))
  const { snapshot, rows, validation } = await runLogged(f)
  expect(validation).toMatchObject([
    { status: 'rejected', callId: 'candidate' },
    { status: 'accepted', callId: 'unverified' }
  ])
  expect(rows.filter(r => r.event === 'tool.result' && r.callId === 'denied')).toMatchObject([{ status: 'denied' }])
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'press_keys', 'look_at_screen'])
  expect(snapshot.progress).toMatchObject([{ kind: 'press_keys', outcome: 'unknown' }])
  const receipt = JSON.stringify(f.requests[3]!.body.input.at(-1).output)
  expect(receipt).toMatch(/Input sent.*unknown.*Skipped 1/)
  expect(receipt).not.toContain('No inputs sent')
})

test('invalid order rejects both computer calls once per decision and preserves a valid leading plan', async () => {
  const f = fixture(calls([plan(), input(draw), { ...input(drag), id: 'extra' }]),
    call(computer, { actions: [drag] }, 'corrected'), text('Checking'))
  const { snapshot, validation, score } = await runLogged(f)
  expect(validation).toMatchObject([
    { status: 'rejected', callId: 'candidate', category: 'tool_order' },
    { status: 'rejected', callId: 'extra', category: 'tool_order' },
    { status: 'accepted', callId: 'corrected' }
  ])
  expect(f.requests[1]!.body.input.at(-1).output).toMatch(/No inputs sent.*one computer call/)
  expect(score).toMatchObject({ rejected: 2, rejectedDecisions: 1, acceptedNextDecision: 1 })
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'drag', 'look_at_screen'])
  expect(snapshot.plan?.version).toBe(1)
})

test('a failed dispatch after correction stays uncertain and cannot expose a private adapter error', async () => {
  const f = fixture(calls([plan(), missingStart]), call(computer, { actions: [drag] }, 'corrected'), text('Checking'))
  const open = f.request.open
  f.request.open = async takeover => {
    const desktop = await open(takeover)
    const perform = desktop.perform
    desktop.perform = async (...args) => {
      const frame = await perform(...args)
      if (args[0].kind === 'drag') throw new Error('private adapter payload')
      return frame
    }
    return desktop
  }
  const { snapshot, rows, score } = await runLogged(f)
  expect(snapshot.progress).toMatchObject([{ kind: 'drag', outcome: 'dispatched' }])
  expect(score).toMatchObject({ evaluated: 2, rejected: 1, acceptedNextDecision: 1 })
  const receipt = JSON.stringify(f.requests[2]!.body.input.at(-1).output)
  expect(receipt).toContain('partial')
  expect(receipt).not.toContain('No inputs sent')
  expect(JSON.stringify([f.requests, rows])).not.toContain('private adapter payload')
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'drag', 'look_at_screen'])
})
