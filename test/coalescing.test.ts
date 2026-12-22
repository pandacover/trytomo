import { expect, test } from 'bun:test'
import { createComputerTask } from '../src/main/computer/run'
import { fakeApi, opts, run, text } from './fakeResponses'

const pixels = (version: number) => Buffer.from('capture-' + version).toString('base64')

for (const desktopMode of ['planned', 'minimal'] as const) {
  test(desktopMode + ' folds a queued burst and a burst during capture into one replacement', async () => {
    const updates = Array.from({ length: 30 }, (_, i) => 'instruction-' + (i + 1))
    const task = createComputerTask('instruction-0', { desktopMode, concurrent: true, continuousObservation: false })
    const api = fakeApi(text('obsolete'), text('current'))
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const observations: number[] = []
    const answers: string[] = []
    const work = task.start({
      auth: { kind: 'apiKey', key: 'fixture' }, fetch: api.fetch, sessionsDir: '',
      signal: AbortSignal.timeout(3500), permissions: { screenshots: true, input: false },
      checkTarget: () => true, onText: value => answers.push(value),
      diagnostics: {
        directory: '', desktop: 'synthetic', record(event) {
          if (event.event === 'model.end' && api.requests.length === 1) task.enqueue(updates[0]!)
          if (event.event === 'model.discard') {
            for (const addition of updates.slice(1, 15)) queueMicrotask(() => task.enqueue(addition))
          }
        },
        recordInteraction() {}, recordVerification() {}, async flush() {}
      },
      open: async () => ({
        platform: 'windows', async close() {},
        async perform(action) {
          if (action.kind !== 'look_at_screen') throw new Error('Unexpected input')
          const version = task.snapshot.version
          if (observations.push(version) === 2) {
            started.resolve()
            await release.promise
          }
          return { width: 64, height: 64, mimeType: 'image/png', data: pixels(version) }
        }
      })
    })
    await started.promise
    for (const addition of updates.slice(15)) task.enqueue(addition)
    release.resolve()
    const state = await work
    expect(state.status).toBe('returned')
    expect(state.instructions.map(item => item.text)).toEqual(['instruction-0', ...updates])
    expect(observations).toEqual([1, 16, 31])
    expect(api.requests).toHaveLength(2)
    const input = JSON.stringify(api.requests[1]!.body.input)
    expect(input.match(/instruction-\d+/g)).toEqual(['instruction-0', ...updates])
    expect(input).toContain(pixels(31))
    expect(input).not.toContain(pixels(16))
    expect(input).not.toContain('obsolete')
    expect(answers).toEqual(['current'])
  })
}

test('takeover after invalidation cancels the queued capture without another request', async () => {
  const task = createComputerTask('inspect', { desktopMode: 'minimal', concurrent: true, continuousObservation: false })
  const api = fakeApi(text('obsolete'))
  const actions: string[] = []
  let takeover: () => void
  const state = await task.start({
    auth: { kind: 'apiKey', key: 'fixture' }, fetch: api.fetch, sessionsDir: '',
    signal: AbortSignal.timeout(3500), permissions: { screenshots: true, input: false },
    checkTarget: () => true,
    diagnostics: {
      directory: '', desktop: 'synthetic', record(event) {
        if (event.event === 'model.end') task.enqueue('keep this for Resume')
        if (event.event === 'model.discard') queueMicrotask(takeover)
      },
      recordInteraction() {}, recordVerification() {}, async flush() {}
    },
    async open(onTakeover) {
      takeover = onTakeover
      return {
        platform: 'windows', async close() {},
        async perform(action) {
          actions.push(action.kind)
          return { width: 64, height: 64, mimeType: 'image/png', data: pixels(1) }
        }
      }
    }
  })
  expect(state.status).toBe('takeover')
  expect(state.instructions.at(-1)?.text).toBe('keep this for Resume')
  expect(actions).toEqual(['look_at_screen'])
  expect(api.requests).toHaveLength(1)
})

test('Stop interrupts a stalled replacement capture and ignores a late capture failure', async () => {
  const abortController = new AbortController()
  const started = Promise.withResolvers<void>()
  const capture = Promise.withResolvers<never>()
  const api = fakeApi(text('obsolete'))
  let changed = false
  const work = run('initial', opts(api.fetch, {
    abortController,
    onDiagnostic(event) { if (event.event === 'model.end') changed = true },
    steering: {
      concurrent: true, changed: () => changed,
      refresh() { started.resolve(); return capture.promise },
      answer() { throw new Error('Unexpected answer') }
    }
  }))
  await started.promise
  abortController.abort()
  try {
    const nextTurn = new Promise<void>(resolve => setImmediate(resolve))
    await expect(Promise.race([work, nextTurn])).rejects.toMatchObject({ name: 'AbortError' })
  } finally {
    capture.reject(new Error('Capture failed after Stop'))
  }
  expect(api.requests).toHaveLength(1)
})
