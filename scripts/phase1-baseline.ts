// Prepare a standalone copy for native workflows without touching the working tree.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

export const revision = 'a673a45c4644dccbd53daf3177310806a2d4d352'

export function instrumentQuery(contents: string) {
  return contents
    .replace('trace?.model()', "trace?.model(model, mainReasoning.reasoning?.effort ?? null)\n    trace?.transport('http')")
    .replace('usage = usageOf(r?.usage)', 'trace?.usage(r?.usage)\n        $&')
    .replace('action?.beginAction(', 'const endAction = action?.beginAction(')
    .replace("action?.skip(step.signal.aborted ? 'stopped' : 'guard')", '$&\n          endAction?.()')
}

if (import.meta.main) {
  const dir = mkdtempSync(join(tmpdir(), 'phase1-baseline-'))
  const archive = join(dir, 'source.tar')
  execFileSync('git', ['archive', '--format=tar', '--output', archive, revision])
  execFileSync('tar', ['-xf', archive, '-C', dir])
  rmSync(archive)
  const file = join(dir, 'src/main/agent/runtime/query.ts')
  writeFileSync(file, instrumentQuery(readFileSync(file, 'utf8')))
  for (const observer of ['src/main/computer/trace.ts', 'scripts/computer-report.ts'])
    copyFileSync(observer, join(dir, observer))
  console.log(dir)
}
