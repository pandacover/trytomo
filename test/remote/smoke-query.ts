// CHAT_V2_FAKE_QUERY for the remote-access smoke test: answers "Echo: <message>" in a few streamed lines.
import { fakeQuery, type Script } from '../fakeQuery'

const script: Script = async function* (t) {
  if (t.call.options.persistSession === false) {
    yield* t.text('Remote test')
    yield t.result()
    return
  }
  const said = t.call.prompt.at(-1)?.text ?? ''
  const images = t.call.prompt.filter((b) => b.type === 'image').length
  yield* t.text('Echo: ', said.slice(0, 80), images ? `\n\nImages: ${images}` : '', '\n\nSecond line.')
  yield t.result()
}

export const { query } = fakeQuery(script)
