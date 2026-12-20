import assert from 'node:assert/strict'
import { createComputerTask, runComputer, type ComputerTaskRequest } from '../../../src/main/computer/run'
import { calls, fakeApi, text } from '../../../test/fakeResponses'
import { document } from '../council/document'
import { sample } from './observe'

// Same two inputs and intermediate focus check, using the contract of each
// mode. WINTER leaves the evolving fixture's AUTUMN correction inactive.
export async function keyboard(strict: boolean, mode: 'ordinary' | 'minimal' | 'planned' | 'combined') {
  const instruction = 'Change the selected TITLE to WINTER. Verify and reply DONE.'
  const { desktop } = document({ guide: assert.fail, takeover: assert.fail, visible() {} })
  const events: string[] = []
  const perform = desktop.perform
  desktop.perform = async (action, ...rest) => {
    events.push(action.kind)
    return perform(action, ...rest)
  }
  const combined = mode === 'combined'
  const expect = { mode: 'same', focus: 'TITLE', selected: true,
    ...(strict && { application: null, window: null, value: null, role: null, editable: null, focused: null, enabled: null }) }
  const batch = { actions: [
    { kind: 'press_keys', combo: 'Ctrl+A', expect },
    { kind: 'type_text', text: 'WINTER', ...(strict && { expect: null }) }
  ], ...(strict && combined && { independent_strokes: null }) }
  const input = { name: 'mcp__computer__computer', id: 'edit', args: strict && mode === 'minimal' ? { batch } : batch }
  const plan = (version: number) => ({
    name: 'mcp__plan__update_plan', id: 'plan' + version, args: {
      version, steps: [{ id: 'edit', goal: 'Edit title', status: version ? 'done' : 'pending', ...(strict && { dependsOn: null }) }],
      ...(combined && (version ? { reply: 'DONE', ...(strict && { computer: null }) } : { computer: batch, ...(strict && { reply: null }) }))
    }
  })
  const api = combined ? fakeApi(calls([plan(0)]), calls([plan(1)]))
    : mode === 'ordinary' ? fakeApi(calls([{ id: 'view', name: 'mcp__computer__look_at_screen' }]), calls([input]), text('DONE'))
    : mode === 'planned' ? fakeApi(calls([plan(0), input]), calls([plan(1)]), text('DONE'))
    : fakeApi(calls([input]), text('DONE'))
  let reply = ''
  const request: ComputerTaskRequest = {
    auth: { kind: 'apiKey', key: 'fixture' }, sessionsDir: '', fetch: api.fetch,
    permissions: { screenshots: true, input: true }, signal: AbortSignal.timeout(5000),
    checkTarget: target => target === desktop, open: async () => desktop, onText: delta => { reply += delta }
  }
  const { stats, observe } = sample(strict)
  observe(request, [])
  if (mode === 'ordinary') await runComputer({ ...request, instruction })
  else {
    const task = createComputerTask(instruction, {
      desktopMode: mode === 'minimal' ? 'minimal' : 'planned', planAction: combined, planReply: combined, strokeBatch: combined
    })
    const state = await task.start(request)
    assert.equal(state.status, 'returned')
    if (mode !== 'minimal') assert.equal(state.plan?.steps[0]?.status, 'done')
  }
  assert.equal(reply, 'DONE')
  assert.deepEqual(events, ['look_at_screen', 'press_keys', 'type_text', 'look_at_screen'])
  assert((await desktop.verify!({ focus: 'TITLE', value: 'WINTER' }, request.signal)).verified)
  assert.equal(stats.valid.length, mode === 'planned' ? 3 : mode === 'minimal' ? 1 : 2)
  assert(stats.valid.every(Boolean))
  return { mode, requests: api.requests.length, verified: true, ...stats }
}
