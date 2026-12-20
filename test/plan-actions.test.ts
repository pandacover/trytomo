import { expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'
import { scoreTransport, scoreValidation } from '../scripts/desktop-bench/hands-free/pilot'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask, type ComputerTaskRequest } from '../src/main/computer/run'
import type { Action } from '../src/main/computer/desktop'
import { call, calls, fakeApi, sse, text, type Responder } from './fakeResponses'
import { useTempDirs, wireParameters } from './kit'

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

test('planned task options override launch flags across attempts and leave ordinary tasks unchanged', async () => {
  const previous = process.env.TOMO_PLAN_ACTION
  try {
    process.env.TOMO_PLAN_ACTION = '1'
    const f = fixture(text('Checking'), text('Checking again'), text('Ordinary'))
    f.task = createComputerTask('Draw one line', { planning: true, planAction: false, planReply: true })
    const { rows } = await runLogged(f)
    expect(rows.find(r => r.event === 'run.start')).toMatchObject({ planAction: false, planReply: true })
    await f.task.resume(f.request)
    const ordinary = createComputerTask('Just look', { planAction: true, planReply: true })
    await ordinary.start(f.request)
    const plans = f.requests.map(({ body }) => body.tools.find((t: { name: string }) => t.name === update))
    for (const plan of plans.slice(0, 2)) {
      expect(plan.parameters.properties).toHaveProperty('reply')
      expect(plan.parameters.properties).not.toHaveProperty('computer')
    }
    expect(plans[2]).toBeUndefined()
  } finally {
    if (previous === undefined) delete process.env.TOMO_PLAN_ACTION
    else process.env.TOMO_PLAN_ACTION = previous
  }
})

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

for (const planAction of [false, true]) {
  test(`planned wire schema, stroke example and masked paths recovery (planAction=${planAction})`, async () => {
    const stroke = { kind: 'pointer_path', mode: 'drag' }
    const missing = input(stroke)
    const first = planAction
      ? call(update, { ...plan().args, computer: missing.args })
      : calls([plan(), missing])
    const f = fixture(first,
      call(computer, { actions: [{ ...stroke, paths: { points: 'privatePaths' } }] }),
      ({ body }) => call(computer, JSON.parse(body.instructions.match(/^\{.*"pointer_path".*\}$/m)?.[0] ?? '{}')),
      text('Checking'))
    f.task = createComputerTask('Draw one line', { planning: true, planAction })
    const { snapshot, rows, validation } = await runLogged(f)
    expect(snapshot.plan?.version).toBe(1)
    expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
    const { body } = f.requests[0]!
    const schema = (name: string) => wireParameters(body, name)
    const ordinary = schema(computer)
    const nested = schema(update).properties.computer
    if (planAction) {
      expect(schema(update).required).toContain('computer')
      expect(nested.anyOf[1]).toEqual({ type: 'null' })
      expect(nested.anyOf[0].required).toContain('actions')
      expect(nested.anyOf[0].properties.actions).toEqual(ordinary.properties.actions)
    } else expect(nested).toBeUndefined()
    const path = ordinary.properties.actions.items.anyOf.find(
      (v: { properties: { kind: { enum: string[] } } }) => v.properties.kind.enum[0] === 'pointer_path')
    expect(path.required).toEqual(['kind', 'mode', 'paths', 'expect'])
    expect(path.properties.paths).toMatchObject({ type: 'array', minItems: 1, items: {
      required: ['points', 'duration_ms'], properties: { points: { type: 'array', minItems: 2 } }
    } })
    const problem = { category: 'invalid_type', kind: 'pointer_path', path: 'actions[0].paths' }
    expect(validation).toMatchObject([
      { ...problem, reason: 'missing' }, { ...problem, reason: 'wrong_type' }, { status: 'accepted' }
    ])
    for (const [index, reason] of ['Missing', 'Wrong type for'].entries()) {
      const receipt = JSON.stringify(f.requests[index + 1]!.body.input.at(-1).output)
      expect(receipt).toContain(reason + ' actions[0].paths')
      expect(receipt).toContain('Past pointer_path calls can hide paths')
      expect(receipt).toContain('points')
    }
    expect(JSON.stringify([rows, f.requests.map(r => r.body.input)])).not.toContain('privatePaths')
  })
}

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

const batch = { actions: [draw] }
const nested = { ...plan().args, computer: batch }
const done = { version: 1, steps: steps.map(step => ({ ...step, status: 'done' })) }
const final = { ...done, reply: 'privateReply' }

function experimental(...responses: Responder[]) {
  const f = fixture(...responses)
  f.task = createComputerTask('Draw one line', { planning: true, planAction: true, planReply: true })
  const answers: string[] = []
  f.request.onText = answer => answers.push(answer)
  return { ...f, answers }
}

test('the combined example is one call with one output and the next decision can observe and ask', async () => {
  const f = experimental(call(update, { version: 0, steps: [{ id: 'box', goal: 'Draw rectangle', status: 'pending' }] }),
    ({ body }) => {
      const example = [...body.instructions.matchAll(/^(mcp__\w+) (\{.*\})$/gm)]
      expect(example).toHaveLength(1)
      return call(example[0]![1]!, JSON.parse(example[0]![2]!), 'example')
    }, call(look, {}), call(ask, { question: 'Where should the circle go?' }))
  const snapshot = await f.task.start(f.request)
  expect(snapshot).toMatchObject({ status: 'waiting', plan: { version: 2 }, progress: [{ stepId: 'box', outcome: 'sent' }] })
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'drag', 'look_at_screen', 'look_at_screen'])
  const items = f.requests[2]!.body.input.filter((i: { call_id: string }) => i.call_id === 'example')
  expect(items.map((i: { type: string }) => i.type)).toEqual(['function_call', 'function_call_output'])
  expect(JSON.parse(items[0].arguments)).toEqual({ steps: '[hidden]', computer: { actions: [{ kind: 'drag' }] } })
  expect(items[1].output.at(-1).type).toBe('input_image')
})

test('malformed computer envelopes keep only the valid plan, mask nested values and recover with an ordinary call', async () => {
  const f = experimental(...[false, 'privateString', [draw], { actions: [draw], privateKey: 1 },
    { actions: [{ kind: 'type_text', text: 'privateText', expect: { focused: true } }, { ...draw, mode: 'privateMode' }] }
  ].map((computer, version) => call(update, { ...plan(version).args, computer })),
  call(computer, batch), text('Checking'))
  const { snapshot, rows, score } = await runLogged(f)
  expect(snapshot).toMatchObject({ plan: { version: 5 }, progress: [{ planVersion: 5, stepId: 'line' }] })
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
  expect(score).toMatchObject({ evaluated: 6, rejected: 5, recovered: 1 })
  expect(JSON.stringify([rows, f.requests])).not.toMatch(/private(String|Key|Text|Mode)/)
  for (const { body } of f.requests.slice(1, 6)) expect(body.input.at(-1).output).toContain('No inputs sent')
})

test('stale, malformed, mixed and misordered combined calls cannot borrow authority from a current plan', async () => {
  const proposal = (id: string) => ({ id, name: update, args: { ...nested, version: 1 } })
  const f = experimental(call(update, plan().args), call(update, nested),
    call('mcp__plan__update_plans', { ...nested, reply: final.reply }),
    call(update, { ...nested, version: 1, steps: [...steps, ...steps] }),
    call(update, { ...nested, version: 1, reply: final.reply }),
    calls([proposal('a'), input(draw)]), calls([{ ...input(draw), id: 'b' }, proposal('c')]),
    calls([proposal('d'), { id: 'e', name: ask, args: { question: 'privateQuestion' } }]),
    calls([{ id: 'f', name: update, args: final }, { ...input(draw), id: 'g' }]), text('Checking'))
  const { snapshot, rows } = await runLogged(f)
  expect(snapshot).toMatchObject({ status: 'returned', plan: { version: 1 }, progress: [] })
  expect(f.actions).toEqual([{ kind: 'look_at_screen' }])
  expect(f.answers).toEqual(['Checking'])
  expect(JSON.stringify([rows, f.requests])).not.toMatch(/privateReply|privateQuestion/)
})

test('the default path rejects unadvertised extensions even if a model guesses them', async () => {
  const f = experimental(call(update, nested), call(update, { ...final, version: 0 }), text('Checking'))
  f.task = createComputerTask('Draw one line', { planning: true, planAction: false, planReply: false })
  const snapshot = await f.task.start(f.request)
  expect(snapshot).toMatchObject({ plan: { version: 0 }, progress: [] })
  expect(f.answers).toEqual(['Checking'])
})

for (const interruption of ['guidance', 'pause', 'takeover', 'permission', 'scope', 'stop'] as const) {
  test('combined dispatch rechecks ' + interruption + ' after accepting the plan', async () => {
    const f = experimental(call(update, nested), text('Checking'))
    const open = f.request.open
    let takeover: () => void
    f.request.open = async callback => {
      takeover = callback
      return open(callback)
    }
    f.request.onAction = kind => {
      if (kind !== 'pointer_path') return
      expect(f.task.snapshot.plan?.version).toBe(1)
      switch (interruption) {
        case 'guidance': f.task.enqueue('Wait for the new target'); break
        case 'pause': f.task.pause(); break
        case 'takeover': takeover(); break
        case 'permission': f.request.permissions.input = false; break
        case 'scope': f.request.permissions.screenshots = false; break
        case 'stop': f.task.stop(); break
      }
    }
    const snapshot = await f.task.start(f.request)
    expect(snapshot.progress).toEqual([])
    expect(f.actions.every(a => a.kind === 'look_at_screen')).toBe(true)
    expect(snapshot.status).toBe(({ guidance: 'returned', permission: 'returned', pause: 'paused',
      takeover: 'takeover', scope: 'paused', stop: 'stopped' } as const)[interruption])
  })
}

test('a combined action stops at unknown verification and a screenshot alone cannot override it', async () => {
  const f = experimental(call(update, { ...nested, computer: input(tab, { kind: 'type_text', text: 'privateText' }).args }),
    call(update, final), text('Checking'))
  const { snapshot, rows } = await runLogged(f)
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'press_keys', 'look_at_screen'])
  expect(snapshot).toMatchObject({ plan: { version: 1 }, progress: [{ outcome: 'unknown' }] })
  expect(f.answers).toEqual(['Checking'])
  expect(JSON.stringify([rows, f.requests])).not.toMatch(/privateReply|privateText/)
})

for (const [label, proposal] of [
  ['wrong version', { ...final, version: 0 }],
  ['pending work', { ...final, steps }],
  ['revised goal', { ...final, steps: [{ ...done.steps[0], goal: 'privateGoal' }] }],
  ['added step', { ...final, steps: [...done.steps, { ...done.steps[0], id: 'other' }] }],
  ['malformed reply', { ...final, reply: { value: 'privateReply' } }],
  ['blank reply', { ...final, reply: '   ' }]
] as const) {
  test('combined reply withheld with ' + label + ' even after a fresh successful result', async () => {
    const f = experimental(call(update, nested), call(update, proposal), text('Checking'))
    const { snapshot, rows } = await runLogged(f)
    expect(snapshot.plan?.version).toBe(1)
    expect(f.answers).toEqual(['Checking'])
    expect(rows.filter(r => r.event === 'plan.reply')).toMatchObject([{ status: 'rejected' }])
    expect(JSON.stringify([rows, f.requests])).not.toMatch(/privateReply|privateGoal/)
  })
}

test('plan status never supplies evidence or triggers a reply, even after a look', async () => {
  const f = experimental(call(update, plan().args), call(look, {}), call(update, final), call(update, done), text('Checking'))
  const snapshot = await f.task.start(f.request)
  expect(snapshot).toMatchObject({ plan: { version: 2, steps: done.steps }, progress: [] })
  expect(f.answers).toEqual(['Checking'])
  expect(f.requests).toHaveLength(5)
})

test('a sent receipt without a result image cannot support a combined reply', async () => {
  const f = experimental(call(update, nested), call(update, final), text('Checking'))
  const open = f.request.open
  f.request.open = async takeover => {
    const desktop = await open(takeover)
    const perform = desktop.perform
    desktop.perform = async (...args) => {
      if (args[0].kind === 'look_at_screen' && f.actions.length) throw new Error('privateFailure')
      return perform(...args)
    }
    return desktop
  }
  const { snapshot, rows } = await runLogged(f)
  expect(snapshot).toMatchObject({ plan: { version: 1 }, progress: [{ outcome: 'sent' }] })
  expect(f.answers).toEqual(['Checking'])
  expect(JSON.stringify([rows, f.requests])).not.toMatch(/privateReply|privateFailure/)
})

test('a fresh combined reply is masked and held until desktop close, where new guidance can still supersede it', async () => {
  const f = experimental(call(update, nested), call(update, final), text('New answer'))
  const open = f.request.open
  f.request.open = async takeover => {
    const desktop = await open(takeover)
    desktop.close = async () => {
      if (f.requests.length === 2) f.task.enqueue('Another line')
    }
    return desktop
  }
  const { snapshot, rows } = await runLogged(f)
  expect(snapshot.plan?.version).toBe(2)
  expect(f.answers).toEqual(['New answer'])
  expect(JSON.stringify([rows, f.requests])).not.toContain('privateReply')
})

test('an explicit observe that skipped queued input requires another decision before a combined reply', async () => {
  const actions = [{ ...tab, expect: { mode: 'observe' } }, { kind: 'press_keys', combo: 'Enter' }]
  const f = experimental(call(update, { ...nested, computer: { actions } }), call(update, final), text('Checking'))
  const snapshot = await f.task.start(f.request)
  expect(snapshot.progress).toMatchObject([{ kind: 'press_keys', outcome: 'sent' }])
  expect(f.answers).toEqual(['Checking'])
})

test('an obsolete final revision cannot supply a reply or mark work done for the new instruction', async () => {
  const f = experimental(call(update, nested), () => {
    f.task.enqueue('Draw a second line')
    return call(update, final)
  }, call(update, final), text('Checking'))
  const { snapshot, rows } = await runLogged(f)
  expect(snapshot.plan).toMatchObject({ version: 1, steps })
  expect(f.answers).toEqual(['Checking'])
  expect(rows.filter(row => row.event === 'model.discard')).toHaveLength(1)
  expect(JSON.stringify([rows, f.requests])).not.toContain('privateReply')
})

test('nested preflight rejects grouped strokes and late pixel targets without sending a valid prefix', async () => {
  const f = experimental(call(update, { ...nested, computer: input({ ...draw, paths: [...draw.paths, ...draw.paths] }).args }),
    call(update, { ...nested, version: 1, computer: input(tab, draw).args }), text('Checking'))
  const { snapshot, validation } = await runLogged(f)
  expect(snapshot).toMatchObject({ plan: { version: 2 }, progress: [] })
  expect(f.actions).toEqual([{ kind: 'look_at_screen' }])
  expect(validation).toMatchObject([{ category: 'grouped_strokes' }, { category: 'pixel_order' }])
})

test('an authentication failure after a combined action cannot finish from its receipt or retry the input', async () => {
  const f = experimental(call(update, nested), new Response(null, { status: 401 }), call(update, final))
  await expect(f.task.start(f.request)).rejects.toThrow()
  expect(f.task.snapshot).toMatchObject({ status: 'failed', plan: { version: 1 }, progress: [{ outcome: 'sent' }] })
  expect(f.requests).toHaveLength(2)
  expect(f.answers).toEqual([])
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
})
