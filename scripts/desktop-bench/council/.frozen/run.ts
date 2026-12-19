import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { controls } from './controls'
import { trial, type Workflow } from './trial'
import type { Arm } from './arms'

const mode = process.argv[2] ?? 'offline'
if (mode !== 'offline' && mode !== 'live') throw Error('Choose offline or live.')
for (const key of ['OPENAI_API_KEY', 'ELEVENLABS_API_KEY', 'OPENAI_BASE_URL', 'TOMO_WS_RECONNECT_IDLE',
  'TOMO_PLAN_ACTION', 'TOMO_PLAN_REPLY', 'TOMO_STROKE_BATCH', 'TOMO_PLAN_PROMPT']) delete process.env[key]

const { fetch, WebSocket } = globalThis
const offline = () => { throw Error('Controls may not use the network.') }
Object.assign(globalThis, {fetch: offline, WebSocket: class { constructor() { offline() } }})
console.log(await controls(), 'scripted controls passed')
if (mode === 'live') {
  if (process.platform !== 'win32') throw Error('Use Windows Bun in WSL with redirected I/O.')
  const path = join(import.meta.dir, 'trials.jsonl')
  writeFileSync(path, '', { flag: 'wx' })
  Object.assign(globalThis, {fetch, WebSocket})
  const { computerAccount } = await import('../../../src/main/computer/auth')
  const account = await computerAccount().then(async current => {
    await current.token()
    return {token: () => current.token()} as Awaited<ReturnType<typeof computerAccount>>
  }).catch(() => null)
  if (!account) {
    console.log('Blocked. Existing session unavailable. No model trials.')
    process.exit(2)
  }

  const blocks: [Workflow, string][] = [
    ['drawing', 'ABC'], ['document', 'CBA'], ['document', 'BAC'],
    ['drawing', 'BCA'], ['drawing', 'CAB'], ['document', 'ACB']
  ]
  let id = 0
  for (const [workflow, order] of blocks) {
    for (const arm of order as Iterable<Arm>) {
      const result = await trial(arm, workflow, 'live', account)
      appendFileSync(path, JSON.stringify({id: ++id, ...result}) + '\n')
      console.log(id, workflow, arm, result.status, result.requests, result.verified)
    }
  }
}
