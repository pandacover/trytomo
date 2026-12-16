import { expect, test } from 'bun:test'
import { watchPageSignals, type PageSignals } from '../src/main/services/pageSignals'
import { until } from './teamKit'

const unchanged: PageSignals = { initiallyBusy: false, busy: false, dialog: false, focus: false, targets: [] }

for (const transition of ['stop', 'permission', 'owner', 'failure'] as const)
  test('a local probe is single-flight and drops late signals on ' + transition, async () => {
    const controller = new AbortController()
    const pending = Promise.withResolvers<PageSignals | null>()
    let reads = 0
    let allowed = true
    const changes: string[] = []
    watchPageSignals(controller.signal, () => allowed, async () => {
      reads++
      return pending.promise
    }, change => changes.push(change), 2)
    await until(() => !!reads)
    await Bun.sleep(10)
    expect(reads).toBe(1)
    if (transition === 'stop') controller.abort()
    if (transition === 'permission') allowed = false
    if (transition === 'failure') pending.reject(Error('lost page'))
    else pending.resolve(transition === 'owner' ? null : { ...unchanged, dialog: true })
    await Bun.sleep(10)
    expect(changes).toEqual([])
    expect(reads).toBe(1)
    controller.abort()
  })

test('emit only transition edges while a request is pending', async () => {
  const controller = new AbortController()
  const changes: string[] = []
  const loaded = { ...unchanged, targets: ['eabc-1'] }
  const dialog = { ...loaded, dialog: true, focus: true }
  const samples = [unchanged, { ...unchanged, busy: true }, loaded, loaded, dialog, dialog, unchanged]
  watchPageSignals(controller.signal, () => true, async () => samples.shift() ?? null, reason => changes.push(reason), 2)
  await until(() => !samples.length)
  controller.abort()
  expect(changes).toEqual(['loaded', 'target', 'dialog', 'focus'])
})
