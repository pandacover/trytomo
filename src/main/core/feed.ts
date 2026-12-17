import type { CoreEvent, CoreSnapshot } from '@shared/core'

// Structural events replace all queued text. Between them only send new text,
// at most once per 40 ms, regardless of how many providers are streaming.
export function coreFeed(snapshot: () => CoreSnapshot, send: (e: CoreEvent) => void) {
  let pending: ReturnType<typeof setTimeout> | undefined
  let full = false
  let seq = 0
  let from = 0
  const text = new Map<string, string>()
  const reset = () => {
    clearTimeout(pending)
    pending = undefined
    text.clear()
    full = false
  }
  const flush = () => {
    if (!pending) return
    const event = full ? snapshot() : { seq, from, append: [...text] }
    reset()
    send(event)
  }
  const schedule = () => { pending ??= setTimeout(flush, 40) }
  return {
    refresh() {
      full = true
      schedule()
    },
    stream(next: number, id: string, delta: string) {
      if (full) return
      if (!pending) from = next - 1
      seq = next
      text.set(id, (text.get(id) ?? '') + delta)
      schedule()
    },
    flush,
    dispose: reset
  }
}
