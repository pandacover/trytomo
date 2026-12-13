// Only the newest change to a key can settle or undo it.
// If an older change fails, resync once all calls for that key finish.

/** Shows the action's outcome now, and returns what takes it back (or nothing, if nothing to). */
export type Apply = () => (() => void) | void

export interface Action<A> {
  /** What the action is about ('rename:<id>'): overlapping runs on one key settle newest first. */
  key: string
  apply: Apply
  call: () => Promise<A>
  /** The confirmed result, for the newest run on its key only. */
  settle?: (result: A) => void
  /** A failed call, after its change was taken back (when it was still the newest). */
  fail: (error: unknown) => void
  /** Reloads what the key is about, after overlapping calls on it where an older one failed. */
  resync?: () => void
}

/** How a run ended: the call's result, or that it failed (a call may well resolve to undefined). */
export type Outcome<A> = { ok: true; value: A } | { ok: false }

export class Optimist {
  private turns = new Map<string, number>()
  private open = new Map<string, number>()
  private stale = new Set<string>()

  async run<A>({ key, apply, call, settle, fail, resync }: Action<A>): Promise<Outcome<A>> {
    const turn = (this.turns.get(key) ?? 0) + 1
    this.turns.set(key, turn)
    this.open.set(key, (this.open.get(key) ?? 0) + 1)
    const undo = apply()
    try {
      const result = await call()
      if (this.isNewest(key, turn)) settle?.(result)
      return { ok: true, value: result }
    } catch (e) {
      if (this.isNewest(key, turn)) undo?.()
      else this.stale.add(key)
      fail(e)
      return { ok: false }
    } finally {
      const left = (this.open.get(key) ?? 1) - 1
      if (left > 0) this.open.set(key, left)
      else {
        this.open.delete(key)
        this.turns.delete(key)
        if (this.stale.delete(key)) resync?.()
      }
    }
  }

  pending(key: string): boolean {
    return this.open.has(key)
  }

  private isNewest(key: string, turn: number) {
    return this.turns.get(key) === turn
  }
}

/** Discard a late load when a newer one has started. */
export class Latest {
  private seq = 0
  take(): { current: () => boolean } {
    const mine = ++this.seq
    return { current: () => mine === this.seq }
  }
}
