import { afterEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeAgent } from '../src/main/agent/driver'
import type { ToolModuleFactory } from '../src/main/agent/module'
import { createSdkMcpServer, query } from '../src/main/agent/runtime'
import { liveRun } from '../src/main/computer/trace'
import { fakeApi, text } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('initial-driver-')
const keys = ['TOMO_INITIAL_OBSERVATION', 'TOMO_COMPUTER_TRACE'] as const
const saved = keys.map(key => [key, process.env[key]] as const)
afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

const browserTask = 'Fill the open web form.'
for (const [label, task, source] of [
  ['browser', browserTask, 'browser'],
  ['desktop', 'Inspect my screen.', 'computer'],
  ['disabled', browserTask, null],
  ['external browser', browserTask, null],
  ['mixed surfaces', 'Inspect this page and the active window.', null],
  ['nonvisual', 'What is 21 plus 34?', null],
  ['missing current task', undefined, null]
] as const) test('driver selects the initial observation provider for ' + label, async () => {
  if (label === 'disabled') delete process.env.TOMO_INITIAL_OBSERVATION
  else process.env.TOMO_INITIAL_OBSERVATION = '1'
  process.env.TOMO_COMPUTER_TRACE = 'form'
  const dir = tempDir()
  const api = fakeApi(text('Done'))
  const agent = makeAgent({
    cwd: dir, sessionsDir: join(dir, 'sessions'), clientApp: 'test', chatgptToken: async () => 'login',
    query, fetch: api.fetch, baseURL: 'http://fake.test/v1'
  })
  const prepared: string[] = []
  const provider = (name: string): ToolModuleFactory => () => ({
    name, instructions: '', external: name === 'browser' && label === 'external browser',
    server: createSdkMcpServer({ name, tools: [] }),
    initialObservation: async () => {
      prepared.push(name)
      return { read: async () => 'private-canary-' + name }
    }
  })
  await agent.reply({
    sessionId: 'worker', messageId: 'message', model: 'gpt-6.3-astra', effort: 'high',
    instructions: '', profile: '', auth: { kind: 'login' }, initialTask: task,
    session: { id: 'worker', resume: null, persist: false, baseCost: 0 },
    // Prior visual context must never choose a surface for this turn.
    prompt: [{ type: 'text', text: 'Previous task: Inspect my screen. ' + (task ?? '') }],
    modules: [provider('computer'), provider('browser')]
  }, { text() {}, step: async () => {}, attach: async () => {}, checkpoint() {} }, new AbortController().signal)

  expect(prepared).toEqual(source ? [source] : [])
  expect(api.requests).toHaveLength(1)
  const input = JSON.stringify(api.requests[0]!.body.input)
  if (source) expect(input).toContain('private-canary-' + source)
  else expect(input).not.toContain('private-canary-')
  const file = readFileSync(join(dir, 'computer-traces.jsonl'), 'utf8')
  expect(file).not.toContain('private-canary-')
  const row = liveRun.parse(JSON.parse(file))
  if (source) expect(row.initialRead).toMatchObject({ source, result: 'included' })
  else expect(row.initialRead).toBeUndefined()
})
