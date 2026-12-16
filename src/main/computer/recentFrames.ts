import { detectChange, type Change } from './change'
import type { decodeFrame } from './visual'
import { sameRect, SHOT_WIDTH } from './control'
import { visibleArea, type Platform, type ScreenRect, type Screenshot, type WindowInfo } from './platform/types'
import { sameContext } from './verification'

export const FRAME_INTERVAL = 80
export const MAX_FRAME_CHARS = 2 * 1024 * 1024
export const FRAME_LIMIT = 3

export interface LocalFrame {
  readonly shot: Screenshot
  readonly version: number
  /** Earliest possible exposure, so age includes capture and encoding. */
  readonly at: number
}

/** A capability private to one reply. Never put this in the shared platform,
 * activity, or trace. Revoking a lease also invalidates outstanding captures. */
export function recentFrames(platform: Platform, allowed: () => boolean, options: {
  decode?: typeof decodeFrame
  changed?: (reason: Change, version: number, blocking?: boolean) => void
} = {}) {
  let target: ScreenRect | undefined
  let version = 0
  let generation = 0
  // One full reference and at most one newer regional update.
  let source: LocalFrame | undefined
  let update: { area: ScreenRect; frame: LocalFrame } | undefined
  let lease: { window: WindowInfo; area: ScreenRect; signal: AbortSignal } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<LocalFrame | undefined> | undefined
  const frames: LocalFrame[] = []

  function clear() {
    clearTimeout(timer)
    lease?.signal.removeEventListener('abort', clear)
    lease = undefined
    generation++
    source = undefined
    update = undefined
    frames.length = 0
    target = undefined
  }
  function active() {
    if (!lease) return
    try {
      if (!lease.signal.aborted && allowed()) return lease
    } catch { /* No permission verdict. */ }
    clear()
  }
  function schedule(delay: number) {
    clearTimeout(timer)
    timer = setTimeout(() => void sample(), delay)
    timer.unref?.()
  }
  async function capture(scope: NonNullable<typeof lease>) {
    const at = performance.now()
    try {
      // Only native window capture is permitted here. The platform verifies
      // window identity, display and protected controls without taking focus.
      const shot = await platform.screenshot(SHOT_WIDTH, { observation: scope.window, cursor: false, maxHeight: 1024 })
      if (active() !== scope) return
      if (shot.window.modal) {
        options.changed?.('dialog', ++version, true)
        clear()
        return
      }
      if (!sameContext(scope.window, shot.window) || !sameRect(scope.area, shot.screen) ||
          !shot.data || shot.data.length > MAX_FRAME_CHARS || shot.cursor ||
          !(shot.imageWidth > 0 && shot.imageWidth <= SHOT_WIDTH && shot.imageHeight > 0 && shot.imageHeight <= 1024)) {
        clear()
        return
      }
      const frame = { at, version: ++version, shot }
      const last = frames.at(-1)
      const change = last && detectChange(last.shot, shot, target, options.decode)
      if (frames.length === FRAME_LIMIT) frames.shift()
      frames.push(frame)
      if (change) options.changed?.(change, version)
      return frame
    } catch {
      // A refusal, protected content, changed owner or failed capture ends
      // this stream. A new authorized observation can start a different one.
      if (active() === scope) {
        clear()
        // Native dialogs often get their own window, refusing capture of
        // the old one. Read only foreground metadata in that case.
        const front = await platform.foreground().catch(() => null)
        if (!lease && !scope.signal.aborted && front?.modal && allowed()) options.changed?.('dialog', ++version, true)
      }
    }
  }
  function sample(): Promise<LocalFrame | undefined> {
    const scope = active()
    if (!scope) return Promise.resolve(undefined)
    if (pending) return pending.then(frame => frame && scope === active() && frames.includes(frame) ? frame : undefined)
    clearTimeout(timer)
    const start = performance.now()
    pending = capture(scope).finally(() => {
      pending = undefined
      if (active()) schedule(Math.max(10, FRAME_INTERVAL - (performance.now() - start)))
    })
    return pending
  }
  function start(window: WindowInfo, signal: AbortSignal) {
    clear()
    const area = visibleArea(window)
    if (signal.aborted || !allowed() || !area || !window.id || window.blocked || window.modal || platform.name === 'linux') return
    lease = { window: structuredClone(window), area, signal }
    signal.addEventListener('abort', clear, { once: true })
    schedule(0)
  }
  function latest(maxMs = 250) {
    const frame = active() && frames.at(-1)
    if (frame && performance.now() - frame.at <= maxMs) return frame
  }
  const watch = (area?: ScreenRect) => { target = area }
  return {
    start, clear, sample, latest, watch,
    get signal() { return active()?.signal },
    get generation() { return generation },
    get active() { return !!active() },
    get size() { return active() ? frames.length : 0 },
    previous: () => active() && frames.at(-2),
    get cropped() { return !!active() && !!update },
    source(point?: { x: number; y: number }) {
      if (!active()) return
      if (!update) return source
      const r = update.area
      if (point && (point.x < r.x || point.x >= r.x + r.width || point.y < r.y || point.y >= r.y + r.height)) return source
      return update.frame
    },
    pin(frame: LocalFrame, area?: ScreenRect) {
      if (!active() || !frames.includes(frame)) return
      if (area) update = { area, frame }
      else {
        source = frame
        update = undefined
      }
    }
  }
}

export type RecentFrames = ReturnType<typeof recentFrames>
