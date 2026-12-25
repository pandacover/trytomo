import { expect, test } from 'bun:test'
import { createComputerTask, type ComputerTaskRequest } from '../src/main/computer/run'
import { textEvents } from './fakeResponses'
import { withResponsesSocket } from './loopback'
import { rgbScreen } from './visual-screen'

test('overlapping speech and a later screen change keep the same edit baseline across replacement sockets', async () => {
  function drawing(lines: number[]) {
    return rgbScreen(320, 200, (row, y) => {
      row.fill(255)
      if (lines.some(line => y >= line && y < line + 3)) row.fill(0, 90, 510)
    })
  }
  const original = drawing([50, 120])
  const revised = drawing([50, 65, 120])
  const moved = drawing([50, 65, 150])
  const erased = drawing([65])
  const task = createComputerTask('Add another line.', {
    desktopMode: 'minimal', concurrent: true, continuousObservation: true
  })
  let frame = original
  const dispatched: string[] = []
  const request: ComputerTaskRequest = {
    auth: { kind: 'login', account: { token: async () => 'fixture', refresh: async () => 'fixture', invalidate() {} } },
    sessionsDir: '', permissions: { screenshots: true, input: true }, signal: AbortSignal.timeout(4000),
    checkTarget: () => true,
    open: async () => ({
      platform: 'windows', async close() {},
      async perform(action) {
        if (action.kind === 'look_at_screen') return frame
        dispatched.push(action.kind)
        frame = dispatched.length === 1 ? revised : erased
      }
    })
  }
  const inputs: string[] = []
  await withResponsesSocket((send, body) => {
    const id = 'decision-' + inputs.push(JSON.stringify(body.input))
    const call = (name: string, args: object) => send({ type: 'response.completed', response: {
      id, usage: { input_tokens: 2, output_tokens: 3 },
      output: [{ type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) }]
    } })
    switch (inputs.length) {
      case 1: return call('mcp__computer__computer', { batch: { strokes: [[[30, 65], [170, 65]]] } })
      case 2: return call('mcp__task__ask_user', { question: 'Remove all lines?' })
      case 3:
        // A manual change while the first resumed response is in flight.
        frame = moved
        return send({ type: 'response.created', response: { id, output: [], status: 'in_progress' } })
      case 4: return call('mcp__computer__computer', { batch: {
        actions: [{ kind: 'click', x: 100, y: 51, button: null, count: null, expect: null }],
        edit: { intent: 'remove', targets: [{ x: 25, y: 45, width: 150, height: 15 }],
          preserve: [{ x: 25, y: 145, width: 150, height: 15 }] }
      } })
      default: textEvents(['Another line disappeared too.']).forEach(send)
    }
  }, async () => {
    expect((await task.start(request)).status).toBe('waiting')
    task.guide('Remove only the top one.', true)
    expect((await task.resume(request)).status).toBe('returned')
  })
  expect(dispatched).toEqual(['pointer_path', 'click'])
  expect(inputs).toHaveLength(5)
  for (const [index, current] of [[2, revised], [3, moved]] as const) {
    const input = inputs[index]!
    expect(input).toContain('unansweredClarification')
    expect(input).not.toContain('matchedChoice')
    expect(input.indexOf(original.data)).toBeGreaterThanOrEqual(0)
    expect(input.lastIndexOf(original.data)).toBe(input.indexOf(original.data))
    expect(input.indexOf(current.data)).toBeGreaterThan(input.indexOf(original.data))
  }
  expect(inputs[4]).toContain('Possible collateral change')
  expect(inputs[4]).toContain('historical matches')
  expect(inputs[4]).toContain(erased.data)
  expect(inputs[4]).toContain('[arguments withheld]')
})
