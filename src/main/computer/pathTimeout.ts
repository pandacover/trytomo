import type { PointerPath } from './paths'

// Sample times restart at zero for each stroke. Only time spent beyond the
// planned movement counts against the helper's normal response budget.
export function armPathTimeout(action: PointerPath | undefined, overheadMs: number, expire: (ms: number) => void) {
  const ms = (action?.paths ?? []).reduce((sum, path) => sum + path.points.at(-1)!.ms, overheadMs)
  let timer: ReturnType<typeof setTimeout>
  function arm(remaining: number) {
    // Node converts delays above a signed 32-bit integer into a 1 ms timer.
    const chunk = Math.min(remaining, 0x7fffffff)
    timer = setTimeout(() => remaining > chunk ? arm(remaining - chunk) : expire(ms), chunk)
  }
  arm(ms)
  return () => clearTimeout(timer)
}
