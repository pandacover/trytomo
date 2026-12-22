import { within } from '../bounded'
import type { Desktop, Frame } from './desktop'
import { createVisualChangeDetector } from './visual-change'
import { createVisualObserver } from './visual-observer'

interface Revisions {
  invalidated(): AbortSignal
  sceneChanged(): void
  pause(): void
}

/** Samples supply a reason to refresh, never coordinates, instructions or proof of delivery. */
export function createVisualSteering(desktop: Desktop, signal: AbortSignal, check: () => void, revisions: Revisions) {
  const detector = createVisualChangeDetector()
  let reference: AbortSignal | undefined
  let reading: Promise<void> | undefined

  const observer = createVisualObserver({
    signal,
    async sample(decision) {
      // An invalidated reference stays retired until the normal refresh has
      // obtained a new authorized frame, including during a native steer.
      const revision = reference
      if (!revision || revision.aborted) return
      check()
      if (decision.aborted || revision.aborted) return
      // Cancelling a native command closes the entire helper. Use the attempt
      // signal for I/O and discard a late result at the decision boundary.
      const capture = desktop.perform({ kind: 'look_at_screen', passive: true }, signal)
      reading = capture.then(() => {}, () => {})
      let frame
      try {
        frame = await capture
      } finally {
        reading = undefined
        if (!decision.aborted) check()
      }
      if (!frame || decision.aborted || revision.aborted) return
      const changed = await detector.changed(frame, decision)
      if (!changed || decision.aborted || revision.aborted) return
      check()
      if (!decision.aborted && !revision.aborted) revisions.sceneChanged()
    }
  })

  return {
    onFrame(frame: Frame) {
      reference = revisions.invalidated()
      detector.reset(frame)
    },
    onDecision(active: boolean) {
      observer.onDecision(active)
      if (!active) detector.clearPending()
    },
    async beforeTool() {
      if (!reading) return
      // A wedged helper cannot safely accept the foreground command. Bound
      // only this handoff, leaving model inference and local Stop independent.
      await within(reading, 2000, 'Passive desktop read', () => {
        if (!signal.aborted) revisions.pause()
      })
    },
    stop() {
      observer.stop()
      detector.reset()
    }
  }
}
