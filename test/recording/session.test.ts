import { expect, jest, mock, test } from 'bun:test'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { Demonstration } from '../../src/main/recording/session'

const ready = '{"ready":true}\n'
const click = '{"app":"Notes","role":"Button","label":"New note"}\n'
const firstStep = '1. In “Notes”, click the “New note” button.'
const safeStartupError = /^(?!.*private)Could not record clicks\./s

const recorder = () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null as number | null, signalCode: null, kill: mock(() => true)
  })
  const close = () => {
    child.exitCode = 1
    child.emit('close', 1, null)
  }
  const release = mock(() => {})
  const session = new Demonstration(release, () => child as unknown as ChildProcessWithoutNullStreams)
  const started = session.start()
  return { session, child, close, release, started }
}

test('waits for a complete ready line and assembles split clicks for review once', async () => {
  const { session, child, close, release, started } = recorder()
  const onReady = mock(() => {})
  started.then(onReady)
  child.stdout.write(ready.trim())
  await Promise.resolve()
  expect(onReady).not.toHaveBeenCalled()
  expect(() => session.start()).toThrow(/already started/)
  child.stdout.write('\n' + click.slice(0, 10))
  expect(await started).toMatchObject({ phase: 'recording', count: 0, skipped: 0 })
  child.stdout.write(click.slice(10) + '{}\n' + click.replace('New note', 'Save'))
  expect(session.status()).toEqual({ phase: 'recording', count: 2, skipped: 1, notice: undefined })
  const result = session.finish(true)
  expect(result.phase).toBe('idle')
  expect(result.draft?.steps).toBe(firstStep + '\n2. In “Notes”, click the “Save” button.')
  expect(child.stdin.writableEnded).toBe(true)
  expect(child.kill).toHaveBeenCalledTimes(1)
  close()
  expect(session.finish(true).draft).toBeUndefined()
  expect(release).toHaveBeenCalledTimes(1)
})

test('discard clears captured steps and ignores late output', async () => {
  const { session, child, close, release, started } = recorder()
  child.stdout.write(ready + click)
  await started
  expect(session.finish(false)).toMatchObject({ phase: 'idle', count: 1, draft: undefined })
  child.stdout.write(click)
  close()
  expect(session.finish(true).draft).toBeUndefined()
  expect(release).toHaveBeenCalledTimes(1)
})

test('stopping while the indicator loads releases ownership without launching a recorder', () => {
  const release = mock(() => {})
  const session = new Demonstration(release, () => { throw new Error('unexpected launch') })
  session.stop()
  expect(session.finish(true).draft).toBeUndefined()
  expect(() => session.start()).toThrow(/already started/)
  expect(release).toHaveBeenCalledTimes(1)
})

test('cancelling during startup rejects the pending start and releases the recorder', async () => {
  const { session, child, close, release, started } = recorder()
  session.finish(false)
  child.stdout.write(ready + click)
  close()
  await expect(started).rejects.toThrow(/cancelled/)
  expect(session.status().count).toBe(0)
  expect(release).toHaveBeenCalledTimes(1)
})

test('launch failures hide the underlying error and release the recorder', async () => {
  const release = mock(() => {})
  const session = new Demonstration(release, () => { throw new Error('private path') })
  await expect(session.start()).rejects.toThrow(safeStartupError)
  expect(session.status().notice).not.toContain('private')
  expect(session.status().phase).toBe('stopped')
  expect(release).toHaveBeenCalledTimes(1)
})

for (const failure of ['close', 'error', 'click before ready', 'oversized partial line']) {
  test(`startup rejects safely on ${failure}`, async () => {
    const { session, child, close, release, started } = recorder()
    child.stderr.write('private diagnostic')
    if (failure === 'error') child.emit('error', new Error('private path'))
    if (failure === 'click before ready') child.stdout.write(click + ready)
    if (failure === 'oversized partial line') child.stdout.write('x'.repeat(4097))
    if (failure === 'close') close()
    await expect(started).rejects.toThrow(safeStartupError)
    expect(session.status()).toMatchObject({ phase: 'stopped', count: 0 })
    expect(session.status().notice).not.toContain('private')
    if (failure !== 'close') close()
    expect(release).toHaveBeenCalledTimes(1)
  })
}

for (const failure of ['close', 'malformed output', 'stream error']) {
  test(`${failure} after ready preserves earlier steps without exposing diagnostics`, async () => {
    const { session, child, close, release, started } = recorder()
    child.stdout.write(ready + click)
    await started
    child.stderr.write('private diagnostic')
    if (failure === 'malformed output') child.stdout.write('private malformed JSON\n' + click)
    if (failure === 'stream error') child.stdout.emit('error', new Error('private path'))
    if (failure === 'close') close()
    const status = session.status()
    expect(status.phase).toBe('stopped')
    expect(status.notice).toMatch(/stopped responding/)
    expect(status.notice).not.toContain('private')
    expect(session.finish(true).draft?.steps).toBe(firstStep)
    if (failure !== 'close') close()
    expect(release).toHaveBeenCalledTimes(1)
  })
}

test('the 80 step cap stops capture even partway through a chunk', async () => {
  const { session, child, close, release, started } = recorder()
  child.stdout.write(ready + click.repeat(81))
  await started
  expect(session.status()).toMatchObject({ phase: 'stopped', count: 80 })
  expect(session.finish(true).draft?.steps.split('\n')).toHaveLength(80)
  close()
  expect(release).toHaveBeenCalledTimes(1)
})

test('the text limit stops capture before a numbered step would be truncated', async () => {
  const { session, child, close, release, started } = recorder()
  const label = 'Long button '.repeat(10).trim()
  child.stdout.write(ready + click.replace('New note', label).repeat(80))
  await started
  const { phase, count, skipped, notice } = session.status()
  expect(phase).toBe('stopped')
  expect(notice).toContain('text limit')
  expect(skipped).toBe(1)
  const steps = session.finish(true).draft!.steps
  expect(steps.length).toBeLessThanOrEqual(8000)
  expect(steps.endsWith(`${count}. In “Notes”, click the “${label}” button.`)).toBe(true)
  close()
  expect(release).toHaveBeenCalledTimes(1)
})

test('ready replaces the startup timeout with a ten minute recording limit', async () => {
  jest.useFakeTimers()
  try {
    const pending = recorder()
    jest.advanceTimersByTime(15_000)
    await expect(pending.started).rejects.toThrow(/Could not record clicks/)
    pending.close()
    expect(pending.release).toHaveBeenCalledTimes(1)

    const { session, child, close, release, started } = recorder()
    jest.advanceTimersByTime(10_000)
    child.stdout.write(ready + click)
    await started
    jest.advanceTimersByTime(599_999)
    expect(session.status().phase).toBe('recording')
    jest.advanceTimersByTime(1)
    expect(session.status()).toMatchObject({ phase: 'stopped', count: 1 })
    close()
    expect(release).toHaveBeenCalledTimes(1)
  } finally { jest.useRealTimers() }
})
