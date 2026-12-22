import { expect, test } from 'bun:test'
import { createComputerTask } from '../src/main/computer/run'
import type { Diagnostics } from '../src/main/computer/diagnostics'
import { sse, textEvents } from './fakeResponses'
import { withResponsesSocket } from './loopback'

const created = (id: string) => ({ type: 'response.created', response: { id, status: 'in_progress', output: [] } })
const usage = (input_tokens: number) => ({ input_tokens, output_tokens: 5 })
const pixels = (n: number) => Buffer.from('screen-' + n).toString('base64')
const computer = 'mcp__computer__computer'
const proposal = (call_id: string, name: string, args: object) =>
  ({ type: 'function_call', call_id, name, arguments: JSON.stringify(args), status: 'completed' })

type DiagnosticEvent = Parameters<Diagnostics['record']>[0]

function fixture(desktopMode: 'minimal' | 'planned', hooks?: {
  observe?(index: number): Promise<void>
  record?(event: DiagnosticEvent): void
}) {
  const task = createComputerTask('Click the green circle', {
    desktopMode, concurrent: false, continuousObservation: false, planAction: false, planReply: false, strokeBatch: false
  })
  const events: DiagnosticEvent[] = []
  const actions: object[] = []
  const answers: string[] = []
  let captures = 0
  const run = () => task.start({
    auth: { kind: 'login', account: { token: async () => 'fixture', refresh: async () => 'fixture', invalidate() {} } },
    sessionsDir: '', permissions: { screenshots: true, input: true }, signal: AbortSignal.timeout(3500),
    checkTarget: () => true, onText: text => answers.push(text),
    diagnostics: {
      directory: '', desktop: 'synthetic', record(event) { events.push(event); hooks?.record?.(event) },
      recordInteraction() {}, recordVerification() {}, async flush() {}
    },
    open: async () => ({
      platform: 'windows', async close() {},
      async perform(action) {
        if (action.kind !== 'look_at_screen') return void actions.push(action)
        // The final target is outside the initial frame.
        const n = ++captures
        if (hooks?.observe) await hooks.observe(n)
        return { width: n >= 4 ? 400 : 100, height: 80, mimeType: 'image/png', data: pixels(n) }
      }
    })
  })
  return { task, actions, answers, events, run }
}

for (const mode of ['minimal', 'planned'] as const) {
  test(mode + ' steers twice on one parent, skips its calls once and steers the successor before dispatch', async () => {
    const { task, actions, answers, events, run } = fixture(mode)
    const sent: Record<string, any>[] = []
    const plan = (id: string) => proposal(id, 'mcp__plan__update_plan', {
      version: 0, steps: [{ id: 'circle', goal: id, status: 'pending', dependsOn: null }]
    })
    const output = (id: string, action: object) => {
      const batch = { actions: [action] }
      const call = proposal(id, computer, mode === 'minimal' ? { batch } : batch)
      return mode === 'minimal' ? [call] : [plan(id + '-plan'), call]
    }
    const stale = output('obsolete', { kind: 'type_text', text: 'private-obsolete-value', expect: null })
    const updates = ['Use blue instead', 'Also report its size', 'Actually use yellow']
    const state = await withResponsesSocket((send, body) => {
      const index = sent.push(body)
      const steer = (n: number) => ({ id: 's' + n, previous_response_id: n === 3 ? 'second' : 'first' })
      switch (index) {
        case 1:
          send(created('first'))
          task.enqueue(updates[0]!)
          break
        case 2:
          send({ type: 'response.steer.accepted', steer: steer(1) })
          task.enqueue(updates[1]!)
          break
        case 3:
          send({ type: 'response.steer.accepted', steer: steer(2) })
          for (const item of stale) send({ type: 'response.output_item.done', item })
          send({ type: 'response.completed', response: { id: 'first', output: stale, usage: usage(100) } })
          for (const n of [1, 2]) send({
            type: 'response.steer.pending', steer: steer(n), reason: 'waiting_for_required_input',
            required_input: stale.map(({ call_id, name }) => ({ type: 'function_call_output', call_id, name }))
          })
          break
        case 4:
          send(created('second'))
          task.enqueue(updates[2]!)
          break
        case 5:
          send({ type: 'response.steer.accepted', steer: steer(3) })
          send({ type: 'response.output_text.delta', delta: 'stale answer' })
          send({ type: 'response.incomplete', response: {
            id: 'second', incomplete_details: { reason: 'steered' }, output: [], usage: usage(200)
          } })
          send(created('third'))
          send({ type: 'response.completed', response: { id: 'third', usage: usage(300),
            output: output('current', { kind: 'click', x: 320, y: 40, button: null, count: null, expect: null }) } })
          break
        default:
          textEvents(['Yellow, 32 px']).forEach(send)
      }
    }, run)
    expect(sent.map(b => b.type)).toEqual(['response.create', 'response.steer', 'response.steer',
      'response.create', 'response.steer', 'response.create'])
    for (const [n, index] of [1, 2, 4].entries()) {
      const frame = sent[index]!
      expect(frame.previous_response_id).toBe(n === 2 ? 'second' : 'first')
      expect(frame.input).toHaveLength(1)
      expect(frame.input[0]).toMatchObject({ type: 'message', role: 'user' })
      const wire = JSON.stringify(frame.input)
      expect(wire).toContain(pixels(n + 2))
      expect(updates.filter(text => wire.includes(text))).toEqual([updates[n]!])
      expect(wire).not.toContain('green circle')
    }
    const continuation = sent[3]!
    expect(continuation.previous_response_id).toBe('first')
    expect(continuation.tools).toEqual(sent[0]!.tools)
    expect(continuation.instructions).toEqual(sent[0]!.instructions)
    expect(continuation.input).toEqual(stale.map(({ call_id }) =>
      expect.objectContaining({ type: 'function_call_output', call_id, output: expect.stringMatching(/skip|not (run|executed)/i) })))
    const next = sent[5]!
    expect(next.previous_response_id).toBeUndefined()
    const history = JSON.stringify(next.input)
    for (const text of updates) expect(history.split(text)).toHaveLength(2)
    expect(history + JSON.stringify(events)).not.toMatch(/private-obsolete-value|stale answer/)
    expect(state.status).toBe('returned')
    expect(state.progress).toMatchObject([{ version: 4, kind: 'click', outcome: 'sent' }])
    expect(actions).toEqual([{ kind: 'click', x: 320, y: 40, button: 'left', count: 1 }])
    expect(answers).toEqual(['Yellow, 32 px'])
    expect(events.flatMap(e => e.event === 'model.end' ? [e.usage?.inputTokens] : [])).toEqual([100, 200, 300, 1000])
  })
}

test('a correction captured across the parent terminal steers the successor once with the latest pixels', async () => {
  const release = Promise.withResolvers<void>()
  const sent: Record<string, any>[] = []
  let captures = 0
  const { task, actions, answers, run } = fixture('minimal', {
    async observe(n) {
      captures = n
      if (n === 3) await release.promise
    },
    record(event) {
      if (event.event === 'model.discard' && captures === 3) {
        task.enqueue('The tile moved again')
        release.resolve()
      }
    }
  })
  const state = await withResponsesSocket((send, body) => {
    switch (sent.push(body)) {
      case 1:
        send(created('first'))
        task.enqueue('Use blue')
        break
      case 2:
        send({ type: 'response.steer.accepted', steer: { id: 's1', previous_response_id: 'first' } })
        task.enqueue('Use yellow instead')
        send({ type: 'response.incomplete', response: { id: 'first', incomplete_details: { reason: 'steered' } } })
        send(created('second'))
        break
      default:
        send({ type: 'response.steer.accepted', steer: { id: 's2', previous_response_id: 'second' } })
        send({ type: 'response.incomplete', response: { id: 'second', incomplete_details: { reason: 'steered' } } })
        textEvents(['Yellow']).forEach(send)
    }
  }, run)
  expect(sent.map(frame => frame.type)).toEqual(['response.create', 'response.steer', 'response.steer'])
  expect(sent[2]!.previous_response_id).toBe('second')
  const delta = JSON.stringify(sent[2]!.input)
  expect(delta.match(/Use yellow instead|The tile moved again/g)).toEqual(['Use yellow instead', 'The tile moved again'])
  expect(delta).not.toContain('Use blue')
  expect(delta).toContain(pixels(4))
  expect(JSON.stringify(sent)).not.toContain(pixels(3))
  expect(captures).toBe(4)
  expect(state.status).toBe('returned')
  expect(actions).toEqual([])
  expect(answers).toEqual(['Yellow'])
})

test('a failed accepted steer recovers from the current task without inheriting the stale response', async () => {
  const { task, actions, answers, events, run } = fixture('minimal')
  const recovery: Record<string, any>[] = []
  const respond = (body: Record<string, any>) => {
    recovery.push(body)
    return textEvents(['Reconciled'])
  }
  const state = await withResponsesSocket((send, body) => {
    if (body.type === 'response.steer') {
      const steer = { id: 'queued', previous_response_id: 'original' }
      send({ type: 'response.steer.accepted', steer })
      send({ type: 'response.completed', response: { id: 'original', usage: usage(123), output: [
        proposal('unsafe', computer, { batch: { actions: [{ kind: 'press_keys', combo: 'Enter', expect: null }] } })
      ] } })
    } else if (body.previous_response_id === 'original') {
      send({ type: 'response.steer.failed', steer: { id: 'queued', previous_response_id: 'original', input: 'Check purple instead' },
        error: { code: 'response_not_active', message: 'private-provider-error' } })
    } else if (task.snapshot.instructions.length === 1) {
      send(created('original'))
      task.enqueue('Check purple instead')
    } else respond(body).forEach(send)
  }, run, body => sse(respond(body)))
  expect(state.status).toBe('returned')
  expect(recovery).toHaveLength(1)
  expect(recovery[0]!.previous_response_id).toBeUndefined()
  const context = JSON.stringify(recovery[0]!.input)
  expect(context.split('Check purple instead')).toHaveLength(2)
  expect(context).not.toContain('unsafe')
  expect(JSON.stringify(events)).not.toMatch(/Check purple instead|private-provider-error|unsafe/)
  expect(answers).toEqual(['Reconciled'])
  expect(actions).toEqual([])
  expect(events.flatMap(e => e.event === 'model.end' ? [e.usage?.inputTokens] : [])).toEqual([123, 1000])
})
