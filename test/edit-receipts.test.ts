import { expect, test } from 'bun:test'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { DesktopPlatform, Frame } from '../src/main/computer/desktop'
import type { Diagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask, type ComputerTaskRequest } from '../src/main/computer/run'
import { call, fakeApi, text, type Responder } from './fakeResponses'
import { rgbScreen } from './visual-screen'

const computer = 'mcp__computer__computer'
const look = 'mcp__computer__look_at_screen'
const targets = [20, 40].map(y => ({ x: 8, y: y - 5, width: 60, height: 12 }))
const preserve = [{ x: 73, y: 10, width: 15, height: 40 }]
const edit = { intent: 'remove', targets, preserve }
const actions = [{ kind: 'press_keys', combo: 'Delete', expect: null }]
const strokes = [[[10, 24], [66, 24]]]
const remove = { actions, edit }
const draw = { strokes, edit: { ...edit, intent: 'add' } }
const batch = (input: object) => call(computer, { batch: input })

function drawing(old: number, replacement = false, neighbor = true) {
  return rgbScreen(96, 64, (row, y) => {
    row.fill(255)
    for (let i = 0; i < old; i++) if (y === 20 + i * 20) row.fill(0, 30, 120)
    if (replacement && y === 24) row.fill(0, 30, 198)
    if (neighbor && y >= 14 && y < 46) row.fill(0, 240, 246)
  })
}

function editor(platform: DesktopPlatform, frames: Frame[], ...script: Responder[]) {
  const api = fakeApi(...script, text('Inspecting.'))
  const task = createComputerTask('Edit these marks.', { desktopMode: 'minimal' })
  const events: string[] = []
  const logs: unknown[] = []
  const diagnostics: Diagnostics = {
    directory: '', desktop: 'synthetic', record(event) { logs.push(event) },
    recordInteraction() {}, recordVerification() {}, async flush() {}
  }
  const request: ComputerTaskRequest = {
    auth: { kind: 'apiKey', key: 'fake' }, sessionsDir: '', fetch: api.fetch, diagnostics,
    permissions: { screenshots: true, input: true }, checkTarget: () => true, signal: AbortSignal.timeout(5000),
    open: async () => ({
      platform, async close() {},
      async perform(action) {
        events.push(action.kind)
        if (action.kind === 'look_at_screen') return frames.shift()
      }
    })
  }
  return { task, request, events, logs, requests: api.requests,
    history: (index = -1) => JSON.stringify(api.requests.at(index)!.body.input) }
}

for (const platform of ['windows', 'macos'] as const) {
  test(platform + ' receipts distinguish partial removal and damage from delivery with masked inputs', async () => {
    const f = editor(platform, [drawing(2), drawing(1, false, false)], batch(remove))
    const state = await f.task.start(f.request)
    expect(state.progress.map(p => p.outcome)).toEqual(['sent'])
    expect(f.events).toEqual(['look_at_screen', 'press_keys', 'look_at_screen'])
    expect(f.requests[0]!.body.instructions).toMatch(/remove originals in a separate call before redrawing/)
    const input = f.history()
    expect(input).toContain('Visual outcome unresolved')
    expect(input).toMatch(/partial cleanup at targets 1\./i)
    expect(input).toMatch(/possible collateral change/i)
    expect(input).toContain('[arguments withheld]')
    expect(input).not.toMatch(/Delete|"targets":|combo/)
    const log = JSON.stringify(f.logs)
    expect(log).toContain('desktop.edit')
    expect(log).not.toMatch(/Delete|surviving|remaining|historical|targets|image\/png/)
  })
}

test('a follow-up look compares against pre-removal pixels and exposes rollback before redraw', async () => {
  const f = editor('macos', [drawing(2), drawing(0), drawing(2), drawing(2, true)],
    batch(remove), call(look, {}), batch(draw))
  await f.task.start(f.request)
  expect(f.history(1)).not.toMatch(/partial cleanup/i)
  expect(f.history(2)).toMatch(/Recheck against pre-edit view.*No clear change.*partial cleanup at targets 1, 2/i)
  expect(f.history()).toMatch(/check for overdraw/i)
  expect(f.events).toEqual(['look_at_screen', 'press_keys', 'look_at_screen', 'look_at_screen', 'pointer_path', 'look_at_screen'])
})

test('a resumed correction uses the historical view to distinguish prior originals from intended replacements', async () => {
  const before = drawing(2), overdraw = drawing(2, true)
  const f = editor('windows', [before, overdraw, overdraw, drawing(0, true)],
    batch({ strokes }), text('Added a line.'), batch(remove))
  await f.task.start(f.request)
  f.task.guide('Remove both originals but leave the new line.')
  await f.task.resume(f.request)
  expect(f.history(2)).toContain(before.data)
  expect(f.history()).toMatch(/historical matches.*0\/30/)
  expect(f.history()).not.toMatch(/partial cleanup/i)
})

test('strict wire schema accepts plain and annotated batches and rejects malformed annotations locally too', async () => {
  const invalid = [
    { ...remove, strokes }, { ...remove, unknown: null }, { actions, edit: null },
    { actions, edit: { ...edit, extra: null } }, { actions, edit: { ...edit, targets: [] } },
    { actions, edit: { ...edit, targets: [{ ...targets[0], height: 0 }] } }
  ]
  const f = editor('windows', [drawing(2), drawing(2)], ...invalid.map(batch), batch({ actions }))
  await f.task.start(f.request)
  expect(f.events).toEqual(['look_at_screen', 'press_keys', 'look_at_screen'])
  expect(f.history()).toContain('Whole view')
  const schema = f.requests[0]!.body.tools.find((t: { name: string }) => t.name === computer)
  expect(schema.strict).toBe(true)
  const validate = new AjvJsonSchemaValidator().getValidator(schema.parameters)
  for (const input of [remove, draw, { actions }, { strokes }]) expect(validate({ batch: input }).valid).toBe(true)
  for (const input of invalid) expect(validate({ batch: input }).valid).toBe(false)
})

test('out-of-view evidence is unresolved without withholding a valid action or suppressing its screenshot', async () => {
  const changed = drawing(0)
  const f = editor('windows', [drawing(2), changed], batch({ actions, edit: { ...edit,
    preserve: [{ x: 77, y: 20, width: 90, height: 10 }] } }))
  await f.task.start(f.request)
  expect(f.events).toEqual(['look_at_screen', 'press_keys', 'look_at_screen'])
  expect(f.history()).toContain('Comparison unavailable (geometry)')
  expect(f.history()).toContain(changed.data)
})

test('ordinary gestures also get feedback without an edit annotation or extra reads', async () => {
  const f = editor('macos', [drawing(2), drawing(2, true), drawing(2, true)],
    batch({ strokes }), batch({ actions: [{ kind: 'click', x: 0, y: 0, button: null, count: null, expect: null }] }))
  await f.task.start(f.request)
  expect(f.history(1)).toMatch(/Gesture areas.*check for overdraw/i)
  expect(f.history()).toContain('No clear change')
  expect(f.events).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen', 'click', 'look_at_screen'])
})

test('permission loss while producing the receipt withholds the new screenshot and comparison', async () => {
  const f = editor('windows', [drawing(2), drawing(1)], batch(remove))
  const diagnostics = f.request.diagnostics!
  diagnostics.record = event => {
    if (event.event === 'desktop.edit') f.request.permissions.screenshots = false
  }
  expect((await f.task.start(f.request)).status).toBe('paused')
  expect(f.requests).toHaveLength(1)
  expect(f.events).toEqual(['look_at_screen', 'press_keys', 'look_at_screen'])
})
