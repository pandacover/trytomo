// Scripted replies for the desktop smoke test. Only the final prompt blocks until stopped.
import { fakeQuery, type Script } from '../fakeQuery'

let n = 0
const script: Script = async function* (t) {
  const prompt = t.call.prompt.map((p) => p.text).join('\n')
  if (prompt.includes('Pause here')) {
    yield* t.text('Checking the draft.\nStill checking.\n')
    await t.wait(new Promise(() => {}))
    return
  }
  const system = (t.call.options.systemPrompt as { prompt: string }).prompt
  yield* t.text(`Contribution ${++n}.\n`, 'Review the button label at narrow widths.')
  if (n === 2) yield* t.text('\nAsk **@Tomo**. Keep `@Tomo` and [@Tomo](https://example.org) literal.')
  if (system.includes('<turn>')) yield* t.text('\n<turn>next</turn>')
  yield t.result()
}

export const { query } = fakeQuery(script)
