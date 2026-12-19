import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { createComputerTask } from '../../../src/main/computer/run'

// Use a disposable copy for both policies. A pending refresh already gets a
// fresh frame. Returning the receipt avoids a spurious screenshot error.
export async function cleanFactory(): Promise<typeof createComputerTask> {
  const dir = mkdtempSync(join(import.meta.dir, '.test-'))
  try {
    for (const name of ['agent', 'computer', 'bounded.ts', 'errors.ts'])
      cpSync(join(import.meta.dir, '../../../src/main', name), join(dir, name), { recursive: true })
    function replace(file: string, before: string, after: string) {
      const path = join(dir, 'computer', file)
      const code = readFileSync(path, 'utf8')
      if (code.split(before).length !== 2) throw Error('Fixture source mismatch in ' + file)
      writeFileSync(path, code.replace(before, after))
    }
    replace('run.ts', 'initialFrame, minimal, checkAccess:', 'initialFrame, minimal, changed, checkAccess:')
    replace('tools.ts', 'interface ExecutionChecks {', 'interface ExecutionChecks { changed?(): boolean;')
    replace('tools.ts', 'return attempted ? withScreenshot(result) : result',
      'return attempted && !checks?.changed?.() ? withScreenshot(result) : result')
    return (await import(join(dir, 'computer/run.ts'))).createComputerTask
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
