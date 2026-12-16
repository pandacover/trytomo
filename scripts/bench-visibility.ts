// bun scripts/bench-visibility.ts [pairs=10] [--inactive] on a disposable desktop.
// The visible trials focus a real Electron window. No account, model or network.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const runs = Number(process.argv[2] ?? 10)
if (!Number.isSafeInteger(runs) || runs < 1) throw Error('Expected a positive number of pairs')
const dir = mkdtempSync(join(tmpdir(), 'tomo-visibility-'))
try {
  const result = await Bun.build({
    entrypoints: ['test/browser/visibility.ts'], format: 'cjs', target: 'node', external: ['electron']
  })
  if (!result.success) throw new AggregateError(result.logs)
  const file = join(dir, 'visibility.cjs')
  await Bun.write(file, result.outputs[0]!)
  execFileSync(require('electron'), [file, ...(process.argv.includes('--inactive') ? ['--inactive'] : []), String(runs)], { stdio: 'inherit', timeout: 30000 + runs * 30000 })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
