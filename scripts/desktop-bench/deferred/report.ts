import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { trial } from './trial'

type Row = Awaited<ReturnType<typeof trial>> & { pair: number }
function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return (sorted[middle]! + sorted[sorted.length - middle - 1]!) / 2
}

console.log('# Time from the first new instruction\n')
console.log('Milliseconds from confirmed guidance to the first field change, first correct prefix of the final target, stable exact text, and return. Each timing is a median across verified runs. Clean and live use Terra. Clean removes the redundant screenshot error. Replay uses matched delays. All timings include any time spent in the buffer. The last two columns show paired differences for stable exact text and how often this policy reached it first. A negative difference means faster. The difference of the two policy medians can differ from the median of paired differences.\n')
console.log('| Source | Task | Policy | Verified | First | Useful | Exact | Return | Median paired difference | Won pairs |')
console.log('| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |')
const details: string[] = []
for (const mode of ['clean', 'live', 'replay']) {
  const rows: Row[] = readFileSync(join(process.argv[2] ?? import.meta.dir, mode + '.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s))
  assert.equal(rows.length, mode !== 'replay' ? 20 : 24)
  for (const r of rows) {
    assert.equal(r.live, mode !== 'replay')
    assert.ok(r.exposed && r.arrivals.length === (r.scenario === 'burst' ? 3 : 1))
    assert.ok(r.arrivals.every((t, i) => r.released[i]! >= t))
    assert.equal(r.first, r.edits[0]?.at ?? null)
    assert.equal(r.requests, r.durations.length)
    if (r.verified) {
      assert.equal(r.status, 'returned')
      assert.equal(r.edits.at(-1)?.state, { correct: 'B', append: 'AB', burst: 'ABCD' }[r.scenario])
      assert.equal(r.exact, r.edits.at(-1)?.at)
    }
  }
  for (const task of new Set(rows.map(r => r.scenario))) {
    const group = rows.filter(r => r.scenario === task)
    for (const policy of ['current', 'defer']) {
      const arm = group.filter(r => r.policy === policy)
      assert.equal(arm.length, mode !== 'replay' && task === 'correct' ? 6 : 4)
      assert.equal(new Set(arm.map(r => r.pair)).size, arm.length)
      const ok = arm.filter(r => r.verified)
      const elapsed = (r: Row, key: 'first' | 'useful' | 'exact' | 'end') => r[key]! - r.arrivals[0]!
      const at = (key: Parameters<typeof elapsed>[1]) => median(ok.map(r => elapsed(r, key)))
      const paired: number[] = []
      for (const r of ok) {
        const other = group.find(o => o.pair === r.pair && o.policy !== r.policy)!
        if (other.verified) paired.push(elapsed(r, 'exact') - elapsed(other, 'exact'))
      }
      const values = [mode, task, policy, ok.length + '/' + arm.length, at('first'), at('useful'), at('exact'), at('end'),
        median(paired), paired.filter(d => d < 0).length + '/' + paired.length]
      console.log('| ' + values.join(' | ') + ' |')
      if (task === 'correct' && policy === 'defer') {
        const stale = ok.filter(r => r.edits[0]!.state === 'A' && r.first! >= r.arrivals[0]!)
        const duration = stale.map(r => r.edits[1]!.at - r.first!)
        if (duration.length) details.push(mode + ' · A appeared after the correction in ' + stale.length + '/' + arm.length +
          ' deferred runs. It remained visible for a median ' + median(duration) + ' ms.')
      }
    }
  }
}
console.log('\n' + details.join('\n\n'))
