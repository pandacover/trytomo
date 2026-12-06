/**
 * Runs the last thing it was given once nothing new has come for `ms` (a settings page saving
 * shortly after the last change). `flush` runs it now: leaving the page mid-wait still saves.
 */
export const debounced = (ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let run: (() => void) | null = null
  const flush = () => {
    clearTimeout(timer)
    const f = run
    run = null
    f?.()
  }
  return {
    /** Something waits to run. */
    get waiting() {
      return run !== null
    },
    set(f: () => void) {
      clearTimeout(timer)
      run = f
      timer = setTimeout(flush, ms)
    },
    flush,
    cancel() {
      clearTimeout(timer)
      run = null
    }
  }
}
