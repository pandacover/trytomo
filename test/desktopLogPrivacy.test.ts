import { afterEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { sessionFile } from '../src/main/agent/runtime'
import { readTranscript } from '../src/main/logExport'
import { disposeAll, harness } from './computer/fakes'
import { call, fakeApi, opts, run, text, toolResults } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('desktop-log-privacy-')
afterEach(disposeAll)

test('desktop typing and verification use the original text without logging or replaying it', async () => {
  const draft = 'Synthetic draft 735901'
  const other = 'Other private value 517304'
  let value = ''
  const h = await harness({
    type: async t => { value += t },
    focused: async () => ({ id: '3', type: 'Edit', name: 'Message', value }),
    keys: async () => { value = other }
  })
  const activity: unknown[] = []
  const mod = h.cu.module({
    sessionId: 's', messageId: 'm', signal: new AbortController().signal,
    step: async step => void activity.push(step), attach: async () => {}
  }, { mode: h.mode })
  const api = fakeApi(
    call('mcp__computer__type_text', { text: draft, expect: { focus: 'Message', value: draft } }),
    call('mcp__computer__press_keys', { combo: 'tab', expect: { value: other } }),
    text('Done')
  )
  const sessionsDir = tempDir()
  try {
    const messages = await run('Fill the field', opts(api.fetch, {
      persistSession: true, sessionsDir, sessionId: 's', mcpServers: { computer: mod.server },
      hooks: { PostToolUse: [{ hooks: [async hook => { activity.push(hook); return {} }] }] }
    }))
    const results = toolResults(messages)
    expect(results).toHaveLength(2)
    for (const result of results) expect(JSON.stringify(result)).toContain('Local check: verified')
    const journal = readFileSync(sessionFile(sessionsDir, 's'), 'utf8')
    expect(journal).toContain('[text hidden]')
    expect(journal).toContain('Message')
    const resumed = fakeApi(text('Ready'))
    await run('Continue', opts(resumed.fetch, { persistSession: true, sessionsDir, resume: 's' }))
    expect(JSON.stringify(resumed.requests[0]?.body.input)).toContain('[text hidden]')
    const diagnostic = JSON.stringify([activity, messages, api.requests, resumed.requests, journal, [...readTranscript(journal).calls.values()]])
    for (const value of [draft, other]) expect(diagnostic).not.toContain(value)
  } finally {
    await mod.end?.()
  }
})
