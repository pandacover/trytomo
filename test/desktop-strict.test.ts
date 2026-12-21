import { expect, test } from 'bun:test'
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { Action, Expectation } from '../src/main/computer/desktop'
import type { FieldRequest } from '../src/main/computer/fields'
import { createComputerTask, runComputer, type ComputerTaskRequest } from '../src/main/computer/run'
import { call, calls, fakeApi, httpError, text, type Responder } from './fakeResponses'

const computer = 'mcp__computer__computer'
const look = 'mcp__computer__look_at_screen'
const inspect = 'mcp__computer__inspect_field'
const inspectAt = 'mcp__computer__inspect_field_at'
const write = 'mcp__computer__write_field'
const ask = 'mcp__task__ask_user'
const update = 'mcp__plan__update_plan'
const desktopTools = [computer, look, inspect, inspectAt, write]

function fixture(...responses: Responder[]) {
  const api = fakeApi(...responses, text('Finished'))
  const actions: Action[] = []
  const fields: FieldRequest[] = []
  const checks: Expectation[] = []
  const request: ComputerTaskRequest = {
    auth: { kind: 'apiKey', key: 'fake' }, sessionsDir: '', fetch: api.fetch,
    permissions: { screenshots: true, input: true }, checkTarget: () => true, signal: AbortSignal.timeout(3000),
    open: async () => ({
      platform: 'windows', async close() {},
      async perform(action) {
        actions.push(action)
        if (action.kind === 'look_at_screen') return { width: 100, height: 100, mimeType: 'image/png', data: 'YQ==' }
      },
      async verify(check) {
        checks.push(check)
        return { verified: true, outcome: 'confirmed', reason: 'matched', sameWindow: true,
          hasKeyboardFocus: true, enabled: true, password: false, selected: false }
      },
      async field(request) {
        fields.push(request)
        return { status: request.kind === 'write_field' ? 'written' : 'ready' }
      }
    })
  }
  return { request, actions, fields, checks, requests: api.requests }
}

// Check what actually reached fetch after MCP discovery and serialization.
// Ajv evaluates the wire schemas independently of local Zod validation.
function strictObjectTree(schema: JsonSchemaType | boolean) {
  if (typeof schema === 'boolean') throw new Error('Unexpected boolean schema')
  const unsupported = ['oneOf', 'allOf', 'not', 'if', 'then', 'else', 'default'].find(key => key in schema)
  if (unsupported) throw new Error('Unsupported keyword ' + unsupported)
  if (schema.type === 'object' || schema.properties) {
    expect(schema.additionalProperties).toBe(false)
    expect(schema.required?.toSorted()).toEqual(Object.keys(schema.properties!).sort())
  }
  for (const nested of [...Object.values(schema.properties ?? {}), ...Object.values(schema.$defs ?? {}), ...(schema.anyOf ?? [])])
    strictObjectTree(nested)
  if (schema.items !== undefined) strictObjectTree(schema.items)
}

function schemas(f: ReturnType<typeof fixture>, ...additional: string[]) {
  const tools: { name: string, parameters: JsonSchemaType }[] = f.requests[0]!.body.tools
  expect(tools.map(t => t.name).sort()).toEqual([...desktopTools, ...additional].sort())
  for (const tool of tools) {
    expect(tool).toMatchObject({ type: 'function', strict: true, parameters: { type: 'object' } })
    expect(tool.parameters).not.toHaveProperty('anyOf')
    strictObjectTree(tool.parameters)
  }
  const ajv = new AjvJsonSchemaValidator()
  function checkArgs(name: string, valid: unknown[], invalid: unknown[]) {
    const validate = ajv.getValidator(tools.find(t => t.name === name)!.parameters)
    for (const args of valid) expect(validate(args).valid, JSON.stringify(args)).toBe(true)
    for (const args of invalid) expect(validate(args).valid, JSON.stringify(args)).toBe(false)
  }
  // Standalone JSON examples in the desktop instructions describe a
  // computer batch unless the line explicitly names another tool.
  const instructions: string = f.requests[0]!.body.instructions
  for (const [, name, json] of instructions.matchAll(/^(?:(mcp__\w+) )?(\{.*\})$/gm))
    checkArgs(name ?? computer, [JSON.parse(json!)], [])
  return checkArgs
}

const click = { kind: 'click', x: 0, y: 5, button: null, count: null, expect: null }
const type = { kind: 'type_text', text: 'sample', expect: null }
const points = [[1, 2], [3, 4]]
const draw = { kind: 'pointer_path', mode: 'drag', paths: [{ points, duration_ms: null }], expect: null }
const check = { mode: 'same', application: null, window: null, focus: null, value: null,
  role: null, editable: null, focused: true, selected: false, enabled: null }

test('a provider schema rejection fails the attempt without retrying in non-strict mode', async () => {
  const f = fixture(httpError(400, {
    code: 'invalid_function_parameters', type: 'invalid_request_error', param: 'tools[0].parameters', message: 'Invalid schema'
  }))
  const task = createComputerTask('Edit', { desktopMode: 'minimal' })
  await expect(task.start(f.request)).rejects.toThrow()
  expect(task.snapshot.status).toBe('failed')
  expect(f.requests).toHaveLength(1)
  expect(f.requests[0]!.body.tools).toContainEqual(expect.objectContaining({ name: computer, strict: true }))
  expect(f.actions).toEqual([{ kind: 'look_at_screen' }])
})

test('minimal computer requires exactly one nonempty variant and rejects unknown nulls before dispatch', async () => {
  const actions = [{ ...click, expect: check }, type]
  const strokes = [points]
  const edit = { batch: { actions } }
  const line = { batch: { strokes } }
  const invalid = [
    {}, { actions }, { strokes }, { batch: {} }, { batch: null }, { batch: null, actions },
    { batch: { actions, strokes } }, { batch: { actions, strokes: null } },
    { batch: { actions: [] } }, { batch: { strokes: [] } }, { batch: { strokes: Array(5).fill(points) } },
    { batch: { strokes: [[[1, null], [2, 3]]] } }, { batch: { actions: [draw] } },
    { batch: { actions: [{ ...type, text: null }] } }, { batch: { actions: [{ ...click, extra: null }] } },
    { batch: { actions: [{ ...type, button: null }] } },
    { batch: { actions: [{ ...click, expect: { ...check, extra: null } }] } }, { ...line, extra: null }
  ]
  const f = fixture(...invalid.map(args => call(computer, args)), call(computer, edit), call(computer, line))
  f.request.model = 'gpt-6-luna'
  await createComputerTask('Edit then draw', { desktopMode: 'minimal' }).start(f.request)
  const validate = schemas(f, ask)
  validate(computer, [edit, line], [...invalid, { batch: { actions: [{ kind: 'type_text', text: 'x' }] } }])
  expect(f.requests[0]!.body).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'medium' }, parallel_tool_calls: false })
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'click', 'type_text', 'look_at_screen', 'pointer_path', 'look_at_screen'])
  expect(f.actions[1]).toEqual({ kind: 'click', x: 0, y: 5, button: 'left', count: 1 })
  expect(f.checks).toEqual([{ mode: 'same', focused: true, selected: false }])
})

test('field constraints distinguish unknown identifiers, empty values and required strings', async () => {
  const named = { application: 'Editor', window: 'Sample', name: 'Label', section: null, expected_value: '' }
  const pixel = { ...named, application: null, name: null, x: 2, y: 3 }
  const question = { question: 'Which label?' }
  const freeForm = { ...question, choices: null }
  const f = fixture(call(inspect, { ...named, application: null }), call(inspectAt, { ...pixel, extra: null }),
    call(inspect, named), call(inspectAt, pixel), call(ask, { ...freeForm, extra: null }), call(ask, freeForm))
  const state = await createComputerTask('Inspect a field', { desktopMode: 'minimal' }).start(f.request)
  const validate = schemas(f, ask)
  validate(inspect, [named], [{ ...named, application: null }, { ...named, expected_value: null }])
  validate(inspectAt, [pixel], [{ ...pixel, x: null }, { ...pixel, extra: null }])
  validate(write, [{ token: 'ready', text: '' }], [{ token: 'ready', text: null }, { token: null, text: '' }])
  validate(ask, [freeForm], [question, { ...freeForm, extra: null }, { ...freeForm, question: null }])
  expect(f.fields.map(({ token, ...request }) => request)).toEqual([
    { kind: 'inspect_field', application: 'Editor', window: 'Sample', name: 'Label', expected_value: '' },
    { kind: 'inspect_field_at', window: 'Sample', expected_value: '', x: 2, y: 3 }
  ])
  expect(state).toMatchObject({ status: 'waiting', question })
  expect(state.question).not.toHaveProperty('choices')
  expect(f.requests).toHaveLength(6)
})

test('clarification choices preserve exact alternatives and reject malformed labels without echoing them', async () => {
  const offered = { question: 'Which profile, Singularity, Test or You?', choices: ['Singularity', 'Test', 'You'] }
  const secret = 'private-label'
  const invalid = [[], [secret], [secret, '  '], [secret, null], [secret, 1], secret]
    .map(choices => ({ ...offered, choices }))
  const local = [secret, ' trailing ', 'two\nlines', 'a\0b'].map(label => ({ ...offered, choices: [secret, label] }))
  const f = fixture(...[...invalid, ...local].map(args => call(ask, args)), call(ask, offered))
  const state = await createComputerTask('Open a profile').start(f.request)
  schemas(f, ask)(ask, [offered], invalid)
  expect(f.requests).toHaveLength(invalid.length + local.length + 1)
  for (const { body } of f.requests) expect(JSON.stringify(body.input)).not.toContain(secret)
  expect(state).toMatchObject({ status: 'waiting', question: offered })
})

test('CLI uses strict tools and decodes optional observation and path arguments', async () => {
  const batch = { actions: [draw] }
  const f = fixture(call(look, { for_field: null }), call(look, {}), call(computer, { ...batch, extra: null }), call(computer, batch))
  await runComputer({ ...f.request, instruction: 'Draw' })
  const validate = schemas(f)
  validate(look, [{}], [{ for_field: null }])
  validate(computer, [batch, { actions: [click] }], [{}, { actions: [{ ...draw, paths: null }] }, { ...batch, independent_strokes: null }])
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])

  const observation = fixture(call(look, { for_field: null }), call(look, { for_field: true }))
  const open = observation.request.open
  observation.request.open = async takeover => ({ ...await open(takeover), platform: 'macos' })
  observation.request.permissions.input = false
  await runComputer({ ...observation.request, instruction: 'Inspect' })
  schemas(observation)(look, [{ for_field: null }, { for_field: true }], [{}, { for_field: 0 }])
  expect(observation.actions).toEqual([{ kind: 'look_at_screen' }, { kind: 'look_at_screen', for_field: true }])
})

const step = { id: 'line', goal: 'Draw', status: 'pending', dependsOn: null }

test('planned pairs remain ordered and disabled extensions stay invalid even when null', async () => {
  const plan = { version: 0, steps: [step] }
  const batch = { actions: [draw] }
  const invalid = [{ ...plan, computer: null }, { ...plan, reply: null }]
  const f = fixture(...invalid.map(args => call(update, args)), calls([
    { id: 'plan', name: update, args: plan }, { id: 'input', name: computer, args: batch }
  ]), call(computer, { ...batch, independent_strokes: null }))
  const task = createComputerTask('Draw', { desktopMode: 'planned', planAction: false, planReply: false, strokeBatch: false })
  const state = await task.start(f.request)
  const validate = schemas(f, ask, update)
  validate(update, [plan], invalid)
  validate(computer, [batch], [{ ...batch, independent_strokes: null }])
  expect(f.requests[0]!.body.parallel_tool_calls).toBe(true)
  expect(state).toMatchObject({ plan: { version: 1 }, progress: [{ stepId: 'line', planVersion: 1, outcome: 'sent' }] })
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
})

test('strict combined plans keep a valid revision after bad input and accept an explicit final reply', async () => {
  const plan = { version: 0, steps: [step], computer: null, reply: null }
  const batch = { actions: [draw], independent_strokes: null }
  const bad = { ...plan, version: 1, computer: { ...batch, actions: [{ ...draw, paths: null }] } }
  const corrected = { ...plan, version: 2, computer: batch }
  const final = { version: 3, steps: [{ ...step, status: 'done' }], computer: null, reply: 'Verified' }
  const f = fixture(call(update, plan), call(update, bad), call(update, corrected), call(update, final))
  const answers: string[] = []
  const pairings: unknown[] = []
  f.request.diagnostics = {
    directory: '', desktop: 'synthetic', recordInteraction() {}, recordVerification() {}, async flush() {},
    record(event) { if (event.event === 'model.end') pairings.push(event.pairing) }
  }
  f.request.onText = delta => answers.push(delta)
  const task = createComputerTask('Draw', { desktopMode: 'planned', planAction: true, planReply: true, strokeBatch: true })
  const state = await task.start(f.request)
  const validate = schemas(f, ask, update)
  validate(update, [plan, corrected, final], [bad, { ...plan, version: null }, { ...plan, steps: [{ ...step, extra: null }] }])
  validate(computer, [batch], [bad.computer, { ...batch, independent_strokes: false }])
  expect(f.requests[0]!.body.parallel_tool_calls).toBe(true)
  expect(state).toMatchObject({ plan: { version: 4 }, progress: [{ stepId: 'line', planVersion: 3, outcome: 'sent' }] })
  expect(state.plan!.steps[0]).not.toHaveProperty('dependsOn')
  expect(f.actions.map(a => a.kind)).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
  expect(answers).toEqual(['Verified'])
  expect(pairings).toEqual(['plan-only', 'plan-action', 'plan-action', 'plan-reply'])
})
