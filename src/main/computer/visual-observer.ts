interface VisualObserverOptions {
  signal: AbortSignal
  /** Check this decision's signal again before publishing a sample. */
  sample(signal: AbortSignal): Promise<void>
  intervalMs?: number
}

/** The decision already has an observation. Leave a gap before each additional read. */
export function createVisualObserver({ signal, sample, intervalMs = 250 }: VisualObserverOptions) {
  let stopped = signal.aborted
  let decision: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let sampling = false

  function schedule() {
    if (!decision || sampling) return
    const current = decision.signal
    timer = setTimeout(async () => {
      if (current.aborted) return
      timer = undefined
      sampling = true
      try {
        await sample(current)
      } catch {
        // A failed passive read supplies no evidence. Keep the normal decision running.
      } finally {
        sampling = false
        // A new decision may have started while the old capture was winding down.
        schedule()
      }
    }, intervalMs)
    timer.unref()
  }

  function onDecision(active: boolean) {
    if (active) {
      if (stopped || decision) return
      decision = new AbortController()
      schedule()
    } else {
      clearTimeout(timer)
      timer = undefined
      const previous = decision
      decision = undefined
      previous?.abort()
    }
  }

  function stop() {
    stopped = true
    signal.removeEventListener('abort', stop)
    onDecision(false)
  }

  if (!stopped) signal.addEventListener('abort', stop, { once: true })
  return { onDecision, stop }
}
