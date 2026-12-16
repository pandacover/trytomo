import { Effect } from 'effect'

/** Probe as soon as input returns. Only the gap between samples needs a
 * delay. Shorten an observation wait only after two matching samples.
 * null means inconclusive and resets the pair. The deadline also bounds a
 * stalled probe. Stop interrupts both the sleeps and the probe, and no result
 * from this wait can authorize input or stand in for a verification. */
export const waitForStable = <A>(
  sample: Effect.Effect<A | null>,
  budget: number,
  matches: (a: A, b: A) => boolean = Object.is,
  interval = 45
) => {
  if (budget <= interval) return Effect.sleep(Math.max(0, budget))
  return Effect.gen(function* () {
    let last: A | null = null
    for (;;) {
      const next = yield* sample
      if (next != null && last != null && matches(last, next)) return
      last = next
      yield* Effect.sleep(interval)
    }
  }).pipe(Effect.timeout(budget), Effect.ignore)
}
