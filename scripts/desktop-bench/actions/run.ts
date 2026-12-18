import { computerAccount } from '../../../src/main/computer/auth'
import { streamResponse, DEFAULT_BASE_URL, ApiError } from '../../../src/main/agent/runtime/client'
import { type Call, type Task, tasks, fixture, tools, decode } from './fixture'
import { appendFileSync, writeFileSync } from 'node:fs'

const model = 'gpt-6.2-sol'
const output = import.meta.dir + '/run-' + Date.now() + '.jsonl'
const ms = (start: number) => Math.round(performance.now() - start)
let requests = 0
async function run() {
  const account = await computerAccount()
  if (!account.account()) throw Error()
  await account.token()
  writeFileSync(output, '', { flag: 'wx' })
  for (const [n, task] of tasks.entries()) {
    for (const array of [n % 2 === 1, n % 2 === 0]) await attempt(task, array)
  }

  async function attempt(task: Task, array: boolean) {
    const gui = fixture(task)
    const instructions = `Use this simulated desktop. Group predictable actions in one response using ${array ? 'one computer call with an ordered actions array' : 'multiple individual tool calls in order'}. Each response executes sequentially. Every intermediate action must include expect with the exact field focus AFTER that action, optionally its value. Omit expect on the last action. Missing or failed checks skip subsequent actions. End a batch before an unknown transition.
Type literal text into the focused field. Ctrl+A selects all its text, Tab advances focus in listed order, Enter submits. If a code appears, enter the displayed code and submit. Each input batch automatically returns a fresh screen. look_at_screen alone refreshes it. Only after seeing Saved with correct values, reply DONE. No commentary.`
    const input: unknown[] = [{
      role: 'user', content: 'Set these fields and submit: ' +
        JSON.stringify(Object.fromEntries(task.fields.map((k, i) => [k, task.values[i]]))) + '\nScreen: ' + gui.screen()
    }]
    const start = performance.now()
    for (let turn = 1; turn <= 4; turn++) {
      const body = {
        model, instructions, input, tools: tools(array), parallel_tool_calls: !array,
        reasoning: { effort: 'medium' }, include: ['reasoning.encrypted_content']
      }
      let sent = 0, first: number | undefined
      type Item = Call & { type: string, content?: { text: string }[] }
      let response: { output: Item[], model: string, service_tier: string, usage: { input_tokens: number, output_tokens: number } } | undefined
      if (++requests > 24) throw Error()
      for await (const event of streamResponse(body, {
        credentials: { kind: 'chatgpt', token: account.token }, baseURL: DEFAULT_BASE_URL, maxRetries: 0,
        clientApp: 'tomo/computer', signal: AbortSignal.timeout(45_000),
        onRequest: () => { sent = performance.now() }
      })) {
        if (event.type === 'response.output_text.delta' || event.type === 'response.function_call_arguments.delta') first ??= ms(sent)
        if (event.type === 'response.completed') response = event.response as typeof response
      }
      if (!response) throw Error()
      const latency = ms(sent)
      const calls = response.output.filter(i => i.type === 'function_call')
      const done = response.output.some(i => i.type === 'message' && i.content?.some(c => c.text.trim() === 'DONE'))
      input.push(...response.output)
      let actions: ReturnType<typeof decode> = []
      let invalid = false
      if (calls.length) {
        try { actions = decode(calls, array) } catch { invalid = true }
      }
      const statuses = gui.execute(actions)
      const look = !!calls.length && !invalid && !actions.length
      for (const [j, c] of calls.entries()) {
        const result = invalid ? 'Invalid batch, retry.' : look ? '' : array ? statuses.join(', ') : statuses[j] ?? 'skipped'
        input.push({ type: 'function_call_output', call_id: c.call_id, output: result + (j === calls.length - 1 ? '\nScreen: ' + gui.screen() : '') })
      }
      const record = {
        request: requests, task: task.title, variant: array ? 'array' : 'individual', turn, model,
        returnedModel: response.model, tier: response.service_tier, firstDeltaMs: first, latencyMs: latency, elapsedMs: ms(start),
        inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens,
        calls: calls.length, proposed: actions.map(a => a.kind === 'type_text' ? 'type_text' : a.combo), statuses,
        executed: statuses.length, invalid, look, saved: gui.saved(), done, success: gui.saved() && !calls.length && done
      }
      appendFileSync(output, JSON.stringify(record) + '\n')
      console.log(JSON.stringify(record))
      if (!calls.length) break
    }
  }
}
run().catch(e => {
  console.error(e instanceof ApiError ? [e.status, e.kind] : 'Account, fixture or stream unavailable', requests)
  process.exitCode = 1
})
