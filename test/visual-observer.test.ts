import { expect, test } from 'bun:test'
import { createVisualObserver } from '../src/main/computer/visual-observer'

test('idle time and decisions shorter than a polling interval require no reads', async () => {
  let reads = 0
  const observer = createVisualObserver({
    signal: new AbortController().signal, intervalMs: 2,
    async sample() { reads++ }
  })
  await Bun.sleep(10)
  observer.onDecision(true)
  observer.onDecision(false)
  await Bun.sleep(10)
  observer.stop()
  expect(reads).toBe(0)
})

test('a late capture is cancelled immediately and cannot overlap the next decision', async () => {
  const first = Promise.withResolvers<AbortSignal>()
  const next = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<void>()
  const attempt = new AbortController()
  let reads = 0
  const observer = createVisualObserver({
    signal: attempt.signal, intervalMs: 2,
    async sample(signal) {
      if (++reads === 1) {
        first.resolve(signal)
        await release.promise
      } else next.resolve(signal)
    }
  })
  observer.onDecision(true)
  observer.onDecision(true)
  const previous = await first.promise
  observer.onDecision(false)
  expect(previous.aborted).toBe(true)
  observer.onDecision(true)
  await Bun.sleep(10)
  expect(reads).toBe(1)
  release.resolve()
  const current = await next.promise
  expect(current.aborted).toBe(false)
  attempt.abort()
  expect(current.aborted).toBe(true)
  observer.onDecision(true)
  await Bun.sleep(10)
  expect(reads).toBe(2)
})

test('a failed read can recover and explicit stop is terminal even inside a sample', async () => {
  const recovered = Promise.withResolvers<AbortSignal>()
  let reads = 0
  const observer = createVisualObserver({
    signal: new AbortController().signal, intervalMs: 2,
    async sample(signal) {
      if (++reads === 1) throw new Error('transient capture failure')
      observer.stop()
      recovered.resolve(signal)
    }
  })
  observer.onDecision(true)
  expect((await recovered.promise).aborted).toBe(true)
  observer.onDecision(true)
  await Bun.sleep(10)
  expect(reads).toBe(2)
})

test('an already cancelled attempt never begins observing', async () => {
  let reads = 0
  const observer = createVisualObserver({
    signal: AbortSignal.abort(), intervalMs: 2,
    async sample() { reads++ }
  })
  observer.onDecision(true)
  await Bun.sleep(10)
  expect(reads).toBe(0)
})
