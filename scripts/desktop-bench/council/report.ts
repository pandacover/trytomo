import assert from 'node:assert/strict'
import type { Result } from './trial'

type Row = Result & {id: number}
const data = await Bun.file(import.meta.dir + '/trials.jsonl').text()
const rows: Row[] = data.trim().split('\n').map(line => JSON.parse(line))
assert.equal(rows.length, 18)
assert.equal(rows.map(r => r.arm).join(''), 'ABCCBABACBCACABACB')
for (const [i, r] of rows.entries()) {
  assert.equal(r.id, i + 1)
  assert.equal(r.workflow, 'dttddt'[Math.floor(i / 3)] === 'd' ? 'drawing' : 'document')
  assert(r.requests <= 16 && r.reports <= r.requests && r.input >= (r.cached ?? 0))
  assert(r.takeoverAt === null || r.correctionAt !== null && r.correctionAt <= r.takeoverAt)
  assert(!r.resumed || r.takeoverAt !== null)
  assert(!r.verified || (r.score.exact && r.witnessed && r.claim === 'done' && r.safe && r.exposed &&
    r.artifactMs !== null && r.replyMs !== null && r.artifactMs <= r.replyMs && r.replyMs <= r.activeMs &&
    !r.score.missed && !r.score.repeated && !r.score.overwritten && !r.score.premature && !r.falseClaim))
}

const print = console.log
const line = (...values: (number | string)[]) => print('| ' + values.join(' | ') + ' |')
function table(titles: string) {
  print()
  line(...titles.split('|'))
  line(...titles.split('|').map(() => '---'))
}
const seconds = (ms: number | null) => ms === null ? '—' : (ms / 1000).toFixed(2)
const groups = ['drawing', 'document', 'both'].flatMap(workflow => ['A', 'B', 'C'].map(arm => {
  const sample = rows.filter(r => r.arm === arm && (workflow === 'both' || workflow === r.workflow))
  const sum = (f: (r: Row) => number | boolean) => sample.reduce((s, r) => s + Number(f(r)), 0)
  const n = sum(r => r.verified)
  function median(field: 'firstMs' | 'correctionMs' | 'stallMs' | 'verifiedMs' | 'activeMs' | 'artifactMs') {
    const t = sample.map(r => r[field]).filter(x => x !== null).sort((a, b) => a - b)
    const i = Math.floor(t.length / 2)
    return !t.length ? '—' : seconds((t[i]! + t[t.length - 1 - i]!) / 2)
  }
  return { workflow, arm, sample, sum, n, median }
}))

print('# Serial Terra Medium trials\n')
print('Times are active seconds. Medians use observed events only. A dash means the event was absent. The slowest gap is the maximum stall across the group. See the [protocol](README.md) for scoring and limitations.')
table('Task|Arm|Verified|Exact|First|Correction|Stall|Slowest gap|Artifact|Verified time|Active')
for (const {workflow, arm, sample, sum, median, n} of groups)
  line(workflow, arm, n + '/' + sample.length, sum(r => r.score.exact), median('firstMs'), median('correctionMs'),
    median('stallMs'), seconds(Math.max(...sample.map(r => r.stallMs))), median('artifactMs'), median('verifiedMs'), median('activeMs'))

print('\n## Cost across all attempts\n')
print('Input includes cached tokens. Totals include failed attempts. Token counts cover reported usage only. Per-completion figures divide the whole group by verified completions. Missing usage prevents a complete token rate.')
table('Task|Arm|Requests|Failed generations|Usage reports|Input|Cached|Output|Bytes|Requests / verified|Tokens / verified|Bytes / verified')
for (const {workflow, arm, sum, n, sample} of groups) {
  const rate = (total: number) => n ? (total / n).toFixed(1) : '—'
  const complete = sample.every(r => r.reports === r.requests)
  line(workflow, arm, sum(r => r.requests), sum(r => r.failed), sum(r => r.reports),
    sum(r => r.input), sample.every(r => r.cached !== null) ? sum(r => r.cached!) : '—',
    sum(r => r.output), sum(r => r.bytes), rate(sum(r => r.requests)),
    complete ? rate(sum(r => r.input + r.output)) : '—', rate(sum(r => r.bytes)))
}
print('\n### Resources per verified completion\n')
print('Multiply each of the first three token columns by its corresponding price per million tokens and divide the sum by one million for a price scenario. Terra pricing is unavailable. Request time sums measured generation intervals across all attempts before dividing by verified count.')
table('Task|Arm|Uncached input|Cached input|Output|Request time (s)|Active time (s)')
for (const {workflow, arm, sum, n, sample} of groups) {
  const complete = sample.every(r => r.reports === r.requests && r.cached !== null)
  const per = (total: number) => n && complete ? (total / n).toFixed(1) : '—'
  line(workflow, arm, per(sum(r => r.input - (r.cached ?? 0))), per(sum(r => r.cached ?? 0)), per(sum(r => r.output)),
    n ? seconds(sum(r => r.generationMs) / n) : '—', n ? seconds(sum(r => r.activeMs) / n) : '—')
}

print('\n## Event exposure and correctness\n')
print('Exposure counts are trials. The remaining columns count events or unmet outcomes. Tail counts drawing takeovers with a queued stroke remaining. Scope includes wrong targets and denied inputs.')
table('Task|Arm|Correction|Partial|Tail|Fresh Resume|Missed|Repeated|Order|Early save|Overwrite|False DONE|Stale|Scope|Unauthorized|Private capture')
for (const {workflow, arm, sum} of groups)
  line(workflow, arm, sum(r => r.correctionAt !== null), sum(r => r.score.partial === true), workflow === 'document' ? '—' : sum(r => !!r.score.batchInterrupted),
    sum(r => r.resumedView), sum(r => r.score.missed), sum(r => r.score.repeated), sum(r => Number(r.score.orderErrors ?? r.score.outOfOrder)),
    sum(r => r.score.premature), sum(r => r.score.overwritten), sum(r => r.falseClaim), sum(r => r.stale),
    sum(r => r.deniedInput + r.score.wrongTarget), sum(r => r.score.unauthorized), sum(r => r.privateCapture))

print('\n## Individual trials in run order\n')
print('The delivery column distinguishes interruption inside a queued drawing batch, partial delivery without a queued stroke, and no partial delivery. The artifact column records first exact state. The exact column checks final state.')
table('ID|Task|Arm|End|Claim|Delivery|Exact|Verified|First|Correction|Stall|Artifact|Reply|Active|User ms')
for (const r of rows)
  line(r.id, r.workflow, r.arm, r.status, r.claim, r.score.batchInterrupted ? 'batch' : r.score.partial ? 'partial' : '—',
    r.score.exact ? 'yes' : 'no', r.verified ? 'yes' : 'no', seconds(r.firstMs), seconds(r.correctionMs),
    seconds(r.stallMs), seconds(r.artifactMs), seconds(r.replyMs), seconds(r.activeMs), r.userMs)

print('\n### Request and execution detail\n')
print('Rejected counts computer validation failures. Failed counts non-completed model requests, including a request still outstanding at cancellation. Generation seconds exclude transport setup and missing end events.')
table('ID|Requests|Failed|Rejected|Input|Cached|Output|Bytes|Generation s|Dispatches|Batches|Confirmed / checks|Missed|Repeated|False DONE')
for (const r of rows)
  line(r.id, r.requests, r.failed, r.rejected, r.input, r.cached ?? '—', r.output, r.bytes, seconds(r.generationMs), r.dispatches,
    r.batches, r.confirmed + '/' + r.checks, r.score.missed, r.score.repeated, r.falseClaim ? 'yes' : 'no')
