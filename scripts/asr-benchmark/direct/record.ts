// Paced synthetic replay via the production adapter and worker. No capture, desktop or network.
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'
import { moonshine } from '../../../src/main/pill/moonshine'
import prior from '../incremental/clips.json'
import extra from '../accuracy/clips.json'
import apps from './apps.json'

const [root, python, worker, models, output] = process.argv.slice(2)
if (!root || !output || !python || !worker || !models) throw Error('Expected fixture root, Python, worker, models, output')
const events: { ms: number; kind: string; text: string }[] = []
const ready = Promise.withResolvers<void>()
let start = 0
const stream = moonshine([], {
  apps,
  command: [python, '-IB', '-u', '-X', 'utf8', worker, models], earlyLaunch: true
})((kind, text) => {
  if (kind === 'error') throw Error(text)
  events.push({ ms: Math.round(performance.now() - start), kind, text })
}, true, () => ready.resolve())

const rows = []
try {
  await ready.promise
  for (const clip of [...prior, ...extra]) {
    const bytes: Buffer = readFileSync(join(root, prior.includes(clip) ? 'incremental' : 'accuracy', 'audio', clip.file))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), clip.sha256)
    assert.equal(bytes.toString('ascii', 36, 40), 'data')
    const audio = Buffer.concat([bytes.subarray(44), Buffer.alloc(64000)])
    events.length = 0
    start = performance.now()
    for (let pos = 0; pos < audio.length; pos += 3200) {
      const ms = start + 100 + pos / 32 - performance.now()
      if (ms > 0) await Bun.sleep(ms)
      stream.audio(audio.subarray(pos, pos + 3200))
    }
    if (rows.length === 0) assert(events.some(e => e.kind === 'partial'))
    assert.equal(events.filter(e => e.kind === 'final').length, 1, clip.file)
    rows.push({ file: clip.file, events: events.slice() })
    if (rows.length % 10 === 0) console.log(rows.length)
  }
  writeFileSync(output, JSON.stringify(rows, null, 2) + '\n', { flag: 'wx' })
} finally { stream.cancel() }
