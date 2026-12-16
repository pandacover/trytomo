import { waitForStable } from '../readiness'
import { exact, findTarget, liveTarget } from './targets'
import { Effect } from 'effect'
import { z } from 'zod'
import { type Control, sameField, sameRect, sameWindow } from './control'
import type { FocusedControl, UiElement, WindowInfo } from './platform/types'

const checks = z.object({
  window: z.string().trim().min(1).optional().describe('Exact expected foreground title or process'),
  focus: z.string().trim().min(1).optional().describe('Exact accessible name of the expected focused control'),
  element: z.number().int().positive().optional().describe('Previously listed control id for a live state check'),
  checked: z.boolean().optional(),
  selected: z.boolean().optional(),
  expanded: z.boolean().optional(),
  value: z.string().optional().describe('Exact non-sensitive text of the element or focused field')
}).strict()
export const expectation = checks.refine(e => {
  const state = e.checked != null || e.selected != null || e.expanded != null
  if (state && !e.element) return false
  if (e.element && !state && e.value == null) return false
  return !!(e.window || e.focus || e.element || e.value != null)
}, 'Specify a window, focus, field value or an element id with its expected state.').describe('Verify the expected result locally before continuing. A missing or mismatched state stops the batch.')
export const liveExpectation = checks.extend({
  target: liveTarget.describe('Wait for this unique control to appear and check any requested state on it.')
}).refine(e => !e.element && !e.focus && !e.window, 'Use the window scope on the target itself.')
export type Expectation = z.infer<typeof checks> & { target?: z.infer<typeof liveTarget> }
export type Verdict = 'verified' | 'mismatch' | 'unknown'


/** Compact evidence requires an identifiable, unchanged foreground and display. */
export const sameContext = (a: WindowInfo, b: WindowInfo) =>
  !!(a.id || a.title) && !a.blocked && !b.blocked && sameWindow(a, b) &&
  (a.displayId == null || a.displayId === b.displayId) &&
  (!a.bounds || (!!b.bounds && sameRect(a.bounds, b.bounds))) &&
  (!a.screen || (!!b.screen && sameRect(a.screen, b.screen)))

export const compareState = (e: Expectation, w: WindowInfo, f: FocusedControl | null, el: UiElement | null): Verdict => {
  if (e.window && !exact(w.title, e.window) && !exact(w.process, e.window)) return 'mismatch'
  if (e.focus) {
    if (!f?.name) return 'unknown'
    if (!exact(f.name, e.focus)) return 'mismatch'
  }
  if (e.target && (!el || el.disabled)) return 'unknown'
  if (e.element && (!el || el.id !== e.element || el.disabled)) return 'unknown'
  for (const key of ['checked', 'selected', 'expanded'] as const) {
    if (e[key] === undefined) continue
    if (el?.[key] === undefined) return 'unknown'
    if (el[key] !== e[key]) return 'mismatch'
  }
  if (e.value !== undefined) {
    const field = e.element || e.target ? el : f
    if (field?.value == null || field.valueTruncated || field.value.endsWith('…')) return 'unknown'
    if (field.value !== e.value) return 'mismatch'
  }
  return 'verified'
}

const readState = (c: Control, e: Expectation, w: WindowInfo) => Effect.gen(function* () {
  if (e.target) return { field: null, el: yield* findTarget(c, e.target, w) }
  const field = e.focus || (!e.element && e.value != null) ? yield* c.focused() : null
  const el = e.element ? yield* c.elementState(e.element) : null
  return { field, el }
})

/** Remember the model's requested condition and the target identity only.
 * Do not retain the observed field contents or the control list. */
const recheck = (c: Control, e: Expectation, window: WindowInfo, identity: FocusedControl | null) =>
  (fg: WindowInfo) => Effect.gen(function* () {
    if (!sameContext(window, fg)) return false
    const { field, el } = yield* readState(c, e, fg)
    if (identity && (!field || !sameField(identity, field))) return false
    const end = yield* c.actualForeground()
    return sameContext(fg, end) && compareState(e, end, field, el) === 'verified'
  }).pipe(Effect.timeout(e.target ? 3000 : 750), Effect.orElseSucceed(() => false))

/** Only live state can authorize the next call. Poll briefly for delayed UI updates.
 * Neither the actual field value nor the expected text is included in the verdict. */
export const verify = (c: Control, expected: Expectation, initial: WindowInfo | null, budget = 750) =>
  Effect.gen(function* () {
    const deadline = Date.now() + budget
    let delay = 30
    for (;;) {
      const w = yield* c.actualForeground()
      if (expected.target && w.modal) return 'mismatch' as const
      if (w.blocked || !(w.id || w.title)) return 'unknown' as const
      // A changed owner must be an explicitly requested new destination.
      // The old process or title could also describe a new dialog.
      if (initial && !sameContext(initial, w)) {
        const target = expected.window
        if (!target || exact(initial.process, target) || exact(initial.title, target) ||
          !(exact(w.title, target) || exact(w.process, target))) return 'mismatch' as const
      }
      const { field, el } = yield* readState(c, expected, w)
      const state = compareState(expected, w, field, el)
      if (state === 'verified') {
        const end = yield* c.actualForeground()
        if (!sameContext(w, end) || compareState(expected, end, field, el) !== 'verified') return 'mismatch' as const
        c.rememberVerified(recheck(c, expected, w, field && { id: field.id, type: field.type, name: field.name }))
        return state
      }
      if (Date.now() + delay >= deadline) return state
      yield* Effect.sleep(delay)
      delay = Math.min(150, delay * 2)
    }
  }).pipe(Effect.timeout(budget), Effect.orElseSucceed(() => 'unknown' as const))

const sameFocus = (a: FocusedControl, b: FocusedControl) =>
  a.id === b.id && a.type === b.type && a.name === b.name && a.value === b.value && a.valueTruncated === b.valueTruncated

/** A window switch has a known destination. Wait for that native window, even
 * on platforms with no field reader. Otherwise require a stable focus change. */
export const ready = (c: Control, previous: FocusedControl | null, budget: number, target?: WindowInfo) => {
  if (target?.id && !target.blocked && c.canReadForeground) {
    const window = c.actualForeground().pipe(
      Effect.map(w => !w.blocked && sameWindow(target, w) ? w.id ?? null : null),
      Effect.orElseSucceed(() => null)
    )
    return waitForStable(window, budget)
  }
  if (!previous) return Effect.sleep(Math.max(0, budget))
  const field = Effect.suspend(c.focused).pipe(
    Effect.map(f => f && (f.id || f.name) && !sameFocus(previous, f) ? f : null)
  )
  return waitForStable(field, budget, sameFocus)
}
