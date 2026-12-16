// Launch an isolated fixture. No input events, model, desktop screenshots or account.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const runs = Number(process.argv[3] ?? 10)
if (process.argv[2] !== '--native' || !Number.isSafeInteger(runs) || runs < 1)
  throw Error('Use --native [rounds] on a disposable Windows or macOS desktop')
const root = mkdtempSync(join(tmpdir(), 'tomo-frames-'))
try {
  const built = await Bun.build({ entrypoints: ['test/desktop/frames.ts'], format: 'cjs', target: 'node', external: ['electron'] })
  if (!built.success) throw new AggregateError(built.logs)
  const file = join(root, 'frames.cjs')
  await Bun.write(file, built.outputs[0]!)
  execFileSync(process.env.TOMO_STUDY_ELECTRON ?? require('electron'), [file, String(runs)], { stdio: 'inherit', timeout: 60000 + runs * 15000 })
} finally {
  rmSync(root, { recursive: true, force: true })
}
