import { Effect } from 'effect'
import type { TransientObservation } from '../agent/module'
import { compareTarget, imageRect } from './change'
import type { Control } from './control'
import type { ScreenRect, Screenshot } from './platform/types'
import type { RecentFrames } from './recentFrames'
import type { ComputerTrace } from './trace'
import type { decodeFrame } from './visual'

function crop(shot: Screenshot, area: ScreenRect) {
  if (!process.versions.electron) return
  const { nativeImage } = require('electron') as typeof import('electron')
  const image = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64'))
  if (image.isEmpty()) return
  const bytes = image.crop(area).toJPEG(85)
  if (!bytes.length || bytes.length >= Buffer.byteLength(shot.data, 'base64')) return
  return { mime: 'image/jpeg' as const, data: bytes.toString('base64') }
}

/** Queuing an observation retains no pixels and makes no model request.
 * Only the HTTP client can consume it, once, after credential lookup. */
export function frameFeedback(frames: RecentFrames, control: Control, trace?: ComputerTrace,
  decode?: typeof decodeFrame, encode = crop, plan?: import('./pending').PendingPlan) {
  let pending: { since: number; area?: ScreenRect; generation: number } | undefined
  function request(since: number, area?: ScreenRect) {
    if (!frames.active) return false
    pending = { since, area, generation: frames.generation }
    frames.watch(area)
    return true
  }
  async function take(): Promise<TransientObservation | undefined> {
    const selection = pending
    pending = undefined
    if (!selection || selection.generation !== frames.generation || !frames.active) return
    // Recheck the native owner, protected fields and access after any wait.
    const lease = frames.signal
    if (!lease) return
    const signal = AbortSignal.any([lease, AbortSignal.timeout(500)])
    const result = await Effect.runPromise(Effect.gen(function* () {
      const field = yield* control.focused()
      if (frames.generation !== selection.generation) return
      let frame = yield* Effect.promise(() => frames.sample())
      // A capture in flight when input ended is not a postcondition.
      if (frame && frame.at < selection.since && frames.generation === selection.generation)
        frame = yield* Effect.promise(() => frames.sample())
      return { field, frame }
    }), { signal }).catch(() => undefined)
    if (!result || signal.aborted) return
    const { frame, field } = result
    if (!frame || frame.at < selection.since || selection.generation !== frames.generation || frames.latest() !== frame) return
    const { shot } = frame
    const before = frames.source()
    const previous = frames.previous()
    const { area } = selection
    if (area && !shot.window.dialogHint && !frames.cropped && before && previous && previous.at >= selection.since &&
        compareTarget(before.shot, shot, area, decode) === 'changed' &&
        compareTarget(previous.shot, shot, area, decode) === 'same') {
      const rect = imageRect(shot, area)
      const image = rect && encode(shot, rect)
      if (image && rect) {
        trace?.observation()
        frames.pin(frame, area)
        plan?.bind(shot.window, field, true)
        return { image, discard: plan?.forget, text: `Changed region at (${rect.x}, ${rect.y}), ${rect.width}x${rect.height}, in the prior ${shot.imageWidth}x${shot.imageHeight} frame. Add this offset to crop coordinates. Check the result before continuing.` }
      }
    }
    frames.pin(frame)
    control.adopt(shot)
    plan?.bind(shot.window, field, true)
    trace?.observation()
    return {
      text: `Current active window, ${shot.imageWidth}x${shot.imageHeight}. Use this full frame for coordinates. Check what already happened before acting.`,
      image: { mime: shot.mime, data: shot.data }, discard: plan?.forget
    }
  }
  return { request, take: () => take().catch(() => undefined) }
}
