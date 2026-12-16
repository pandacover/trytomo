import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createSdkMcpServer, sessionFile, tool } from '../src/main/agent/runtime'
import { ComputerTrace } from '../src/main/computer/trace'
import { call, fakeApi, httpError, opts, run, text } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-initial-request-')
const canary = 'private-screen-canary'

test('first observation reaches only the first HTTP attempt and stays out of history and telemetry', async () => {
  const api = fakeApi(
    httpError(401, { type: 'authentication_error', code: 'invalid_api_key', message: 'Expired' }),
    call('mcp__browser__snapshot', {}),
    text('Done')
  )
  const trace = new ComputerTrace()
  const dir = tempDir()
  let credential = 'old'
  let reads = 0
  let snapshots = 0
  const browser = createSdkMcpServer({ name: 'browser', tools: [
    tool('snapshot', 'Snapshot', {}, async () => {
      snapshots++
      return { content: [{ type: 'text', text: 'Fresh explicit snapshot' }] }
    })
  ] })
  const messages = await run('Check the current tab', opts(api.fetch, {
    credentials: { kind: 'chatgpt', token: async () => credential, refresh: async () => credential = 'new' },
    persistSession: true, sessionId: 'pilot', sessionsDir: dir,
    computerTrace: trace, mcpServers: { browser },
    initialObservation: { source: 'browser', prepare: async () => ({
      read: async () => { reads++; return canary }
    }) }
  }))
  expect(messages.at(-1)).toMatchObject({ result: 'Done' })
  expect(api.requests).toHaveLength(3)
  expect(reads).toBe(1)
  expect(snapshots).toBe(1)
  expect(JSON.stringify(api.requests[0]!.body.input)).toContain(canary)
  expect(api.requests[0]!.body.instructions).not.toContain(canary)
  expect(api.requests[1]!.headers.get('authorization')).toBe('Bearer new')
  expect(JSON.stringify(api.requests.slice(1))).not.toContain(canary)
  expect(JSON.stringify(api.requests[2]!.body.input)).toContain('Fresh explicit snapshot')
  const session = readFileSync(sessionFile(dir, 'pilot'), 'utf8')
  expect(session).toContain('Check the current tab')
  expect(session).not.toContain(canary)
  const metrics = trace.finish()
  expect(metrics.initialRead).toMatchObject({ source: 'browser', result: 'included' })
  expect(JSON.stringify({ messages, metrics })).not.toContain(canary)
})

test('stale observation is discarded after credentials resolve and ordinary input is unchanged', async () => {
  const api = fakeApi(text('Done'))
  const trace = new ComputerTrace()
  let valid = true
  let discarded = 0
  const prepared = Promise.withResolvers<void>()
  const messages = await run('Check the current tab', opts(api.fetch, {
    credentials: { kind: 'chatgpt', token: async () => {
      await prepared.promise
      valid = false
      return 'test'
    } },
    computerTrace: trace,
    initialObservation: { source: 'browser', prepare: async () => {
      prepared.resolve()
      return { read: async () => valid ? canary : null, discard: () => { discarded++ } }
    } }
  }))
  expect(messages.at(-1)).toMatchObject({ result: 'Done' })
  expect(discarded).toBe(1)
  expect(api.requests).toHaveLength(1)
  expect(api.requests[0]!.body.input).toHaveLength(1)
  expect(api.requests[0]!.body.instructions).toBeUndefined()
  expect(JSON.stringify(api.requests)).not.toContain(canary)
  expect(trace.finish().initialRead?.result).toBe('stale')
})

test('a retry discards the selected visual reference and never journals or resends its pixels', async () => {
  const api = fakeApi(httpError(401, { type: 'authentication_error', code: 'invalid_api_key', message: 'Expired' }), text('Done'))
  const trace = new ComputerTrace()
  const dir = tempDir()
  let credential = 'old', dropped = 0
  const pixels = Buffer.from(canary).toString('base64')
  const messages = await run('Observe this window', opts(api.fetch, {
    credentials: { kind: 'chatgpt', token: async () => credential, refresh: async () => credential = 'new' },
    persistSession: true, sessionId: 'visual', sessionsDir: dir, computerTrace: trace,
    initialObservation: { source: 'computer', prepare: async () => ({
      read: async () => ({ text: 'Local window', image: { data: pixels, mime: 'image/jpeg' }, discard: () => { dropped++ } })
    }) }
  }))
  expect(dropped).toBe(1)
  expect(api.requests).toHaveLength(2)
  expect(JSON.stringify(api.requests[0]!.body.input)).toContain(pixels)
  expect(JSON.stringify({ request: api.requests[1], messages, trace: trace.finish() })).not.toContain(pixels)
  expect(readFileSync(sessionFile(dir, 'visual'), 'utf8')).not.toContain(pixels)
})
