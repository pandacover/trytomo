import { expect, test } from 'bun:test'
import { createComputerTask } from '../src/main/computer/run'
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

async function run(...responses: Responder[]) {
  const api = fakeApi(...responses)
  const actions: Action[] = []
  const task = createComputerTask('Draw one line', { planning: true })
  const snapshot = await task.start({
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
  })
  return { snapshot, actions: actions.map(a => a.kind), requests: api.requests }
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

test('planning, a fresh observation and clarification can each stand alone', async () => {
  const result = await run(calls([plan()]), call(look, {}), call(ask, { question: 'Which line?' }))
  expect(result.actions).toEqual(['look_at_screen', 'look_at_screen'])
  expect(result.snapshot).toMatchObject({ status: 'waiting', question: { question: 'Which line?' }, plan: { version: 1 }, progress: [] })
})

test('a malformed revision cannot authorize a paired action and can be corrected at the same version', async () => {
  const result = await run(calls([{ ...plan(), id: 'bad', args: { ...plan().args, invalid: true } }, input(draw)]),
    calls([plan(), { ...input(draw), id: 'corrected' }]), text('Checking'))
  expect(result.requests[1]!.body.input.at(-1).output).toContain('Skipped')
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

for (const [error, candidate] of Object.entries({
  'unknown batch constraint': { ...input(draw), args: { actions: [draw], requireTarget: 'unknown' } },
  'malformed nested argument': input({ ...draw, paths: [{ points: [['private', 8], [40, 30]] }] }),
  'missing intermediate check': input({ kind: 'press_keys', combo: 'Tab' }, { kind: 'press_keys', combo: 'Enter' }),
  'invalid shortcut': input({ kind: 'press_keys', combo: 'Tab', expect: { focused: true } }, { kind: 'press_keys', combo: 'Ctrl+' }),
  'late pixel target': input({ kind: 'press_keys', combo: 'Tab', expect: { focused: true } }, draw),
  'multiple uninterruptible strokes': input({ ...draw, paths: [...draw.paths, ...draw.paths] })
})) {
  test(error + ' preserves the plan and rejects the entire input before a fresh decision', async () => {
    const result = await run(calls([plan(), candidate]), call(computer, { actions: [draw] }), text('Finished'))
    expect(result.actions).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
    expect(result.snapshot).toMatchObject({ plan: { version: 1, steps }, progress: [
      { stepId: 'line', kind: 'pointer_path', outcome: 'sent', planVersion: 1 }
    ] })
    expect(JSON.stringify(result.requests[1]!.body.input)).not.toContain('private')
  })
}

test('malformed JSON in a paired action keeps a valid plan and supplies a skipped receipt for recovery', async () => {
  const output = [plan(), input(draw)].map(({ id, name, args }) => ({
    type: 'function_call', call_id: id, name, arguments: name === computer ? '{"actions":["private' : JSON.stringify(args)
  }))
  const result = await run(sse([{ type: 'response.completed', response: { id: 'bad', status: 'completed', output } }]),
    call(computer, { actions: [draw] }), text('Finished'))
  expect(result.snapshot).toMatchObject({ plan: { version: 1, steps }, progress: [{ stepId: 'line', outcome: 'sent' }] })
  const history = result.requests[1]!.body.input
  expect(history.at(-1).output).toContain('Skipped')
  expect(JSON.stringify(history)).not.toContain('private')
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
