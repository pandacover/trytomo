// Live Responses comparison. All clicks are scored in memory, never dispatched.
import { appendFileSync, writeFileSync } from 'node:fs'
import { computerAccount } from '../../src/main/computer/auth'
import { DEFAULT_BASE_URL, sseEvents } from '../../src/main/agent/runtime/client'
import { scene } from './scene'

const file = process.argv[2] ?? ''
if (!file || !process.argv.includes('--live'))
  throw Error('Specify a new JSONL path followed by --live to use ChatGPT allowance.')
const order = [
  ['http', 'fast', 'ws', 'terra'],
  ['fast', 'terra', 'http', 'ws'],
  ['terra', 'ws', 'fast', 'http'],
  ['ws', 'http', 'terra', 'fast'],
]
const blocks = Number(process.env.BLOCKS ?? 4)
if (!Number.isInteger(blocks) || blocks < 1 || blocks > order.length) throw Error('Use 1–4 blocks')
writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
const account = await computerAccount()
const now = () => performance.now()
const instructions =
  'You control a synthetic visual matching task. Use only the click tool, once per screen. Coordinates are pixels from top left in the 960 by 600 screenshot. No narration.'
const task =
  'For each of three screens, click the center of the lower card that matches the reference icon at the top in BOTH color and shape. The six choices are below the reference. The board changes after every click.'
const tools = [
  {
    type: 'function',
    name: 'click',
    description: 'Click one card.',
    strict: true,
    parameters: {
      type: 'object',
      properties: { x: { type: 'integer' }, y: { type: 'integer' } },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
]
type Data = Record<string, any>
function record(row: Data) {
  appendFileSync(file, JSON.stringify(row) + '\n')
  console.log(row.block, row.arm, row.step, row.status, row.tier, row.ms, row.correct)
}
function receive(event: Data, resolve: (v: Data) => void, reject: (e: Error) => void) {
  if (event.type === 'response.completed') resolve(event.response)
  else if (['error', 'response.failed', 'response.incomplete'].includes(event.type)) {
    const e = event.response?.error ?? event.error ?? event
    reject(Error([event.type, e.code, e.param].filter(Boolean).join('/')))
  }
}
async function trial(block: number, arm: string) {
  const model = arm.startsWith('terra') ? 'gpt-6.1-terra' : 'gpt-6.2-sol'
  const tier =
    arm === 'fast' || arm.endsWith('-priority') ? 'priority' : arm.endsWith('-fast') ? 'fast' : 'default'
  const history: Data[] = []
  const screens = [0, 1, 2].map((i) => scene(block, i))
  const token = await account.token()
  const headers = { authorization: 'Bearer ' + token, 'user-agent': 'tomo/computer' }
  let previous: Data | undefined
  let socket: WebSocket | undefined
  let setupMs = 0
  let step = 0
  const settings = {
    model,
    service_tier: tier,
    tools,
    instructions,
    store: false,
    parallel_tool_calls: true,
    reasoning: { effort: 'medium' },
    include: ['reasoning.encrypted_content'],
    prompt_cache_key: crypto.randomUUID(),
  }
  try {
    if (arm.startsWith('ws')) {
      const t = now()
      const ws = (socket = new WebSocket('wss://api.openai.com/v1/responses', { headers }))
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(Error('socket-open'))
        ws.onclose = (e) => reject(Error('closed-' + e.code))
        AbortSignal.timeout(12000).onabort = () => reject(Error('open-timeout'))
      })
      setupMs = Math.round(now() - t)
    }
    for (const { url, center } of screens.slice(0, arm.includes('-') ? 1 : 3)) {
      const image = { type: 'input_image', image_url: url, detail: 'auto' }
      const next = previous
        ? {
            type: 'function_call_output',
            call_id: previous.output.find((i: Data) => i.type === 'function_call').call_id,
            output: [{ type: 'input_text', text: 'Next board.' }, image],
          }
        : { type: 'message', role: 'user', content: [{ type: 'input_text', text: task }, image] }
      history.push(next)
      const body = socket
        ? { type: 'response.create', ...settings, input: [next], previous_response_id: previous?.id }
        : { ...settings, input: history, stream: true }
      const raw = JSON.stringify(body)
      const signal = AbortSignal.timeout(30000)
      const t = now()
      let actionMs: number | undefined
      const observe = (event: Data) => {
        if (event.type === 'response.output_item.done' && event.item?.type === 'function_call')
          actionMs = Math.round(now() - t)
      }
      let response: Data | undefined
      if (socket) {
        const ws = socket
        response = await new Promise<Data>((resolve, reject) => {
          ws.onmessage = (e) => {
            const event = JSON.parse(String(e.data))
            observe(event)
            receive(event, resolve, reject)
          }
          ws.onclose = (e) => reject(Error('closed-' + e.code))
          ws.onerror = () => reject(Error('socket-error'))
          signal.onabort = () => reject(Error('response-timeout'))
          ws.send(raw)
        })
      } else {
        const res = await fetch(DEFAULT_BASE_URL + '/responses', {
          method: 'POST',
          signal,
          headers: { ...headers, 'Content-Type': 'application/json', accept: 'text/event-stream' },
          body: raw,
        })
        if (!res.ok || !res.body) {
          const error: any = await res.json().catch(() => ({}))
          throw Error([res.status, error.error?.code, error.error?.param].filter(Boolean).join('/'))
        }
        for await (const event of sseEvents(res.body, signal)) {
          observe(event)
          receive(
            event,
            (v) => {
              response = v
            },
            (e) => {
              throw e
            }
          )
          if (response) break
        }
      }
      const ms = Math.round(now() - t)
      if (!response) throw Error('empty-response')
      const calls = response.output.filter((i: Data) => i.type === 'function_call')
      const call = calls[0]
      const { x, y } = call ? JSON.parse(call.arguments) : {}
      const valid = calls.length === 1 && call.name === 'click' && Number.isInteger(x) && Number.isInteger(y)
      const correct = valid && Math.abs(x - center.x) < 95 && y >= center.y - 62 && y < center.y + 66
      record({
        block,
        arm,
        step,
        status: valid ? 'ok' : 'invalid',
        model: response.model,
        tier: response.service_tier ?? null,
        requested: tier,
        ms,
        actionMs,
        setupMs: step === 0 ? setupMs : 0,
        bytes: Buffer.byteLength(raw),
        x,
        y,
        center,
        correct,
        tokens: response.usage?.total_tokens,
      })
      if (!valid) break
      previous = response
      history.push(...response.output)
      step++
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : ''
    const status = /^[a-z0-9_./-]{1,96}$/i.test(msg) ? msg : 'transport-error'
    record({ block, arm, step, status, setupMs })
    if (/401|403|429/.test(status)) throw Error('Authentication or usage limit')
  } finally {
    socket?.close()
  }
}
if (process.argv.includes('--probe-priority')) {
  for (const arm of ['ws-priority', 'terra-priority']) await trial(0, arm)
} else if (process.argv.includes('--check-fast')) {
  for (const arm of ['http-fast', 'ws-fast']) await trial(0, arm)
} else {
  for (let block = 0; block < blocks; block++) for (const arm of order[block]!) await trial(block, arm)
}
