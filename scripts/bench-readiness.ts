// bun scripts/bench-readiness.ts [runs=20] [baseline revision]
// Compare both versions of Browser.ts in hidden Electron webviews.
// Requires a display (e.g. Xvfb on Linux). Never opens Tomo or a real profile.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const runs = Number(process.argv[2] ?? 20)
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('Use a positive run count')
const base = process.argv[3] ?? 'd255b4a496e15cb5ae735a739ce2ca8f2fa9ff20'
const dir = mkdtempSync(join(tmpdir(), 'tomo-readiness-'))
try {
  const contents = execFileSync('git', ['show', base + ':src/main/services/Browser.ts'], { encoding: 'utf8' })
  for (const baseline of [true, false]) {
    const result = await Bun.build({
      entrypoints: ['test/browser/readiness-bench.ts'], target: 'node', format: 'cjs', external: ['electron'],
      plugins: baseline ? [{
        name: 'baseline',
        setup(build) {
          build.onLoad({ filter: /[\\/]services[\\/]Browser\.ts$/ }, () => ({ contents, loader: 'ts' }))
        }
      }] : []
    })
    if (!result.success) throw new AggregateError(result.logs)
    const path = join(dir, 'bench.cjs')
    await Bun.write(path, result.outputs[0]!)
    console.log(baseline ? 'Baseline ' + base : 'Working tree')
    execFileSync(require('electron'), ['--user-data-dir=' + join(dir, 'profile'), path, String(runs)], { stdio: 'inherit', timeout: 30000 + runs * 5000 })
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
