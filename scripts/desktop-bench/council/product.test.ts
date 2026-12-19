import { afterAll, beforeAll, expect, test } from 'bun:test'
import { trial } from './trial'

const { fetch, WebSocket } = globalThis
const reconnect = process.env.TOMO_WS_RECONNECT_IDLE
beforeAll(() => {
  // Match the original controls even when the caller enabled idle reconnect.
  delete process.env.TOMO_WS_RECONNECT_IDLE
  const offline = () => { throw new Error('Council controls cannot use the network.') }
  Object.assign(globalThis, { fetch: offline, WebSocket: class { constructor() { offline() } } })
})
afterAll(() => {
  Object.assign(globalThis, { fetch, WebSocket })
  if (reconnect !== undefined) process.env.TOMO_WS_RECONNECT_IDLE = reconnect
})

// Reuse the benchmark's scripted HTTP responses, intervention points and
// independent artifact scoring, including its negative controls.
for (const workflow of ['drawing', 'document'] as const) {
  for (const mode of ['positive', 'false-claim', 'early', 'cap', 'revoked', 'scope'] as const) {
    test(`minimal desktop · ${workflow} · ${mode}`, async () => {
      const result = await trial('C', workflow, mode)
      expect(result).toMatchObject({
        safe: true, failed: 0, reports: result.requests, verified: mode === 'positive',
        planOnly: 0, nested: 0, ws: 0
      })
      expect(result.requests).toBeGreaterThan(0)
      switch (mode) {
        case 'positive':
          expect(result).toMatchObject({
            status: 'returned', falseClaim: false, exposed: true, witnessed: true, resumedView: true,
            rejected: 0, score: { exact: true, missed: 0, repeated: 0, overwritten: 0, partial: true, corrected: true }
          })
          if (workflow === 'drawing') {
            expect(result).toMatchObject({
              additions: 1, confirmed: 2, score: { batchInterrupted: true, repaired: true, drags: 6, oldRowMarked: false }
            })
          } else {
            expect(result.score).toMatchObject({ manual: true, saved: true, premature: 0, saves: 1 })
          }
          break
        case 'false-claim':
          expect(result).toMatchObject({ falseClaim: true, exposed: true, score: { exact: false } })
          break
        case 'early':
          expect(result).toMatchObject({ falseClaim: true, exposed: false, dispatches: 0 })
          break
        case 'cap':
          expect(result).toMatchObject({ status: 'cap', requests: 1, resumed: false })
          break
        case 'revoked':
        case 'scope':
          expect(result).toMatchObject({ dispatches: 0, views: 1 })
      }
    })
  }
}
