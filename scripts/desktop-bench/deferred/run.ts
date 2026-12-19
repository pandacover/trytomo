import { appendFileSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { trial, type Policy, type Scenario } from './trial'
import assert from 'node:assert/strict'

const mode = process.argv[2] ?? 'check'
for (const key of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'TOMO_WS_RECONNECT_IDLE', 'ELEVENLABS_API_KEY']) delete process.env[key]
const clean = ['check', 'clean', 'replay-clean'].includes(mode)
const factory = clean ? await (await import('./overlay')).cleanFactory() : undefined
const saved = { fetch, WebSocket }
function offline(): never { throw Error('Network forbidden in scripted test') }
Object.assign(globalThis, { fetch: offline, WebSocket: class { constructor() { offline() } } })
const profiles: number[][] = []
for (const line of readFileSync(join(import.meta.dir, '../../latency-bench/results.jsonl'), 'utf8').trim().split('\n')) {
  const row = JSON.parse(line)
  if (row.arm === 'terra') (profiles[row.block] ??= [])[row.step] = row.ms
}
const policies: Policy[] = ['current', 'defer']
for (const s of ['correct', 'append', 'burst'] as const) for (const p of policies) {
  const r = await trial(s, p, [1800], 0.07, 100, factory)
  assert.equal(r.failures, clean || p === 'current' ? 0 : r.arrivals.length)
  assert.ok(r.verified, JSON.stringify(r))
  assert.equal(r.requests, s === 'burst' ? 5 : 3)
  assert.equal(r.discards, p === 'defer' ? 0 : r.arrivals.length)
  assert.equal(r.captures, r.requests)
  assert.deepEqual(r.edits.map(e => e.state), p === 'current' ? [{ append: 'AB', correct: 'B', burst: 'ABCD' }[s]] :
    s === 'burst' ? ['A', 'AB', 'ABC', 'ABCD'] : s === 'correct' ? ['A', '', 'B'] : ['A', 'AB'])
}
console.log('Six scripted checks passed')
if (mode === 'check') process.exit(0)
if (!['live', 'replay', 'clean', 'replay-clean'].includes(mode)) throw Error('Unknown benchmark')
const live = mode === 'live' || mode === 'clean'
const destination = process.argv[3] ?? import.meta.dir
const path = join(destination, mode + '.jsonl')
if (existsSync(path)) throw Error('Results already exist. Choose a fresh output directory.')
if (live) Object.assign(globalThis, saved)
const account = live ? await (async () => {
  assert.equal(process.platform, 'win32')
  const { computerAccount } = await import('../../../src/main/computer/auth')
  const existing = await computerAccount()
  await existing.token()
  return { token: () => existing.token() } as typeof existing
})().catch(() => null) : null
if (live && !account) { console.log('No session available'); process.exit(2) }
writeFileSync(path, '', { flag: 'wx' })
const order: Scenario[] = live ? ['correct', 'append', 'correct', 'append', 'correct', 'correct', 'append', 'correct', 'append', 'correct'] :
  ['correct', 'append', 'burst', 'correct', 'burst', 'append', 'correct', 'append', 'burst', 'correct', 'burst', 'append']
const count = { correct: 0, append: 0, burst: 0 }
for (const scenario of order) {
  const pair = ++count[scenario]
  const first = (pair + (scenario === 'append' ? 1 : 0)) % 2
  for (const policy of [policies[first]!, policies[1 - first]!]) {
    const row = await trial(scenario, policy, account ?? profiles[pair - 1]!, 1, 100, factory)
    appendFileSync(path, JSON.stringify({ pair, ...row }) + '\n')
    console.log(scenario, pair, policy, row.status, row.verified, row.requests, row.first, row.exact, row.end)
    if (row.status === 'provider-error' || row.status === 'timeout' || row.status === 'request-cap') process.exit(3)
  }
}
