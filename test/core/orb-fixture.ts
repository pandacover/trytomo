// Scripted Responses and desktop for orb.mjs. Only the real Core can release the
// background report by cancelling the corrected edit. No timers order the actions.
import { fakeQuery } from '../fakeQuery'
import { platform as base } from '../computer/e2e-platform'
import type { Platform } from '../../src/main/computer/platform/types'
export { capture } from '../computer/e2e-platform'

const fields = ['City', 'Notes'].map((name, index) => ({
  id: index + 1, name, value: '', type: 'Edit', x: 180, y: 180 + index * 60, width: 200, height: 40
}))
export const platform: Platform = {
  ...base,
  uiTree: async () => ({ window: await base.foreground(), elements: fields.map(field => ({ ...field })) }),
  elementState: async id => fields.find(f => f.id === id) ?? null,
  setValue: async (id, value) => {
    const field = fields.find(f => f.id === id)!
    field.value = value
    console.log('[orb-edit]', field.name, value)
    return 'set'
  }
}

const started = Promise.withResolvers<void>()
const stopped = Promise.withResolvers<void>()
export const { query } = fakeQuery(async function* (t) {
  const text = t.call.prompt.map(part => part.text).join('\n')
  if (text.includes('Draft a report')) {
    yield* t.text('Drafting. ')
    await t.wait(started.promise)
    yield* t.text('Reviewed. ')
    await t.wait(stopped.promise)
    yield* t.text('Report ready.')
  } else if (text.includes('capital of Portugal')) {
    yield* t.text('Lisbon.')
  } else if (text.includes('Wait for Stop')) {
    yield* t.text('Waiting.')
    await t.wait(new Promise(() => {}))
  } else if (text.includes('Fill City')) {
    if (!t.call.prompt.some(part => part.type === 'image')) throw new Error('Missing Point image')
    const corrected = text.includes('Lyon')
    const value = corrected ? 'Lyon' : 'Paris'
    yield* t.tool('mcp__computer__ui_elements')
    const edit = yield* t.tool('mcp__computer__type_text', {
      element: 1, text: value, expect: { element: 1, value }, screenshot: false
    })
    const result = edit.result?.content.map(part => part.text).join(' ')
    if (!result?.includes('Local check: verified')) throw new Error('Edit failed verification: ' + (result ?? edit.permission.behavior))
    yield* t.text(value + ' verified.')
    started.resolve()
    if (corrected) {
      t.call.options.abortController!.signal.addEventListener('abort', () => stopped.resolve(), { once: true })
      const decision = yield* t.tool('mcp__computer__ask_approval', {
        action: 'Overwrite shared Notes?', detail: 'Replace the current text with “unexpected”.'
      })
      if (decision.result?.content.some(part => part.text?.startsWith('Approved.')))
        yield* t.tool('mcp__computer__type_text', { element: 2, text: 'unexpected' })
    } else {
      // Hold the first plan until the user corrects it.
      await t.wait(new Promise(() => {}))
    }
  } else throw new Error('Unexpected model request')
  yield t.result()
})
