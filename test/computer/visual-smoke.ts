// bun test/computer/visual-smoke.ts — exercise the actual Electron decoder using synthetic pixels.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'
import { compareCrops } from '../../src/main/computer/visual'

if (!process.versions.electron) {
  const dir = mkdtempSync(join(tmpdir(), 'tomo-visual-'))
  try {
    const bundle = join(dir, 'smoke.cjs')
    const built = spawnSync('bun', ['build', process.argv[1]!, '--target=node', '--format=cjs', '--external=electron', '--outfile', bundle], { stdio: 'inherit' })
    if (built.status !== 0) throw Error('Build failed')
    const electron = require('electron') as string
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const result = spawnSync(electron, ['--disable-gpu', bundle], { stdio: 'inherit', env, timeout: 20000 })
    process.exitCode = result.status ?? 1
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
} else {
  const { app, nativeImage } = require('electron') as typeof import('electron')
  app.whenReady().then(() => {
    // A small toggle on a striped background. The spinner moves between post-action reads.
    const encode = (width: number, height: number, mark = 0, x0 = 16) => {
      const pixels = Buffer.alloc(width * height * 4, 255)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4
          const on = x >= x0 && x < x0 + mark && y >= 16 && y < 24
          pixels[i] = pixels[i + 1] = pixels[i + 2] = on ? 0 : y % 16 < 2 ? 175 : 245
        }
      }
      const start = performance.now()
      const jpeg = nativeImage.createFromBitmap(pixels, { width, height }).toJPEG(85)
      return { data: jpeg.toString('base64'), bytes: jpeg.length, encodeMs: performance.now() - start }
    }
    const full = encode(1024, 576)
    const before = encode(96, 64)
    const toggle = encode(96, 64, 6)
    const caret = encode(96, 64, 1)
    const spinner = encode(96, 64, 6, 32)
    const check = (a: string, b: string) => compareCrops(before.data, a, b)
    assert.equal(check(toggle.data, toggle.data), 'changed')
    assert.equal(check(toggle.data, spinner.data), 'unknown')
    assert.equal(check(caret.data, before.data), 'unchanged')
    assert.equal(check(before.data, before.data), 'unchanged')
    assert.equal(check('', ''), 'unknown')
    assert.equal(check(full.data, full.data), 'unknown')
    assert.ok(before.bytes + toggle.bytes < full.bytes)
    console.log('Synthetic JPEG full frame and paired crops', {
      fullBytes: full.bytes, pairBytes: before.bytes + toggle.bytes,
      fullEncodeMs: full.encodeMs, pairEncodeMs: before.encodeMs + toggle.encodeMs
    })
    app.quit()
  }).catch(error => {
    console.error(error)
    app.exit(1)
  })
}
