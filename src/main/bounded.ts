export class TimedOut extends Error {
  constructor(readonly what: string, readonly ms: number) {
    super(`${what} took longer than ${Math.round(ms / 1000)} s`)
    this.name = 'TimedOut'
  }
}

/** Run optional cleanup on timeout, without letting a cleanup error mask the timeout. */
export const within = <A>(p: PromiseLike<A>, ms: number, what: string, onTimeout?: () => void): Promise<A> =>
  new Promise<A>((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        onTimeout?.()
      } catch {}
      reject(new TimedOut(what, ms))
    }, ms)
    Promise.resolve(p).then(resolve, reject).then(() => clearTimeout(timer))
  })

/** `p`, or `fallback` after `ms` (for waits whose result is optional). */
export const orAfter = <A, B>(p: PromiseLike<A>, ms: number, fallback: B): Promise<A | B> =>
  within(p, ms, 'wait').catch((e: unknown) => {
    if (e instanceof TimedOut) return fallback
    throw e
  })
