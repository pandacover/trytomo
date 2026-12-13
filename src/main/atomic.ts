import { renameSync, rmSync, writeFileSync } from 'node:fs'

/** Replace a private settings file only after its contents have been flushed. Concurrent
 * app processes must never write through the same temporary file. */
export const writeAtomic = (file: string, data: string) => {
  const temp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(temp, data, { mode: 0o600, flush: true })
    renameSync(temp, file)
  } catch (error) {
    try { rmSync(temp, { force: true }) } catch {}
    throw error
  }
}
