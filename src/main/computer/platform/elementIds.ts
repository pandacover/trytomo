/** How many ui_elements entries are kept, so ids from the last few lists still resolve. */
const MAX_KEPT = 2000

/**
 * The ui_elements id registry: ids are never reused, so an id from an older list still means the
 * same control or is reported stale. Keeps the most recent MAX_KEPT.
 */
export const makeElementIds = <E extends { id: number }>(max = MAX_KEPT) => {
  const kept = new Map<number, E>()
  let next = 1
  return {
    add: (els: ReadonlyArray<Omit<E, 'id'>>): E[] =>
      els.map((e) => {
        const el = { ...e, id: next++ } as E
        kept.set(el.id, el)
        if (kept.size > max) kept.delete(kept.keys().next().value!)
        return el
      }),
    get: (id: number): E => {
      const el = kept.get(id)
      if (!el) throw new Error(`Element ${id} is stale or unknown (not in a recent control list); call ui_elements again`)
      return el
    }
  }
}
