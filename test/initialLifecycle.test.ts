import { expect, mock, test } from 'bun:test'
import { startObservation, type InitialProvider } from '../src/main/agent/initialObservation'
import { ComputerTrace } from '../src/main/computer/trace'

const provider = (prepare: InitialProvider['prepare']): InitialProvider => ({ source: 'browser', prepare })

test('a cancelled worker never starts a speculative read', async () => {
  const prepare = mock(async () => null)
  const initial = startObservation(provider(prepare), AbortSignal.abort())
  expect(await initial.take()).toBeUndefined()
  expect(prepare).not.toHaveBeenCalled()
})

test('timeout drops late preparation without reading it or leaving a reservation', async () => {
  const trace = new ComputerTrace()
  const delayed = Promise.withResolvers<Awaited<ReturnType<InitialProvider['prepare']>>>()
  const discarded = Promise.withResolvers<void>()
  const read = mock(async () => 'late')
  const discard = mock(() => discarded.resolve())
  const initial = startObservation(provider(() => delayed.promise), new AbortController().signal, trace, 10)
  expect(await initial.take()).toBeUndefined()
  expect(trace.finish().initialRead?.result).toBe('timeout')
  delayed.resolve({ read, discard })
  await discarded.promise
  initial.close()
  expect(discard).toHaveBeenCalledTimes(1)
  expect(read).not.toHaveBeenCalled()
  expect(await initial.take()).toBeUndefined()
})

for (const reason of ['close', 'abort'] as const) {
  test(reason + ' interrupts a pending validation and discards exactly once', async () => {
    const parent = new AbortController()
    const validating = Promise.withResolvers<AbortSignal>()
    const result = Promise.withResolvers<string>()
    const discard = mock(() => {})
    const initial = startObservation(provider(async signal => ({
      read: () => {
        validating.resolve(signal)
        return result.promise
      },
      discard
    })), parent.signal, undefined, 60_000)
    const pending = initial.take()
    const signal = await validating.promise
    if (reason === 'close') initial.close()
    else parent.abort()
    expect(signal.aborted).toBe(true)
    expect(await pending).toBeUndefined()
    result.resolve('late')
    initial.close()
    expect(discard).toHaveBeenCalledTimes(1)
    expect(await initial.take()).toBeUndefined()
  })
}

test('a stale observation releases its reservation and records no useful observation', async () => {
  const trace = new ComputerTrace()
  const discard = mock(() => {})
  const initial = startObservation(provider(async () => ({ read: async () => null, discard })),
    new AbortController().signal, trace)
  expect(await initial.take()).toBeUndefined()
  initial.close()
  expect(discard).toHaveBeenCalledTimes(1)
  expect(trace.finish()).toMatchObject({ initialRead: { result: 'stale' }, firstObservationMs: null })
})

test('only the first concurrent request receives an observation', async () => {
  const read = mock(async () => 'current')
  const discard = mock(() => {})
  const initial = startObservation(provider(async () => ({ read, discard })), new AbortController().signal)
  expect(await Promise.all([initial.take(), initial.take()])).toEqual(['current', undefined])
  initial.close()
  expect(read).toHaveBeenCalledTimes(1)
  expect(discard).not.toHaveBeenCalled()
})
