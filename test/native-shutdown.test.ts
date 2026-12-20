import { expect, test } from 'bun:test'
import { TimedOut } from '../src/main/bounded'
import type { NativeShutdown } from '../src/main/computer/desktop'
import { openNative } from '../src/main/computer/native'

function helper(onEnd: string) {
  return openNative('windows', process.execPath, ['--no-env-file', '-e', `
    import { spawn } from 'node:child_process'
    import { createInterface } from 'node:readline'
    const input = createInterface({ input: process.stdin })
    input.on('line', line => {
      if (line === 'start') return console.log('{"ready":true}')
      console.log('{"shutdown":"private","frame":{"data":"private"}}')
      console.log('{"error":"action failed"}')
    })
    input.on('close', () => {
      console.log('{"shutdown":"eof","extra":"private"}')
      console.log('{"shutdown":"cleanup_start"}')
      ${onEnd}
    })
  `], 'start', () => {})
}

test('shutdown messages carry only timing and cannot complete an action', async () => {
  const desktop = await helper(`console.log('{"shutdown":"cleanup_end"}')`)
  const snapshots: NativeShutdown[] = []
  try {
    const result = await desktop.perform({ kind: 'look_at_screen' }, new AbortController().signal).catch(error => error)
    expect(result.message).toBe('action failed')
  } finally { await desktop.close(data => snapshots.push(data)) }
  expect(snapshots).toHaveLength(1)
  expect(snapshots[0]).toMatchObject({
    stdinEndMs: expect.any(Number), stdinFinishMs: expect.any(Number), eofMs: expect.any(Number),
    cleanupStartMs: expect.any(Number), cleanupEndMs: expect.any(Number), exitMs: expect.any(Number),
    exitCode: 0, stdoutEndMs: expect.any(Number), stderrEndMs: expect.any(Number), closeMs: expect.any(Number)
  })
  expect(JSON.stringify(snapshots)).not.toMatch(/private|timeoutMs|termination/)
})

test('abort ends input before close and still delivers a late release', async () => {
  const desktop = await helper(`console.log('{"released":true,"stopToReleaseMs":3}')`)
  const release = Promise.withResolvers<string>()
  desktop.onDragRelease!(release.resolve)
  const controller = new AbortController()
  const reports: NativeShutdown[] = []
  try {
    const action = desktop.perform({ kind: 'look_at_screen' }, controller.signal)
    controller.abort()
    expect(await action.catch(error => error)).toBe(controller.signal.reason)
    expect(await release.promise).toBe('posted')
  } finally { await desktop.close(report => reports.push(report)) }
  expect(reports[0]!.stdinEndMs!).toBeLessThanOrEqual(reports[0]!.eofMs!)
  expect(reports[0]!.eofMs!).toBeLessThanOrEqual(reports[0]!.closeStartMs!)
})

function heldPipe() {
  if (process.platform !== 'win32') return helper(`
    console.log('{"shutdown":"cleanup_end"}')
    spawn(process.execPath, ['--no-env-file', '-e', 'setTimeout(() => {}, 6000)'],
      { stdio: ['ignore', 'inherit', 'ignore'] }).unref()
  `)
  // Use PowerShell for handle inheritance on Windows.
  return openNative('windows', 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    [void][Console]::ReadLine()
    [Console]::WriteLine('{"ready":true}')
    [void][Console]::ReadLine()
    [Console]::WriteLine('{"shutdown":"eof"}')
    [Console]::WriteLine('{"shutdown":"cleanup_start"}')
    [Console]::WriteLine('{"shutdown":"cleanup_end"}')
    $p = New-Object System.Diagnostics.ProcessStartInfo 'powershell.exe', '-NoProfile -NonInteractive -Command Start-Sleep -Seconds 6'
    $p.UseShellExecute = $false
    $p.CreateNoWindow = $true
    [void][Diagnostics.Process]::Start($p)
  `], 'start', () => {})
}

// Both cases take the full production deadline. A descendant holding stdout
// is a synthetic way to separate exit and close, not a production assumption.
test('a stuck helper and an exited helper with an open pipe have distinct deadline evidence', async () => {
  async function observe(start: ReturnType<typeof helper>) {
    const desktop = await start
    const snapshots: NativeShutdown[] = []
    const closed = Promise.withResolvers<void>()
    const error = await desktop.close(data => {
      snapshots.push(data)
      if (data.closeMs !== undefined) closed.resolve()
    }).catch(error => error)
    expect(error).toBeInstanceOf(TimedOut)
    expect(error.ms).toBe(5000)
    await closed.promise
    expect(snapshots).toHaveLength(2)
    const deadline = snapshots[0]!, final = snapshots[1]!
    expect(deadline.timeoutMs! - deadline.closeStartMs!).toBeGreaterThanOrEqual(4900)
    expect(deadline.eofMs).toBeNumber()
    expect(deadline.cleanupStartMs).toBeNumber()
    expect(deadline.closeMs).toBeUndefined()
    expect(final.closeMs!).toBeGreaterThanOrEqual(deadline.timeoutMs!)
    expect(final.exitMs).toBeNumber()
    return deadline
  }
  const [stalled, held] = await Promise.all([
    observe(helper('setTimeout(() => process.exit(2), 10000)')),
    observe(heldPipe())
  ])
  expect(stalled.termination).toBe('requested')
  expect(stalled.exitMs).toBeUndefined()
  expect(stalled.cleanupEndMs).toBeUndefined()
  expect(held.termination).toBe('already_exited')
  expect(held.exitCode).toBe(0)
  expect(held.cleanupEndMs).toBeNumber()
  expect(held.stdoutEndMs).toBeUndefined()
}, 15_000)
