// Opt in on an idle Mac. This moves the pointer in a disposable AppKit window.
import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { makeControl, sameRect } from '../../src/main/computer/control'
import { makeMacPlatform } from '../../src/main/computer/platform/macos'
import { MAC_MARKER } from '../../src/main/computer/platform/macHit'
import type { WindowInfo } from '../../src/main/computer/platform/types'
import { verifyDetailed } from '../../src/main/computer/verification'

// Exercise the real Objective-C bridge on macOS CI without any UI permissions.
test.skipIf(process.platform !== 'darwin')('JXA can create the native press and phase markers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tomo-marker-'))
  const marker = join(dir, 'held')
  try {
    const result = execFileSync('osascript', ['-l', 'JavaScript', '-e', `
      ObjC.import('Foundation');
      ${MAC_MARKER}
      const marker = ${JSON.stringify(marker)};
      mark(marker + '.1.down') && mark(marker) && files.removeItemAtPathError(marker, null)
    `], { encoding: 'utf8' })
    expect(result.trim()).toBe('true')
    expect(statSync(marker, { throwIfNoEntry: false })).toBeUndefined()
    expect(statSync(marker + '.1.down').size).toBe(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

const enabled = process.platform === 'darwin' && process.env.TOMO_MAC_INPUT_TEST === '1'
test.skipIf(!enabled)('AppKit receives one toggle, a row selection and a double-click', async () => {
  const trusted = execFileSync('osascript', ['-l', 'JavaScript', '-e',
    'ObjC.import("ApplicationServices"); $.AXIsProcessTrusted()'], { encoding: 'utf8' }).trim()
  if (trusted !== 'true') throw Error('The test process needs macOS Accessibility access. No fixture or input started.')
  const dir = mkdtempSync(join(tmpdir(), 'tomo-input-test-'))
  const app = join(dir, 'Editor.app')
  const binary = join(app, 'Contents/MacOS/Editor')
  try {
    // Launch Services can reliably activate a bundle even when a bare
    // executable started by a background test runner cannot claim focus.
    mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
    writeFileSync(join(app, 'Contents/Info.plist'), `<plist version="1.0"><dict>
      <key>CFBundleExecutable</key><string>Editor</string>
      <key>CFBundleIdentifier</key><string>com.tomo.inputfixture</string>
      <key>CFBundlePackageType</key><string>APPL</string>
    </dict></plist>`)
    execFileSync('swiftc', [join(import.meta.dir, 'fixtures/Editor.swift'), '-o', binary], { timeout: 60000 })
    const fixture = spawn(binary, [], { stdio: ['ignore', 'pipe', 'inherit'] })
    const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]()
    const p = makeMacPlatform({ ownerPid: process.pid })
    try {
      const ready = /^ready (-?\d+) (-?\d+)$/.exec((await lines.next()).value ?? '')
      if (!ready) throw Error('The disposable window did not start.')
      const x = Number(ready[1]) + 100, y = Number(ready[2]) + 68
      const check = (w: WindowInfo) => {
        if (!fixture.pid || fixture.exitCode !== null || !w.id?.startsWith(fixture.pid + ':') ||
            w.title !== 'Tomo input fixture' || w.modal || !w.bounds ||
            x < w.bounds.x || x >= w.bounds.x + w.bounds.width ||
            y < w.bounds.y || y + 40 >= w.bounds.y + w.bounds.height)
          throw Error('The disposable window is no longer the target.')
        return w.bounds
      }
      execFileSync('open', [app])
      let initial = await p.actualForeground!()
      for (let attempt = 0; attempt < 5 && !initial.id?.startsWith(fixture.pid + ':'); attempt++) {
        await Bun.sleep(100)
        initial = await p.actualForeground!()
      }
      const bounds = check(initial)
      const c = makeControl({ ...p, restoreFocus: async () => {
        const current = await p.restoreFocus()
        if (!sameRect(check(current), bounds)) throw Error('The disposable window moved.')
        return current
      } })
      const tree = await Effect.runPromise(c.uiTree(30, undefined, 'Index'))
      check(tree.window)
      const toggles = tree.elements.filter(e => e.type === 'CheckBox' && e.name === 'Index')
      expect(toggles).toHaveLength(1)
      const id = toggles[0]!.id
      await Effect.runPromise(c.invoke(id, { checked: true }))
      expect((await lines.next()).value).toBe('on')
      expect(await Effect.runPromise(verifyDetailed(c, { element: id, checked: true }, initial)))
        .toEqual({ verdict: 'verified' })
      expect(await Effect.runPromise(c.invoke(id, { checked: true }))).toBe('already set')
      await Effect.runPromise(c.click(x, y, 'left', 1))
      expect((await lines.next()).value).toBe('row 0 1')
      await Effect.runPromise(c.click(x, y + 40, 'left', 2))
      expect((await lines.next()).value).toBe('row 1 1')
      expect((await lines.next()).value).toBe('row 1 2')
    } finally {
      p.dispose()
      fixture.kill()
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 120000)
