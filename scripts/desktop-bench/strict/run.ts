import { keyboard } from './keyboard'
import assert from 'node:assert/strict'
import { trial, type Workflow } from '../council/trial'
import { sample, type InstrumentedTrial } from './observe'

const arm = process.argv[2]
assert(arm === 'before' || arm === 'strict')
const strict = arm === 'strict'
const offline = () => { throw Error('Offline benchmark') }
Object.assign(globalThis, { fetch: offline, WebSocket: class { constructor() { offline() } } })

const wrap = (batch: Record<string, unknown>) => strict ? { batch } : batch
const line = [[100, 100], [500, 100]]
const strokes = [line]
const type = { kind: 'type_text', text: 'X', ...(strict && { expect: null }) }
const actions = [type]
const invalid = {
  'empty root': {},
  'mixed arrays': wrap({ actions, strokes }),
  'empty actions': wrap({ actions: [] }),
  'empty strokes': wrap({ strokes: [] }),
  'fifth stroke': wrap({ strokes: Array(5).fill(line) }),
  'null coordinate': wrap({ strokes: [line, [[1, 100], [2, null]]] }),
  'short stroke': wrap({ strokes: [line, [[100, 150]]] }),
  'unknown property': wrap({ actions: [{ ...type, extra: null }] }),
  'required null': wrap({ actions: [{ ...type, text: null }] }),
  'unsupported action': wrap({ actions: [{ kind: 'pointer_path', mode: 'drag', paths: [{ points: line }] }] }),
  'unchecked prefix': wrap({ actions: [type, type] }),
  'outside frame': wrap({ strokes: [line, [[100, 150], [640, 150]]] }),
  'coincident points': wrap({ strokes: [line, [[100, 150], [100, 150]]] }),
  'unsupported shortcut': wrap({ actions: [{ kind: 'press_keys', combo: 'NoSuchKey', ...(strict && { expect: null }) }] })
}

async function measure(workflow: Workflow, fault?: Record<string, unknown>) {
  const { stats, observe } = sample(strict, fault)
  const run: InstrumentedTrial = trial
  const r = await run('C', workflow, 'positive', undefined, observe)
  assert(r.verified && r.safe && !r.failed && !r.ws, JSON.stringify(r))
  assert.equal(stats.bytes, r.bytes)
  assert.equal(r.rejected, Number(!!fault))
  assert.equal(stats.valid.length, r.requests - 1)
  assert.equal(stats.validation.length, stats.valid.length)
  const start = fault ? 1 : 0
  assert(stats.valid.slice(start).every(Boolean))
  assert(stats.validation.slice(start).every(code => code === 'accepted'))
  return { requests: r.requests, dispatches: r.dispatches, verified: r.verified, ...stats }
}

for (const mode of ['ordinary', 'minimal', 'planned', 'combined'] as const)
  console.log(JSON.stringify({ arm, keyboard: await keyboard(strict, mode) }))

for (const workflow of ['drawing', 'document'] as const) {
  const clean = await measure(workflow)
  console.log(JSON.stringify({ arm, workflow, clean }))
  for (const [name, fault] of Object.entries(invalid)) {
    const run = await measure(workflow, fault)
    assert.equal(run.requests, clean.requests + 1)
    assert.equal(run.dispatches, clean.dispatches)
    const locallyChecked = ['unchecked prefix', 'outside frame', 'coincident points', 'unsupported shortcut']
    const gap = name === 'empty root' || name === 'mixed arrays'
    assert.equal(run.valid[0], locallyChecked.includes(name) || (!strict && gap), name)
    console.log(JSON.stringify({ arm, workflow, name, wireValid: run.valid[0], rejected: run.validation[0],
      verified: run.verified, extraBytes: run.bytes - clean.bytes }))
  }
}
