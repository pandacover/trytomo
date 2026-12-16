import { Effect } from 'effect'
import { type Control, sameField, sameRect } from './control'
import type { FocusedControl, ScreenRect, UiElement, WindowInfo } from './platform/types'
import { sameContext, type Expectation } from './verification'
import { compareCrops, type decodeFrame } from './visual'

/** Action arguments that can narrow feedback. None of these imply a postcondition. */
export interface Feedback {
  scope?: WindowInfo
  timeout_ms?: number
  screenshot?: boolean
  expect?: Expectation
  inspect?: ScreenRect
  shouldCapture?: () => boolean
  element?: number
  submit?: boolean
  text?: string
  combo?: string
  paths?: Array<{ points: Array<{ x: number; y: number }> }>
  x?: number
  y?: number
  double?: boolean
  triple?: boolean
  from_x?: number
  from_y?: number
  to_x?: number
  to_y?: number
}

// A selection or short stroke has a local footprint. Navigation, scrolling,
// menus and large gestures need the surrounding screen.
export const localArea = (name: string, o: Feedback): ScreenRect | undefined => {
  if (name === 'click' && !o.element && (o.double || o.triple) && o.x != null && o.y != null)
    return { x: o.x - 112, y: o.y - 36, width: 224, height: 72 }
  const { from_x: x, from_y: y, to_x: u, to_y: v } = o
  if (name !== 'drag' || x == null || y == null || u == null || v == null) return
  const dx = Math.abs(x - u), dy = Math.abs(y - v)
  if (Math.max(dx, dy) < 8 || dx > 240 || dy > 144) return
  return { x: Math.min(x, u) - 32, y: Math.min(y, v) - 32, width: dx + 64, height: dy + 64 }
}

const complete = (field: FocusedControl | UiElement) =>
  field.value != null && !field.valueTruncated && !field.value.endsWith('…')

/** Report a stable live delta, never echo field contents or infer success from it. */
export const trackChange = (c: Control, name: string, o: Feedback) => Effect.gen(function* () {
  if (!c.controls || o.submit) return null
  const tab = name === 'press_keys' && /^(shift\+)?tab$/i.test(o.combo ?? '')
  const typing = name === 'type_text'
  const id = o.element
  if (!tab && !typing && !(name === 'click' && id != null)) return null
  const window = c.lastWindow() ?? (yield* c.foreground())
  if (id != null) {
    const before = yield* c.elementState(id)
    if (!before || before.disabled || before.id !== id) return null
    // A stateless button has no local delta to wait for. Let the caller
    // watch for a focus change instead.
    if (!(typing && complete(before)) &&
      ![before.checked, before.selected, before.expanded].some(state => typeof state === 'boolean')) return null
    return {
      window,
      sample: () => Effect.gen(function* () {
        const now = yield* c.elementState(id)
        if (!now || now.disabled || now.id !== id || now.name !== before.name || now.type !== before.type) return null
        const changes: string[] = []
        for (const key of ['checked', 'selected', 'expanded'] as const) {
          if (typeof before[key] === 'boolean' && typeof now[key] === 'boolean' && now[key] !== before[key])
            changes.push(`${key}: ${before[key]} → ${now[key]}`)
        }
        if (typing && complete(before) && complete(now) && before.value !== now.value) changes.push('value changed')
        return changes.length ? { text: `Control ${id}: ${changes.join(', ')}.`, value: now.value } : 'unchanged' as const
      })
    }
  }
  const before = yield* c.focused()
  if (!before?.id || (typing && !complete(before))) return null
  return {
    window,
    sample: () => Effect.gen(function* () {
      const now = yield* c.focused()
      if (!now?.id) return null
      if (tab && !sameField(before, now) && now.name)
        return { text: `Focus moved to ${now.type} "${now.name}".`, value: now.id }
      if (!sameField(before, now) || before.type !== now.type || before.name !== now.name || (typing && !complete(now))) return null
      if (typing && before.value !== now.value) return { text: 'Focused field value changed.', value: now.value }
      return 'unchanged' as const
    })
  }
}).pipe(Effect.timeout(250), Effect.orElseSucceed(() => null))

/** Poll an unchanged control within the settle budget. Once a change appears,
 * a disappearing target or a second transition requires the full context. */
export const stableChange = (c: Control, watch: NonNullable<Effect.Success<ReturnType<typeof trackChange>>>, budget: number) =>
  Effect.gen(function* () {
    let first = yield* watch.sample()
    while (first === 'unchanged') {
      yield* Effect.sleep(45)
      first = yield* watch.sample()
    }
    if (!first) return null
    yield* Effect.sleep(45)
    const last = yield* watch.sample()
    if (!last || last === 'unchanged' || last.text !== first.text || last.value !== first.value) return null
    return sameContext(watch.window, yield* c.actualForeground()) ? last.text : null
  }).pipe(Effect.timeout(budget), Effect.orElseSucceed(() => null))

type Zoom = Effect.Success<ReturnType<Control['zoom']>>

export interface CaptureShield {
  readonly leadMs: number
  readonly hold: () => () => void
}

export const withShield = <A, E>(shield: CaptureShield | undefined, capture: Effect.Effect<A, E>) =>
  shield ? Effect.acquireUseRelease(Effect.sync(shield.hold), () => capture, release => Effect.sync(release)) : capture

/** Check the owner both in the samples and after capture. A dialog can appear
 * outside the crop or while the host is encoding the final sample. */
export const changedRegion = (c: Control, window: WindowInfo, first: Zoom, decode?: typeof decodeFrame, shield?: CaptureShield) =>
  Effect.gen(function* () {
    // Overlap protection with the sample interval. zoom still checks the
    // frame and permissions and awaits the compositor before each capture.
    const sample = (interval: number) => Effect.gen(function* () {
      const lead = Math.min(shield?.leadMs ?? 0, interval)
      if (lead < interval) yield* Effect.sleep(interval - lead)
      const capture = c.zoom(first.area, true)
      if (!lead) return yield* capture
      return yield* withShield(shield, Effect.andThen(Effect.sleep(lead), capture))
    })
    const second = yield* sample(65)
    const last = yield* sample(60)
    if (![first, second, last].every(z => sameContext(window, z.shot.window) && sameRect(first.shot.screen, z.shot.screen))) return null
    if (compareCrops(first.shot.data, second.shot.data, last.shot.data, decode) !== 'changed') return null
    return sameContext(window, yield* c.actualForeground()) ? last : null
  }).pipe(Effect.timeout(1100), Effect.orElseSucceed(() => null))
