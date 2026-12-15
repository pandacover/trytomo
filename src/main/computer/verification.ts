import { Effect } from 'effect'
import { z } from 'zod'
import { type Control, sameField, sameWindow } from './control'
import type { FocusedControl, UiElement, WindowInfo } from './platform/types'

export const expectation = z.object({
  window: z.string().trim().min(1).optional().describe('Exact expected foreground title or process'),
  focus: z.string().trim().min(1).optional().describe('Exact accessible name of the expected focused control'),
  element: z.number().int().positive().optional().describe('Previously listed control id for a live state check'),
  checked: z.boolean().optional(),
  selected: z.boolean().optional(),
  expanded: z.boolean().optional(),
  value: z.string().optional().describe('Exact non-sensitive text of the element or focused field')
}).strict().refine(e => {
  const state = e.checked != null || e.selected != null || e.expanded != null
  if (state && !e.element) return false
  if (e.element && !state && e.value == null) return false
  return !!(e.window || e.focus || e.element || e.value != null)
}, 'Specify a window, focus, field value or an element id with its expected state.').describe('Verify the expected result locally before continuing. A missing or mismatched state stops the batch.')
export type Expectation = z.infer<typeof expectation>
export type Verdict = 'verified' | 'mismatch' | 'unknown'

const exact = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export const compareState = (e: Expectation, w: WindowInfo, f: FocusedControl | null, el: UiElement | null): Verdict => {
  if (e.window && !exact(w.title, e.window) && !exact(w.process, e.window)) return 'mismatch'
  if (e.focus) {
    if (!f?.name) return 'unknown'
    if (!exact(f.name, e.focus)) return 'mismatch'
  }
  if (e.element && (!el || el.id !== e.element || el.disabled)) return 'unknown'
  for (const key of ['checked', 'selected', 'expanded'] as const) {
    if (e[key] === undefined) continue
    if (el?.[key] === undefined) return 'unknown'
    if (el[key] !== e[key]) return 'mismatch'
  }
  if (e.value !== undefined) {
    const field = e.element ? el : f
    if (field?.value == null || field.valueTruncated || field.value.endsWith('…')) return 'unknown'
    if (field.value !== e.value) return 'mismatch'
  }
  return 'verified'
}

const readState = (c: Control, e: Expectation) => Effect.gen(function* () {
  const field = e.focus || (!e.element && e.value != null) ? yield* c.focused() : null
  const el = e.element ? yield* c.elementState(e.element) : null
  return { field, el }
})

/** Remember the model's requested condition and the target identity only.
 * Do not retain the observed field contents or the control list. */
const recheck = (c: Control, e: Expectation, window: WindowInfo, identity: FocusedControl | null) =>
  (fg: WindowInfo) => Effect.gen(function* () {
    if (!sameWindow(window, fg)) return false
    const { field, el } = yield* readState(c, e)
    if (identity && (!field || !sameField(identity, field))) return false
    return compareState(e, fg, field, el) === 'verified'
  }).pipe(Effect.timeout(750), Effect.orElseSucceed(() => false))

/** Only live state can authorize the next call. Poll briefly for delayed UI updates.
 * Neither the actual field value nor the expected text is included in the verdict. */
export const verify = (c: Control, expected: Expectation, initial: WindowInfo | null, budget = 750) =>
  Effect.gen(function* () {
    const deadline = Date.now() + budget
    let delay = 30
    for (;;) {
      const w = yield* c.actualForeground()
      if (w.blocked || (!expected.window && initial && !sameWindow(initial, w))) return 'mismatch' as const
      const { field, el } = yield* readState(c, expected)
      const state = compareState(expected, w, field, el)
      if (state === 'verified') {
        c.rememberVerified(recheck(c, expected, w, field && { id: field.id, type: field.type, name: field.name }))
        return state
      }
      if (Date.now() + delay >= deadline) return state
      yield* Effect.sleep(delay)
      delay = Math.min(150, delay * 2)
    }
  }).pipe(Effect.timeout(budget), Effect.orElseSucceed(() => 'unknown' as const))

/** A changed, stable focus is useful evidence of readiness, never evidence of success.
 * Missing or unchanged focus falls back to the original settle budget. */
export const ready = (c: Control, previous: FocusedControl | null, budget: number) => {
  if (!previous || budget <= 60) return Effect.sleep(Math.max(0, budget))
  return Effect.gen(function* () {
    const deadline = Date.now() + budget
    let changed: FocusedControl | null = null
    const matches = (a: FocusedControl, b: FocusedControl) => a.id === b.id && a.type === b.type && a.name === b.name && a.value === b.value
    while (Date.now() < deadline) {
      yield* Effect.sleep(Math.min(45, Math.max(0, deadline - Date.now())))
      const now = yield* c.focused()
      if (now && changed && matches(now, changed)) return
      changed = now && !matches(previous, now) ? now : null
    }
  }).pipe(Effect.timeout(budget), Effect.ignore)
}
