import { expect } from 'bun:test'
import { runComputer, type ComputerRequest } from '../src/main/computer/run'
import { call, fakeApi, text, type Req } from './fakeResponses'

// Each compiled provider switches to the other window of the same application
// after the second inspection. The second write must fail even when the expected value still matches.
export async function fieldWorkflow(
  open: ComputerRequest['open'], sessionsDir: string,
  point: { x: number, y: number }, target: { application: string, window: string, name: string }
) {
  const replace = (text: string) => ({ body }: Req) =>
    call('mcp__computer__write_field', { token: JSON.parse(body.input.at(-1).output).token, text })
  const api = fakeApi(
    call('mcp__computer__look_at_screen', {}),
    call('mcp__computer__inspect_field_at', { ...point, window: target.window, expected_value: '' }),
    replace('Café'),
    call('mcp__computer__inspect_field', { ...target, expected_value: 'Café' }),
    replace('Unwanted'),
    text('Stopped after the window changed.')
  )
  await runComputer({
    instruction: 'Edit the search field.', auth: { kind: 'apiKey', key: 'fixture' },
    sessionsDir, fetch: api.fetch, signal: new AbortController().signal,
    permissions: { input: true, screenshots: true }, open
  })
  const outputs = api.requests.slice(1).map(r => r.body.input.at(-1).output)
  expect(outputs.slice(1).map(o => JSON.parse(typeof o === 'string' ? o : o[0].text).status))
    .toEqual(['ready', 'written', 'ready', 'stale'])
  expect(JSON.stringify(api.requests)).not.toMatch(/Café|Unwanted|Private/)

  // Simulate opening Find without a focus baseline. The compiled resolver
  // handles both field operations and a fresh, independent comparison.
  const desktop = await open(() => {})
  const shortcut = desktop.platform === 'windows' ? 'Ctrl+F' : 'Cmd+F'
  const local = fakeApi(
    call('mcp__computer__look_at_screen', {}),
    call('mcp__computer__computer', { actions: [
      { kind: 'press_keys', combo: shortcut, expect: { mode: 'same', application: target.application, focus: target.name } },
      { kind: 'fill_field', ...target, expected_value: '', text: 'Café' }
    ] }),
    call('mcp__computer__inspect_field', { ...target, expected_value: 'Café' }),
    text('Verified the search text.')
  )
  const operations: string[] = []
  await runComputer({
    instruction: 'Open Find and enter the query.', auth: { kind: 'apiKey', key: 'fixture' },
    sessionsDir, fetch: local.fetch, signal: new AbortController().signal,
    permissions: { input: true, screenshots: true }, onAction: kind => operations.push(kind),
    open: async () => ({
      ...desktop,
      async perform(action, signal) {
        if (action.kind === 'look_at_screen') return desktop.perform(action, signal)
        expect(action.kind).toBe('press_keys')
      },
      async waitForUpdate() {},
      async verify() {
        return { verified: false, outcome: 'unknown', reason: 'unavailable', stage: 'baseline_window', detail: 'missing' }
      }
    })
  })
  expect(operations).toEqual(['look_at_screen', 'press_keys', 'inspect_field', 'write_field', 'look_at_screen', 'inspect_field'])
  const receipt = local.requests[2]!.body.input.at(-1).output
  expect(receipt[0].text).toContain('Verification unknown')
  expect(receipt[1].text).toContain('"status":"written"')
  expect(JSON.parse(local.requests[3]!.body.input.at(-1).output).status).toBe('ready')
  expect(JSON.stringify(local.requests)).not.toMatch(/Café|Private/)
}
