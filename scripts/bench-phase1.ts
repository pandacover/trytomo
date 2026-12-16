// bun scripts/bench-phase1.ts --live ARM RUNS OUTPUT.jsonl
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { liveRun } from '../src/main/computer/trace'
import { instrumentQuery, revision } from './phase1-baseline'
import { arms, type Arm } from '../test/browser/study'

const [, , live, arm, n, output] = process.argv
const runs = Number(n)
if (live !== '--live' || !arm || !arms.includes(arm as Arm) ||
    !Number.isSafeInteger(runs) || runs < 1 || !output || existsSync(output))
  throw Error('Use --live ' + arms.join('|') + ' RUNS NEW_OUTPUT.jsonl. Uses your signed-in ChatGPT plan.')

// Use the original driver, prompts, browser, tool loop and HTTP client. Backport
// only the timing hooks. The shared collector and profile cipher are observers.
const baseline: Bun.BunPlugin = {
  name: 'phase-one-baseline',
  setup(build) {
    build.onLoad({ filter: /[\\/]src[\\/](main|shared)[\\/].*\.ts$/ }, ({ path }) => {
      const file = relative(process.cwd(), path).split(sep).join('/')
      if (!file.startsWith('src/') || ['src/main/computer/trace.ts', 'src/main/cipher.ts'].includes(file)) return
      let contents = execFileSync('git', ['show', revision + ':' + file], { encoding: 'utf8' })
      if (file === 'src/main/agent/runtime/query.ts') contents = instrumentQuery(contents)
      return { contents, loader: 'ts' }
    })
  }
}

const dir = mkdtempSync(join(tmpdir(), 'tomo-bench-'))
try {
  const result = await Bun.build({
    entrypoints: ['test/browser/phase1.ts'], target: 'node', format: 'cjs', external: ['electron'],
    plugins: arm === 'baseline' ? [baseline] : []
  })
  if (!result.success) throw new AggregateError(result.logs)
  const path = join(dir, 'bench.cjs')
  await Bun.write(path, result.outputs[0]!)
  const child = spawn(require('electron'), [path, arm, n!], { stdio: ['ignore', 'pipe', 'inherit'] })
  const done = new Promise(resolve => child.once('close', resolve))
  let saved = 0
  for await (const line of createInterface({ input: child.stdout })) {
    if (!line.startsWith('trial ')) continue
    const row = liveRun.parse(JSON.parse(line.slice(6)))
    appendFileSync(output, JSON.stringify(row) + '\n', { mode: 0o600 })
    console.log(arm, ++saved, row.review?.success, Math.round(row.totalMs), row.responses.map(x => x.transport).join('/'))
  }
  if (await done !== 0 || saved !== runs) throw Error('Incomplete experiment. Keep any recorded attempts.')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
