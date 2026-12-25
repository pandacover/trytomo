import { within } from '../bounded'
import type { Task } from '../agent/task'
import type { Action, Desktop, Frame } from './desktop'
import type { Diagnostics } from './diagnostics'
import { createVisualChangeDetector } from './visual-change'
import { createVisualObserver } from './visual-observer'
import { touchesChange, type VisualProposal } from './visual-target'

interface Revisions {
  task: Task
  invalidated(): AbortSignal
  sceneChanged(): void
  pause(): void
}

/** Samples supply a reason to refresh, never coordinates, instructions or proof of delivery. */
export function createVisualSteering(desktop: Desktop, signal: AbortSignal, check: () => void, revisions: Revisions,
  diagnostics?: Pick<Diagnostics, 'record'>) {
  const detector = createVisualChangeDetector({ overlays: true })
  let reference: AbortSignal | undefined
  let reading: Promise<void> | undefined
  let pointer: { x: number; y: number } | undefined

  // Even a probable overlay is relevant when the task explicitly concerns it.
  function requested(kind: 'tooltip' | 'status') {
    const pattern = kind === 'tooltip' ? /\b(tool[ -]?tips?|hover\w*|pop[ -]?ups?|overlays?)\b/i
      : /\b(mic(?:rophone)?s?|(?:un)?mut(?:e[ds]?|ing)|overlays?|status (?:icons?|indicators?))\b/i
    return revisions.task.snapshot.instructions.some(i => pattern.test(i.text))
  }

  function current(revision: AbortSignal) {
    return reference === revision && !revision.aborted && !signal.aborted
  }

  async function sample(revision: AbortSignal, decision?: AbortSignal) {
    check()
    if (!current(revision)) return
    const start = performance.now()
    // Cancelling a native command closes the helper. The attempt owns I/O.
    // A model response stops the timer, but only a new view or revision
    // retires evidence already in flight.
    let frame
    try {
      frame = await desktop.perform({ kind: 'look_at_screen', passive: true }, signal)
    } catch {
      // A failed poll cannot erase pending evidence or establish stability.
      return
    } finally {
      if (current(revision)) check()
    }
    if (!frame || !current(revision)) return
    const changed = await detector.changed(frame, revision)
    if (!current(revision)) return
    check()
    const overlay = detector.overlay()
    const replace = changed || (overlay && requested(overlay.kind))
    diagnostics?.record({ event: 'visual.sample', phase: !decision ? 'handoff' : decision.aborted ? 'late' : 'inference',
      durationMs: Math.round(performance.now() - start),
      result: changed ? 'changed' : detector.hasPending() ? 'pending' : overlay?.kind ??
        (detector.minorChanges().length ? 'minor' : 'quiet') })
    if (replace && current(revision)) revisions.sceneChanged()
  }

  const observer = createVisualObserver({
    signal,
    async sample(decision) {
      const revision = reference
      if (!revision || revision.aborted || decision.aborted) return
      reading = sample(revision, decision)
      try {
        await reading
      } finally {
        reading = undefined
      }
    }
  })

  async function handoff(proposal?: VisualProposal) {
    if (reading) await reading
    const revision = reference
    if (!proposal || !revision || !current(revision)) return
    const targetChanged = () => detector.minorChanges().some(box => touchesChange(proposal, box, false))
    if (detector.hasPending() || targetChanged()) {
      // One immediate confirmation only for unresolved evidence. A failed
      // confirmation or a second move leaves the original proposal stale.
      await sample(revision)
      if (!current(revision)) return
      check()
    }
    const overlay = detector.overlay()
    const reason = detector.hasPending() ? 'unsettled' : targetChanged() ? 'minor' : overlay?.kind
    if (!reason) return
    const refresh = !overlay || touchesChange(proposal, overlay.bounds, true)
    diagnostics?.record({ event: 'visual.preflight', reason, outcome: refresh ? 'refresh' : 'retain' })
    if (refresh && current(revision)) revisions.sceneChanged()
  }

  return {
    onPointer(action: Action) {
      pointer = 'x' in action ? { x: action.x, y: action.y }
        : action.kind === 'pointer_path' ? action.paths.at(-1)?.points.at(-1) : undefined
    },
    onFrame(frame: Frame) {
      reference = revisions.invalidated()
      detector.reset(frame, pointer)
      pointer = undefined
    },
    onDecision: observer.onDecision,
    async beforeTool(proposal?: VisualProposal) {
      if (!reading && (!proposal || (!detector.hasPending() && !detector.overlay() && !detector.minorChanges().length))) return
      // A wedged helper cannot safely accept the foreground command. Bound
      // only this handoff, leaving model inference and local Stop independent.
      await within(handoff(proposal), 2000, 'Passive desktop read', () => {
        if (!signal.aborted) revisions.pause()
      })
    },
    stop() {
      reference = undefined
      observer.stop()
      detector.reset()
    }
  }
}
