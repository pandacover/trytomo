import { expect, test } from 'bun:test'
import { Effect, Fiber } from 'effect'
import { TestClock } from 'effect/testing'
import type { WebContents } from 'electron'
import { waitForStable } from '../src/main/readiness'
import { waitForDocument, watchPage } from '../src/main/services/pageReadiness'

test('the first readiness probe runs immediately but a matching second probe must wait', async () => {
  let reads = 0
  await Effect.runPromise(Effect.gen(function* () {
    const sample = Effect.sync(() => { reads++; return 'ready' })
    const wait = yield* waitForStable(sample, 400).pipe(Effect.forkChild)
    yield* TestClock.adjust(44)
    expect(reads).toBe(1)
    yield* TestClock.adjust(1)
    expect(reads).toBe(2)
    yield* Fiber.join(wait)
  }).pipe(Effect.provide(TestClock.layer())))
})

const page = (executeJavaScript: (js: string) => Promise<unknown>) => ({
  mainFrame: { executeJavaScript },
  executeJavaScriptInIsolatedWorld: (_: number, [{ code }]: [{ code: string }]) => executeJavaScript(code),
  isDestroyed: () => false,
  isWaitingForResponse: () => false,
  isLoading: () => false
}) as unknown as WebContents

test('a missing or failed sample breaks a stable pair and the original state never shortcuts', async () => {
  const observations = ['same', 'same', 'same', 'changed', null, 'changed', 'changed', 'extra']
  const wc = page(async () => {
    const signal = observations.shift()
    if (signal === null) throw new Error('unavailable')
    return { document: 'original', signal }
  })
  const wait = await Effect.runPromise(watchPage(wc, { kind: 'tab' }, 1000))
  await Effect.runPromise(wait)
  expect(observations).toEqual(['extra'])
})

test('a newly expanded menu with no usable items can outlive the normal click budget', async () => {
  let reads = 0
  const wc = page(async () => {
    reads++
    return { document: 'original', signal: reads > 4 ? 'item' : null, pending: reads > 1 && reads <= 4 }
  })
  const wait = await Effect.runPromise(watchPage(wc, { kind: 'click', x: 10, y: 20 }, 130))
  await Effect.runPromise(wait)
  expect(reads).toBe(6)
})

test('ongoing movement, missing signals and a frozen probe keep the bounded fallback', async () => {
  let next = 0
  for (const sample of [Effect.sync(() => ++next), Effect.succeed(null), Effect.never]) {
    const started = performance.now()
    await Effect.runPromise(waitForStable(sample, 120))
    expect(performance.now() - started).toBeGreaterThanOrEqual(110)
    expect(performance.now() - started).toBeLessThan(1000)
  }
})

test('a redirect restarts the document check even when both pages have the same text length', async () => {
  const keys = ['loading', 'first', 'redirect', 'redirect', 'extra']
  const wc = page(async () => {
    const key = keys.shift()
    return key === 'loading' ? null : { key, size: 320 }
  })
  await Effect.runPromise(waitForDocument(wc))
  expect(keys).toEqual(['extra'])
})

test('Stop interrupts a pending document probe and leaves no polling loop', async () => {
  let reads = 0
  const signal = new AbortController()
  const wc = page(async () => {
    reads++
    setTimeout(() => signal.abort(), 1)
    return new Promise(() => {})
  })
  const stopped = await Effect.runPromiseExit(waitForDocument(wc), { signal: signal.signal })
  expect(stopped._tag).toBe('Failure')
  expect(reads).toBe(1)
})
