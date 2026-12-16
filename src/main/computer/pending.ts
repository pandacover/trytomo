import { Effect } from 'effect'
import { compareTarget } from './change'
import { type Control, sameField } from './control'
import type { Feedback } from './observation'
import type { FocusedControl, WindowInfo } from './platform/types'
import type { RecentFrames } from './recentFrames'
import type { ComputerTrace } from './trace'
import { sameContext } from './verification'
import type { decodeFrame } from './visual'

type Focus = Pick<FocusedControl, 'id' | 'scopeId' | 'type' | 'name'>

/** Private to one worker reply. A newer passive sample never changes the
 * observation behind a pending plan. Only a delivered read or a verified
 * step can move that boundary. */
export function pendingPlan(control: Control, frames: RecentFrames, trace?: ComputerTrace, decode?: typeof decodeFrame, owns = () => true) {
  let observed: { window: WindowInfo; field: Focus | null; version?: number } | undefined
  let dialog = false

  function bind(window: WindowInfo, field: Focus | null, visual = false) {
    const source = frames.source()
    observed = { window, field: field && { id: field.id, scopeId: field.scopeId, type: field.type, name: field.name },
      version: source?.version }
    dialog = false
    trace?.boundary('desktop', visual ? source?.at : undefined)
  }
  function forget() {
    observed = undefined
    frames.clear()
    if (owns()) control.forgetShot()
  }
  const sameSurface = (window: WindowInfo) => !!observed && sameContext(observed.window, window) &&
    !!window.modal === !!observed.window.modal && !dialog
  function keyboardValid(window: WindowInfo, field: Focus | null) {
    if (!observed) return true
    const prior = observed.field
    return sameSurface(window) && (prior ? !!field && sameField(prior, field) && prior.scopeId === field.scopeId &&
      prior.type === field.type && prior.name === field.name : !field)
  }
  const check = (name: string, args: Feedback) => Effect.gen(function* () {
    const prior = observed
    if (!prior || name === 'focus_window' || name === 'open' || name === 'reveal_file') return
    const window = yield* control.foreground()
    if (!sameSurface(window)) return 'The observed window or display changed, or a dialog appeared.'
    // Named controls are resolved independently. An unrelated focus change
    // does not invalidate a pointer target or a named field.
    const keyboard = name === 'press_keys' || (name === 'type_text' && args.element == null && !('target' in args))
    if (keyboard) {
      const field = yield* control.focused()
      if (!keyboardValid(window, field)) {
        trace?.change('focus')
        return 'Keyboard focus changed.'
      }
    }
    // Recompare only pixels the proposed press depends on. A crop does
    // not provide any new evidence about the rest of the window.
    const x = args.x ?? args.from_x, y = args.y ?? args.from_y
    const points = x != null && y != null ? [{ x, y }] : args.paths?.flatMap(path => path.points.slice(0, 1)) ?? []
    if (prior.version !== undefined && points.length && args.element == null) {
      const latest = frames.source()
      if (latest?.version !== prior.version) return 'The coordinate frame expired.'
      const current = yield* Effect.promise(() => frames.sample())
      if (!current || frames.latest() !== current || frames.source() !== latest) return 'The observed surface changed.'
      for (const point of points) {
        const press = yield* control.toScreen(point.x, point.y)
        const region = { x: press.x - 10, y: press.y - 10, width: 21, height: 21 }
        const source = frames.source(press)
        if (!source || compareTarget(source.shot, current.shot, region, decode) !== 'same')
          return 'The intended point changed or could not be verified.'
      }
    }
    if (prior !== observed) return 'The observation was replaced.'
  })
  return { bind, check, forget, keyboardValid, get bound() { return !!observed }, dialog: () => { dialog = true } }
}
export type PendingPlan = ReturnType<typeof pendingPlan>
