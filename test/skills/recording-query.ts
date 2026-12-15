import { fakeQuery, type Script } from '../fakeQuery'

// Only return a usable draft when the completed reply made it into the transcript.
const script: Script = async function* (t) {
  const system = (t.call.options.systemPrompt as { prompt: string }).prompt
  const input = t.call.prompt.map((p) => p.text).join('\n')
  if (system.includes('reusable skill')) {
    const steps = input.includes('Check the room capacity.') ? '1. Check the room capacity.' : ''
    yield* t.text(JSON.stringify({ name: 'Find a room', when: 'Booking a room', steps }))
  } else {
    yield* t.text('Open the calendar.\n')
    await t.wait(new Promise((resolve) => setTimeout(resolve, 900)))
    yield* t.text('Check the room capacity.')
  }
  yield t.result()
}
export const { query } = fakeQuery(script)
