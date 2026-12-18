import { expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { inProcess } from '../src/main/agent/module'
import type { Desktop } from '../src/main/computer/desktop'
import { computerTools, type DesktopOperation, type ExecutionChecks } from '../src/main/computer/tools'

const fill = {
  kind: 'fill_field', application: 'Editor', window: 'Private note', name: 'Find',
  expected_value: '', text: 'Private query'
}
const frame = { width: 80, height: 60, mimeType: 'image/png', data: 'YWJj' } as const

function fixture() {
  const controller = new AbortController()
  const permissions = { input: true, screenshots: true }
  const progress: string[] = []
  const sent: DesktopOperation[] = []
  const desktop: Desktop = {
    platform: 'windows',
    async perform(action) {
      sent.push(action.kind)
      if (action.kind === 'look_at_screen') return frame
    },
    async field(request) {
      sent.push(request.kind)
      return { status: request.kind === 'write_field' ? 'written' : 'ready' }
    },
    async verify() {
      return { verified: true, outcome: 'confirmed', reason: 'matched', sameWindow: true, enabled: true,
        hasKeyboardFocus: true, password: false, focus: 'match' }
    },
    async close() {}
  }
  const checks: ExecutionChecks = {
    initialFrame: frame,
    checkAccess() {},
    record(kind, outcome) { progress.push(`${kind} ${outcome}`) }
  }
  async function run(actions: object[], report = (_kind: DesktopOperation) => {}) {
    const { signal } = controller
    const tools = computerTools(desktop, permissions, report, undefined, checks)({
      signal, sessionId: 'test', messageId: 'test', async step() {}, async attach() {}
    })
    const server = inProcess(tools)
    const client = new Client({ name: 'test', version: '1' })
    const [ours, theirs] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(theirs)
      await client.connect(ours)
      const name = actions.length ? 'computer' : 'look_at_screen'
      const args = actions.length ? { actions } : {}
      const gate = await tools.canUseTool!(`mcp__computer__${name}`, args, signal)
      expect(gate?.behavior).toBe('allow')
      return await client.callTool({ name, arguments: args })
    } finally {
      await client.close()
      await server.close()
    }
  }
  return { controller, checks, permissions, progress, sent, desktop, run }
}

test('a supplied frame supports the first click and a target change inside fill prevents the write', async () => {
  const f = fixture()
  let changed = false
  f.checks.checkAccess = () => {
    if (changed) throw new Error('Private target')
  }
  const result = await f.run([{ kind: 'click', x: 10, y: 5, expect: { focus: 'Find' } }, fill], kind => {
    if (kind === 'write_field') changed = true
  })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).not.toContain('Private')
  expect(f.sent).toEqual(['click', 'inspect_field'])
  expect(f.progress).toEqual(['click dispatched', 'click confirmed', 'inspect_field ready'])
})

test('an interrupted write keeps the pending dispatch even if the provider returns success', async () => {
  const f = fixture()
  const field = f.desktop.field!
  f.desktop.field = async (request, signal) => {
    const result = await field(request, signal)
    if (request.kind === 'write_field') f.controller.abort()
    return result
  }
  await f.run([fill])
  expect(f.sent).toEqual(['inspect_field', 'write_field'])
  expect(f.progress).toEqual(['inspect_field ready', 'write_field dispatched'])
})

test('a target change during verification invalidates the proof and the queued input', async () => {
  const f = fixture()
  const verify = f.desktop.verify!
  let changed = false
  f.desktop.verify = async (...args) => {
    changed = true
    return verify(...args)
  }
  f.checks.checkAccess = () => {
    if (changed) f.controller.abort()
  }
  await f.run([{ kind: 'press_keys', combo: 'Tab', expect: { focus: 'Find' } }, { kind: 'type_text', text: 'Private' }])
  expect(f.sent).toEqual(['press_keys'])
  expect(f.progress).toEqual(['press_keys dispatched'])
})

test('permission changes inside a report callback prevent both input and observation', async () => {
  for (const actions of [[], [{ kind: 'type_text', text: 'Private' }], [fill]]) {
    const f = fixture()
    await f.run(actions, () => {
      f.permissions.input = f.permissions.screenshots = false
    })
    expect(f.sent).toEqual([])
    expect(f.progress).toEqual([])
  }
})

test('a screenshot is withheld when observation access is revoked during capture', async () => {
  const f = fixture()
  f.desktop.perform = async () => {
    f.permissions.screenshots = false
    return frame
  }
  const result = await f.run([])
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).not.toContain(frame.data)
})

test('a stale target blocks observation or withholds a late result, including inside fill', async () => {
  for (const actions of [[], [fill]]) {
    for (const staleAtStart of [true, false]) {
      const f = fixture()
      f.checks.checkAccess = () => {
        if (staleAtStart || f.sent.length) throw new Error('Private target')
      }
      const result = await f.run(actions)
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result)).not.toContain('Private')
      expect(JSON.stringify(result)).not.toContain(frame.data)
      expect(f.sent).toEqual(staleAtStart ? [] : [actions.length ? 'inspect_field' : 'look_at_screen'])
      expect(f.progress).toEqual([])
    }
  }
})
