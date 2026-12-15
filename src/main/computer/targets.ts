import { Effect } from 'effect'
import { z } from 'zod'
import { ControlError, type Control, sameWindow } from './control'
import type { UiElement, WindowInfo } from './platform/types'

const name = z.string().trim().min(1)
export const liveTarget = z.object({
  process: name.describe('Exact foreground process from the observation'),
  window: name.optional().describe('Also require this exact window title'),
  role: name.describe('Exact accessibility type, e.g. Button, Edit or TextField'),
  // Both hosts clip accessible names at 120 characters.
  label: name.max(119).describe('Exact accessible name, unique within this window')
}).strict()
export type LiveTarget = z.infer<typeof liveTarget>
export const exact = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
export const sameTarget = (a: LiveTarget, b: LiveTarget) =>
  exact(a.role, b.role) && exact(a.label, b.label) && exact(a.process, b.process) && exact(a.window ?? '', b.window ?? '')

const matches = (e: UiElement, t: LiveTarget) => exact(e.type, t.role) && exact(e.name, t.label)
const inScope = (w: WindowInfo, t: LiveTarget) => !w.blocked && !w.modal && exact(w.process, t.process) && (!t.window || exact(w.title, t.window))

/** Both platforms prefer an exact title to an app name and otherwise allow
 * a partial title. A named switch must have one exact destination. */
export const switchTarget = (c: Control, title: string, t: LiveTarget) => Effect.gen(function* () {
  const windows = yield* c.windows()
  const titles = windows.filter(w => exact(w.title, title))
  const hits = titles.length ? titles : windows.filter(w => exact(w.process, title))
  const destination = hits[0]
  if (hits.length !== 1 || !destination || !inScope(destination, t))
    return yield* new ControlError({ message: 'Missing or ambiguous window. Check list_windows before switching.' })
  const current = yield* c.focusWindow(title)
  if (!sameWindow(destination, current) || !inScope(current, t))
    return yield* new ControlError({ message: 'The destination window changed during the switch.' })
  return current
})

/** Only absence can be transient. Never poll away ambiguity or a change of app.
 * Search the active window, never a background window with a similar title. */
export const findTarget = (c: Control, t: LiveTarget, window: WindowInfo) => Effect.gen(function* () {
  if (!c.controls || !inScope(window, t)) return yield* new ControlError({ message: 'The requested window is unavailable or blocked.' })
  const tree = yield* c.uiTree(400, undefined, t.label)
  if (!sameWindow(window, tree.window) || !inScope(tree.window, t) || tree.elements.some(e => /^(?:alert)?dialog$|^sheet$/i.test(e.type)))
    return yield* new ControlError({ message: 'Window changed or a dialog appeared. Inspect before continuing.' })
  const hits = tree.elements.filter(e => matches(e, t))
  if (tree.truncated || hits.length > 1)
    return yield* new ControlError({ message: 'Ambiguous target or incomplete control list. Inspect before continuing.' })
  const match = hits[0]
  if (!match) return null
  if (match.disabled) return yield* new ControlError({ message: 'The requested control is disabled.' })
  return match
})

/** Runs inside input preflight, after permission, focus restoration and any
 * previous postcondition. A stale id or changed label is never a pixel fallback. */
export const resolveInput = (c: Control, t: LiveTarget, remember: (w: WindowInfo) => void, appears?: LiveTarget) =>
  (window: WindowInfo) => Effect.gen(function* () {
    remember(window)
    // A control that was already present is no evidence a click succeeded.
    if (appears && inScope(window, appears) && (yield* findTarget(c, appears, window)))
      return yield* new ControlError({ message: 'The expected control is already visible. No click sent. Review the current state.' })
    const hit = yield* findTarget(c, t, window)
    if (!hit) return yield* new ControlError({ message: 'The requested control is missing.' })
    const el = yield* c.elementState(hit.id)
    if (!el || el.id !== hit.id || el.disabled || !matches(el, t))
      return yield* new ControlError({ message: 'The requested control changed during resolution.' })
    const actual = yield* c.actualForeground()
    if (!sameWindow(window, actual) || !inScope(actual, t))
      return yield* new ControlError({ message: 'The active window changed during resolution.' })
    return el
  })
