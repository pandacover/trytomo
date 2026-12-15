import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The native helper marks a successful press and clears it after release. If
 * it dies while holding the button, a separate bounded process releases it.
 * Cancellation must leave the ownership marker intact until this check.
 */
export const withStroke = async (
  signal: AbortSignal,
  perform: (marker: string, cancelled: string) => Promise<void>,
  release: (marker: string) => Promise<void>
) => {
  signal.throwIfAborted()
  const dir = mkdtempSync(join(tmpdir(), 'tomo-stroke-'))
  const marker = join(dir, 'held')
  const cancelled = join(dir, 'cancelled')
  const stop = () => {
    try { writeFileSync(cancelled, '') } catch { /* the native timeout still applies */ }
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    try {
      await perform(marker, cancelled)
      signal.throwIfAborted()
      if (existsSync(marker)) throw new Error('Pointer release did not complete')
    } finally {
      if (existsSync(marker)) await release(marker)
    }
  } finally {
    signal.removeEventListener('abort', stop)
    rmSync(dir, { recursive: true, force: true })
  }
}
