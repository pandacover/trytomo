import { expect, test } from 'bun:test'
import { isDeepStrictEqual } from 'node:util'
import { planTool } from '../src/main/agent/plan'
import { Task } from '../src/main/agent/task'
import type { QueryDiagnostic } from '../src/main/agent/runtime'
import { IMAGE_OMITTED, KEEP_IMAGES, type Item } from '../src/main/agent/runtime/sessions'
import { computerTools } from '../src/main/computer/tools'
import { wireParameters } from './kit'
import { run, sse } from './fakeResponses'

const idleAfter = 7
// Fill the real image window after the last refresh and trigger one eviction.
const turns = { observations: idleAfter + 2 * KEEP_IMAGES, drawing: 10 }
type Script = keyof typeof turns
function decision(turn: number, script: Script): Item {
  const call = (name: string, args: object) => ({
    type: 'function_call', call_id: 'call-' + turn, name, arguments: JSON.stringify(args)
  })
  if (turn === 1 || turn === 6) return call('mcp__plan__update_plan', {
    version: turn === 1 ? 0 : 1,
    steps: [{ id: 'line', goal: script === 'drawing' ? 'Draw five lines' : turn === 1 ? 'Draw line' : 'Check line', status: 'pending', dependsOn: null }]
  })
  if (turn >= turns[script]) return { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Finished' }] }
  if (script === 'observations' && turn !== 2 && turn !== 5) return call('mcp__computer__look_at_screen', {})
  const missing = turn === 4 || turn === 7
  const y = (missing ? turn + 1 : turn) * 8
  return call('mcp__computer__computer', {
    actions: [{ kind: 'pointer_path', mode: missing ? undefined : 'drag', paths: [{ points: [[5, y], [40, y]], duration_ms: null }], expect: null }]
  })
}

type Request = Extract<QueryDiagnostic, { event: 'model.request' }>
async function trial(script: Script, policy: 'full' | 'baseline' | 'reconnect', planAction = false) {
  const stress = script === 'observations'
  const task = new Task(stress ? 'Draw a line' : 'Draw five lines', true)
  task.begin()
  let version = task.version
  let revision = new AbortController()
  function guide(text: string) {
    task.guide(text)
    revision.abort()
    revision = new AbortController()
  }

  const requests: Request[] = []
  const denials: string[] = []
  const contexts: Item[][] = []
  const wireBytes: number[] = []
  let firstRequest: Record<string, any> | undefined
  const previous: (string | undefined)[] = []
  let prefix: Item[] = []
  const closed = Promise.withResolvers<void>()
  function respond(payload: string) {
    wireBytes.push(Buffer.byteLength(payload))
    const body = JSON.parse(payload)
    firstRequest ??= body
    const { input, previous_response_id } = body
    previous.push(previous_response_id)
    // Rebuild exactly what a provider would see, including any unmasked output
    // inherited through a response ID. The full replay is our context oracle.
    const context = previous_response_id ? [...prefix, ...input] : input
    const turn = contexts.push(context)
    if (stress && turn === 5) guide('Leave the line alone')
    const output = [decision(turn, script)]
    if (planAction && (turn === 1 || turn === 6)) {
      // An invalid nested proposal leaves the accepted plan current. Its
      // private argument must never reappear through previous_response_id.
      const args = JSON.parse(String(output[0]!.arguments))
      args.computer = turn === 1 ? { actions: [{ kind: 'pointer_path', mode: 'drag', paths: 'hidden-value', expect: null }] } : null
      output[0]!.arguments = JSON.stringify(args)
    }
    prefix = [...context, ...output]
    return { type: 'response.completed', response: { id: 'response-' + turn, output } }
  }
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req, server) {
      if (server.upgrade(req)) return
      return sse([respond(await req.text())])
    },
    websocket: {
      message(ws, data) {
        ws.send(JSON.stringify(respond(String(data))))
        if (stress && contexts.length === idleAfter) ws.close()
      },
      close() { closed.resolve() }
    }
  })
  const ctx = {
    signal: AbortSignal.timeout(4000), sessionId: 'fixture', messageId: 'fixture',
    async step() {}, async attach() {}
  }
  const plan = planTool(task, () => {}, true, { platform: 'windows', planAction, planReply: false })(ctx)
  const computer = computerTools({
    platform: 'windows', async close() {},
    async perform(action) {
      if (action.kind !== 'look_at_screen') return
      // Let the peer close between decisions, never during a request.
      if (stress && policy !== 'full' && contexts.length === idleAfter) {
        await closed.promise
        await Bun.sleep(25)
      }
      return { width: 100, height: 100, mimeType: 'image/png', data: Buffer.alloc(12288, contexts.length).toString('base64') }
    }
  }, { screenshots: true, input: true }, () => {}, undefined, {
    initialFrame: { width: 100, height: 100 }, checkAccess() {},
    checkPlan() { if (!task.planReady) throw new Error('Missing current plan') },
    record: (kind, outcome) => task.record(kind, outcome)
  })(ctx)
  try {
    const messages = await run(task.prompt(false), {
      credentials: { kind: 'chatgpt', token: async () => 'fixture' },
      baseURL: 'http://127.0.0.1:' + server.port + '/v1',
      persistSession: false, websocket: policy !== 'full', reconnectIdle: policy === 'reconnect',
      maxTurns: turns[script], mcpServers: { plan: plan.server, computer: computer.server },
      async canUseTool(name, args, { signal, toolUseID }) {
        return await plan.canUseTool!(name, args, signal) ?? (await computer.canUseTool!(name, args, signal, toolUseID))!
      },
      systemPrompt: { type: 'custom', prompt: plan.instructions + computer.instructions },
      steering: {
        planAction, changed: () => version !== task.version, invalidated: () => revision.signal,
        workingPlan: () => task.workingPlan(), answer() {},
        async refresh() {
          version = task.version
          return [{ type: 'text', text: task.prompt(false) },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from([version]).toString('base64') } }]
        }
      },
      onDiagnostic(event) {
        if (event.event === 'model.request') requests.push(event)
        if (event.event === 'tool.result' && event.status === 'denied') denials.push(event.callId)
        if (stress && event.event === 'tool.result' && event.callId === 'call-4') guide('Check the result')
      }
    })
    expect(messages.at(-1)).toMatchObject({ subtype: 'success', result: 'Finished' })
    expect(task.snapshot.plan?.version).toBe(2)
    expect(task.snapshot.progress.map(p => [p.kind, p.outcome])).toEqual(Array(stress ? 1 : 5).fill(['pointer_path', 'sent']))
    expect(denials).toEqual(stress ? [] : [...(planAction ? ['call-1'] : []), 'call-4', 'call-7'])
    expect(requests.some(r => 'imageCallIds' in r)).toBe(false)
    expect(requests.flatMap((r, i) => r.contextRefreshed ? [i + 1] : [])).toEqual(stress ? [5, 6] : [])
    expect(requests.map(r => r.payloadBytes)).toEqual(wireBytes)
    expect(previous).toEqual(requests.map((r, i) => r.incremental ? 'response-' + i : undefined))
    return {
      contexts, requests, firstRequest: firstRequest!,
      summary: { script, policy, requests: requests.length, websocket: requests.filter(r => r.transport === 'websocket').length,
        incremental: requests.filter(r => r.incremental).length, bytes: wireBytes.reduce((a, b) => a + b, 0) }
    }
  } finally {
    await server.stop(true)
  }
}

test('the WebSocket request carries the same required paths in both tools and an unabridged example', async () => {
  const { firstRequest: body, contexts } = await trial('drawing', 'baseline', true)
  expect(JSON.stringify(contexts)).not.toContain('hidden-value')
  expect(contexts[1]!.at(-1)!.output).toContain('Wrong type for actions[0].paths')
  expect(body.type).toBe('response.create')
  const schema = (name: string) => wireParameters(body, name)
  const actions = schema('mcp__computer__computer').properties.actions
  expect(schema('mcp__plan__update_plan').properties.computer.anyOf[0].properties.actions).toEqual(actions)
  const stroke = actions.items.anyOf.find((v: { properties: { kind: { enum: string[] } } }) =>
    v.properties.kind.enum[0] === 'pointer_path')
  expect(stroke.required).toEqual(['kind', 'mode', 'paths', 'expect'])
  const example = body.instructions.match(/^\{.*"pointer_path".*\}$/m)?.[0]
  expect(JSON.parse(example).actions[0]).toMatchObject({ mode: 'drag', paths: [{ points: expect.any(Array) }] })
})

async function compare(script: Script) {
  const full = await trial(script, 'full')
  const baseline = await trial(script, 'baseline')
  const reconnect = await trial(script, 'reconnect')
  if (process.env.TOMO_TRANSPORT_BENCH === '1') console.table([full.summary, baseline.summary, reconnect.summary])
  // On failure, print decision numbers instead of large synthetic image payloads.
  for (const { contexts } of [baseline, reconnect]) {
    expect(contexts).toHaveLength(full.contexts.length)
    expect(contexts.flatMap((input, i) => isDeepStrictEqual(input, full.contexts[i]) ? [] : [i + 1])).toEqual([])
  }
  expect(JSON.stringify(full.contexts)).not.toContain('paths')
  return { full, baseline, reconnect }
}

test('matched replay preserves exact context through steering, idle close and image eviction', async () => {
  const { full, baseline, reconnect } = await compare('observations')
  const final = turns.observations
  expect(JSON.stringify(full.contexts)).not.toContain('call-5')
  expect(JSON.stringify(full.contexts[5])).toMatch(/Check the result.*Leave the line alone/)
  expect(JSON.stringify(full.contexts.at(-1))).toContain(IMAGE_OMITTED)
  expect(baseline.summary).toMatchObject({ websocket: idleAfter, incremental: 1 })
  expect(reconnect.summary).toMatchObject({ websocket: final, incremental: final - idleAfter - 1 })
  expect(reconnect.summary.bytes).toBeLessThan(baseline.summary.bytes)
  expect(reconnect.requests.map(r => r.reuseReason)).toEqual([
    'initial', 'plan-changed', 'arguments-changed', 'matched', 'plan-changed', 'superseded',
    'plan-changed', 'idle-reconnect', ...Array(final - idleAfter - 2).fill('matched'), 'observation-changed'
  ])
})

test('matched five-stroke script keeps rejected and accepted coordinates out of every continuation', async () => {
  const { full, baseline, reconnect } = await compare('drawing')
  for (const turn of [4, 7]) expect(full.contexts[turn]!.at(-1)!.output).toContain('mode')
  for (const trial of [baseline, reconnect]) {
    expect(trial.summary).toMatchObject({ websocket: 10, incremental: 0 })
    expect(trial.requests.map(r => r.reuseReason)).toEqual([
      'initial', 'plan-changed', ...Array(4).fill('arguments-changed'), 'plan-changed', ...Array(3).fill('arguments-changed')
    ])
  }
})
