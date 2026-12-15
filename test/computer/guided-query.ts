// Recreate the worker omitting a user's handover and the primary attempting to
// restart a walkthrough. Only test doubles see desktop input.
import { fakeQuery, type Script } from '../fakeQuery'

const script: Script = async function* (t) {
  const prompt = t.call.prompt.at(-1)?.text ?? ''
  if (t.call.options.persistSession === false) yield* t.text('Cat')
  else if (prompt.includes('kind="report"')) {
    const thread = /job_id="([^"]+)"/.exec(prompt)?.[1]
    const retry = yield* t.tool('mcp__team__message', { thread, text: 'Resume the walkthrough.' })
    const protectedJob = retry.result?.content.some((b) => b.text?.includes('already finished or was stopped'))
    const switched = prompt.includes('user_switched_to="do"')
    const stopped = prompt.includes('stopped="true"')
    yield* t.text(protectedJob && switched ? 'Your cat is ready.' : protectedJob && stopped ? 'Lesson stopped.' : 'Unexpected restart.')
  } else if (prompt.includes('kind="task"')) {
    yield* t.tool('mcp__computer__look_at_screen')
    yield* t.tool('mcp__computer__teach_step', { step: 1, total: 3, instruction: 'Press Alt+Tab to switch to the whiteboard.' })
    yield* t.tool('mcp__computer__teach_step', { step: 2, total: 3, instruction: 'Click the oval tool.', x: 320, y: 50 })
    yield* t.tool('mcp__computer__click', { x: 300, y: 200 })
    yield* t.text('I drew a cat.')
  } else if (prompt.startsWith('[mode: teach]')) {
    yield* t.tool('mcp__team__start_job', { bot: 'yourself', title: 'Draw a cat', task: 'Guide the user through drawing a cat.' })
    yield* t.text('Follow the steps on screen.')
  } else yield* t.text('Unexpected turn.')
  yield t.result()
}

export const { query } = fakeQuery(script)
