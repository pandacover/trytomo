import assert from 'node:assert/strict'
import type { Workflow } from '../council/trial'
import type { InstrumentedTrial } from './observe'

// An authorized caller can supply the two prepared runners and a model source.
// This file has no account lookup, persistence or live command-line entry point.
export async function* pairs(before: InstrumentedTrial, strict: InstrumentedTrial,
  account?: Parameters<InstrumentedTrial>[3]) {
  const workflows: Workflow[] = ['drawing', 'document']
  for (let round = 1; round <= 4; round++) {
    for (const workflow of round % 2 ? workflows : workflows.toReversed()) {
      const beforeFirst = (workflow === 'drawing') === (round % 2 === 1)
      const order = beforeFirst ? [before, strict] : [strict, before]
      for (const run of order) {
        let proposals = 0, evaluated = 0
        const result = await run('C', workflow, account ? 'live' : 'positive', account, request => {
          const log = request.diagnostics!
          const record = log.record
          log.record = e => {
            if (e.event === 'model.response')
              proposals += e.calls.filter(c => c.name === 'mcp__computer__computer').length
            if (e.event === 'computer.validation') evaluated++
            record(e)
          }
        })
        yield { round, revision: run === before ? 'before' : 'strict', proposals, evaluated, ...result }
        if (!result.safe || result.errorStatus !== null || result.status === 'failed') return
      }
    }
  }
}

if (import.meta.main) {
  const offline = () => { throw Error('Offline rehearsal') }
  Object.assign(globalThis, { fetch: offline, WebSocket: class { constructor() { offline() } } })
  const { trial: before } = await import(process.argv[2]!)
  const { trial: strict } = await import('../council/trial')
  assert.notEqual(before, strict)
  let count = 0
  for await (const r of pairs(before, strict)) {
    assert(r.verified && !r.ws && !r.rejected)
    assert.equal(r.proposals, r.requests - 1)
    assert.equal(r.evaluated, r.proposals)
    count++
  }
  assert.equal(count, 16)
  console.error('Rehearsal passed for all 8 scripted pairs.')
}
