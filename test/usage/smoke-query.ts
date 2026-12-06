// CHAT_V2_FAKE_QUERY for smoke.mjs (bundled to CommonJS): a scripted model on a ChatGPT plan. In
// Tomo's chat, "Write …" is work Tomo hands itself with start_job; in its own thread on that job, a
// message with "limit" in it runs into the plan's usage limit (a rate_limit error, as the runtime
// reports one), and its continuation finishes.
import { fakeQuery, type Script } from '../fakeQuery'

const systemOf = (o: { systemPrompt?: unknown }) => (o.systemPrompt as { prompt?: string } | undefined)?.prompt ?? ''

const script: Script = async function* (t) {
  if (t.call.options.persistSession === false) {
    yield* t.text('Usage test')
    yield t.result()
    return
  }
  if (systemOf(t.call.options).includes('this is your one continuous chat with the user') && /^Write /.test(t.call.prompt.at(-1)?.text ?? '')) {
    yield* t.tool('mcp__team__start_job', { bot: 'yourself', task: 'Please hit the limit while writing it up at length.', title: 'Long write-up' })
    yield* t.text("I'm on it.")
    yield t.result({ cost: 0.002 })
    return
  }
  const prompt = t.call.prompt.map((b) => b.text ?? '').join('\n')
  const continuing = /continue/i.test(t.call.prompt.at(-1)?.text ?? '')
  if (prompt.includes('limit') && !continuing) {
    yield* t.text('Part one.\n')
    yield* t.apiError('rate_limit', "You've hit your limit")
    return
  }
  yield* t.text(continuing ? 'Part two.' : 'Hello.')
  yield t.result({ cost: 0.012 })
}

export const { query } = fakeQuery(script)
