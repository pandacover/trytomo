// The decisions behind Tomo's handling of usage limits, kept pure so they can be tested: when a
// reply pauses and when it continues.
import type { LimitSignal } from '@shared/usage'

/** A reply continues this long after its limit resets, so the reset has surely happened. */
export const RESUME_MARGIN_MS = 15_000
/** Never sooner than this after it paused, so a limit that won't lift doesn't loop. */
export const MIN_PAUSE_MS = 60_000
/** With no reset time given, a paused reply tries again after this. */
export const UNKNOWN_RESET_PAUSE_MS = 5 * 60_000

/** Whether a reply that failed should pause instead: it hit a limit that extra usage didn't cover. */
export const shouldPause = (signal: LimitSignal | null) => signal !== null && signal.status === 'rejected' && !signal.usingOverage

export interface PauseTiming {
  marginMs: number
  minPauseMs: number
  unknownResetMs: number
}
export const PAUSE_TIMING: PauseTiming = { marginMs: RESUME_MARGIN_MS, minPauseMs: MIN_PAUSE_MS, unknownResetMs: UNKNOWN_RESET_PAUSE_MS }

/** When a reply paused at `signal` continues by itself. */
export const resumeAt = (signal: LimitSignal | null, now: number, t: PauseTiming = PAUSE_TIMING) => {
  const reset = signal?.resetsAt ?? null
  const at = reset === null ? now + t.unknownResetMs : reset + t.marginMs
  return Math.max(now + t.minPauseMs, at)
}

/** What a paused timer does when it fires: continue the reply, wait more, or nothing (cancelled). */
export const onTimer = (pause: { resumeAt: number } | null, now: number): 'resume' | 'wait' | 'gone' =>
  pause === null ? 'gone' : now + 1000 < pause.resumeAt ? 'wait' : 'resume'

/** The start of today, of 7 days ago and of this month, in local time: for summing dollars. */
export const costRanges = (now: number) => {
  const d = new Date(now)
  const today = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return { today, week: today - 6 * 86_400_000, month: new Date(d.getFullYear(), d.getMonth(), 1).getTime() }
}
