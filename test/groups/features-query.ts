// Covers the group features with the real agent and a fake desktop. No external calls.
import { fakeQuery, type Script } from '../fakeQuery'

const script: Script = async function* (t) {
  const { options, prompt } = t.call
  const system = (options.systemPrompt as { prompt: string }).prompt
  const input = prompt.map((p) => p.text).join('\n')
  if (system.includes('reusable skill')) {
    yield* t.text(JSON.stringify({ name: 'Review a page', when: 'Review a site',
      steps: input.includes('Existing skill to revise') ? '1. Check contrast again.' : '1. Check the reading order.' }))
  } else if (system.includes('Suggest up to three')) {
    yield* t.text(JSON.stringify({ notes: ['The launch page should use large headings.'] }))
  } else if (options.mcpServers?.computer && input.includes('Guide me')) {
    yield* t.tool('mcp__computer__look_at_screen')
    yield* t.tool('mcp__computer__teach_step', { instruction: 'Click Display', step: 1, total: 1, x: 300, y: 200 })
    yield* t.text('Finished the lesson.')
  } else if (system.includes('Check the reading order.')) {
    yield* t.text('Read the introduction before the links.')
  } else if (input.includes('A warm palette') && input.includes('Prefers plain language')) {
    yield* t.text('Use large headings with a warm paper background. Keep each paragraph short and use everyday words.')
  } else {
    yield* t.text('A short reply.')
  }
  yield t.result()
}
export const { query } = fakeQuery(script)
