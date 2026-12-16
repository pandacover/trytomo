import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { ATSPI } from '../../src/main/computer/platform/atspi'
import { pickerPattern, swatchPattern } from '../../src/main/computer/platform/editorPatterns'
import type { DesktopTarget } from '../../src/main/computer/platform/types'

const python = spawnSync('python3', ['-I', '--version']).status === 0

test.skipIf(!python)('the AT-SPI provider verifies desktop editor targets without a display', () => {
  const result = spawnSync('python3', ['-I', join(import.meta.dir, 'atspi.py')], {
    input: JSON.stringify([ATSPI, swatchPattern.source, pickerPattern.source]),
    encoding: 'utf8', timeout: 5000
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(result.stderr)
  const targets: DesktopTarget[] = JSON.parse(result.stdout)
  expect(targets.map(t => t.type)).toEqual(['Button', 'RadioButton', 'CheckBox', 'Canvas'])
  for (const t of targets) {
    expect(t.hitId).toMatch(/^[a-f0-9]{64}$/)
    expect(t.enabled).toBe(true)
  }
})
