import { createHash } from 'node:crypto'
import { Effect } from 'effect'
import { sameControl } from './paths'
import type { Decision, DecisionReason } from './decision'
import { DesktopInputError, type KeyCheck, type NativeStep, type Platform, type ScreenRect, type UiElement, type WindowInfo } from './platform/types'

export type Input =
  | { kind: 'invoke'; id: number; expected?: UiElement }
  | { kind: 'click'; x: number; y: number; button: string; count: number; modifiers: readonly string[] }
  | { kind: 'keys'; combo: string }
  | { kind: 'entry'; id?: number; text: string; expected?: UiElement }

export type Delivery = { keyCheck?: KeyCheck; hitId?: string; point?: { x: number; y: number }; native?: UiElement }

const sameRect = (a?: ScreenRect, b?: ScreenRect) =>
  !a || !b || (a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height)

const sameOwner = (expected: WindowInfo, current: WindowInfo) =>
  !current.blocked && (!current.modal || expected.modal === true) && expected.process === current.process &&
  (expected.id || current.id ? expected.id === current.id : expected.title === current.title) &&
  sameRect(expected.bounds, current.bounds) && sameRect(expected.screen, current.screen)

const contains = (r: ScreenRect, x: number, y: number) =>
  x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height

const changed = 'The target changed before input. Look at the screen again.'
const uncertain = 'Input might have been delivered. Check the result before trying again.'
const reasons: Partial<Record<DecisionReason, string>> = {
  stopped: 'This action was interrupted before input.',
  stale_hit: 'The selected control is stale or disabled. Inspect it again.',
  target_changed: changed,
  uncertain_delivery: uncertain,
  repeat_blocked: 'This input may already have been delivered. Take a fresh screenshot of this window and check the outcome before repeating it.'
}

export class DispatchFailure extends Error {
  constructor(readonly reason: DecisionReason, readonly inspections: 0 | 1 = 0) {
    super(reasons[reason] ?? 'Could not send input to the observed target. Check the screen again.')
  }
}

const reject = (reason: DecisionReason): never => { throw new DispatchFailure(reason) }

// Keep the native document check for supported undo/redo chords when the
// accessibility provider can identify that document. The native key parser
// still handles the full range of shortcuts, including apps with no AX tree.
const historyKey = (platform: Platform['name'], combo: string) =>
  (platform === 'macos' ? /^(?:cmd|command|meta)\+(?:shift\+)?z$/i
    : platform === 'windows' ? /^(?:ctrl|control|cmd|command)\+(?:(?:shift\+)?z|y)$/i
    : /^(?:ctrl|control)\+(?:(?:shift\+)?z|y)$/i).test(combo.trim().replace(/\s*\+\s*/g, '+'))

/** Match native identity where the adapter supplies it. Missing accessibility
 * data leaves screenshot coordinates and ordinary native input available. */
export const makeDispatch = (p: Platform, now = Date.now, record?: (d: Decision) => void) => {
  // null denotes an input that is still in flight.
  const attempts = new Map<string, Map<string, number | null>>()
  let latestUncertainty = 0
  const ownerKey = (w: WindowInfo) => JSON.stringify([w.process, w.id ?? w.title])
  const actionKey = (op: Input, nativeId?: string) => {
    const key = (op.kind === 'click' ? [op.x, op.y, op.button, op.count, [...new Set(op.modifiers)].sort()]
      : op.kind === 'keys' ? op.combo.toLowerCase().trim().replace(/\s*\+\s*/g, '+')
      : op.kind === 'entry' ? [nativeId ?? op.id, op.text]
      : nativeId ?? op.id)
    return createHash('sha256').update(JSON.stringify([op.kind, key])).digest('hex')
  }
  const dispatch = <A>(window: WindowInfo, op: Input, active: () => boolean, send: (delivery: Delivery) => Promise<A>,
    canInspect = () => true, recordNative?: (step: NativeStep) => void) => Effect.gen(function* () {
    const start = now()
    let inspections: 0 | 1 = 0
    let usedObservation = false
    let nativeId = 'expected' in op ? op.expected?.nativeId : undefined
    const finish = (reason: DecisionReason, outcome: Decision['outcome']) =>
      record?.({ reason, outcome, platform: p.name, inspections, elapsedMs: Math.max(0, now() - start) })
    const fail = (reason: DecisionReason) => {
      finish(reason, reason === 'uncertain_delivery' ? 'uncertain' : 'blocked')
      return Effect.fail(new DispatchFailure(reason, inspections))
    }
    const read = Effect.tryPromise({
      try: async signal => {
        const check = () => { if (signal.aborted || !active()) reject('stopped') }
        check()
        if (window.blocked) reject('target_changed')
        if (p.controls === false || !canInspect()) {
          // Access may change during elementRect(). An empty Mac invocation
          // would otherwise click the element without registering its point.
          if (p.name === 'macos' && op.kind === 'invoke') reject('target_changed')
          return {}
        }
        const point = async (x: number, y: number, expected?: UiElement) => {
          // A full screen can include application menus or the system bar
          // beyond the foreground app. Those points have native pixel
          // targeting even if its accessibility provider cannot describe them.
          if (!p.pointAt || (!expected && window.bounds && !contains(window.bounds, x, y))) return {}
          inspections = 1
          usedObservation = true
          const hit = await p.pointAt(x, y, 750, 'click', recordNative).catch(() => null)
          check()
          if (!canInspect()) return reject('target_changed')
          if (!hit) return {}
          if ((hit.window.id || hit.window.process) && !sameOwner(window, hit.window)) return reject('target_changed')
          if (hit.reason === 'stale_hit' || hit.reason === 'target_changed') return reject(hit.reason)
          const control = hit.control
          if (!control || hit.reason) return {}
          if (control.enabled === false) reject('stale_hit')
          if (!contains(control, x, y) && !expected) reject('target_changed')
          if (expected && (control.nativeId !== expected.nativeId || control.name !== expected.name ||
            control.type !== expected.type || !sameRect(expected, control))) reject('target_changed')
          return control.hitId ? { hitId: control.hitId, ...(expected && { point: { x, y } }) } : {}
        }
        if (op.kind === 'click') return point(op.x, op.y)
        if (op.kind === 'keys') {
          if (!p.focused || !historyKey(p.name, op.combo)) return {}
          usedObservation = true
          const field = await p.focused('history').catch(() => null)
          check()
          if (!canInspect()) return reject('target_changed')
          return field?.id && field.scopeId ? { keyCheck: { focusId: field.id, scopeId: field.scopeId } } : {}
        }
        if (op.id == null || !p.elementState) return {}
        usedObservation = true
        const control = await p.elementState(op.id).catch(() => null)
        check()
        if (!canInspect()) return reject('target_changed')
        if (!control || control.id !== op.id || control.disabled) return reject('stale_hit')
        nativeId ??= control.nativeId
        if (op.expected && (!sameControl(op.expected, control) ||
          (op.kind === 'entry' && (control.value !== '' || control.valueTruncated)))) reject('target_changed')
        if (op.kind === 'invoke' && p.prefersNativeInvoke?.(control)) return { native: control }
        if (op.kind === 'invoke' && op.expected?.canPress) return reject('stale_hit')
        if (op.kind === 'invoke' && !op.expected && (control.nativeId || p.name === 'macos')) {
          const x = Math.round(control.x + control.width / 2), y = Math.round(control.y + control.height / 2)
          const hit = await point(x, y, control.nativeId ? control : undefined)
          // A Mac element without a native press uses the same physical click
          // and repeat key as its centre, even when AX supplies no hit token.
          return p.name === 'macos' ? { ...hit, point: { x, y } } : hit
        }
        return {}
      },
      catch: e => e instanceof DispatchFailure ? e.reason : 'provider_failed' as const
    }).pipe(Effect.catch(fail))
    const delivery: Delivery = yield* read
    const owner = ownerKey(window)
    const actions = [actionKey(op, nativeId)]
    // A native press and a left click at the control's centre are equivalent
    // retries, even if the adapter loses native press support on the next read.
    const element = delivery.native
    const equivalent = delivery.point ?? (element && {
      x: Math.round(element.x + element.width / 2), y: Math.round(element.y + element.height / 2)
    })
    if (op.kind === 'invoke' && equivalent)
      actions.push(actionKey({ kind: 'click', ...equivalent, button: 'left', count: 1, modifiers: [] }))
    const sent = yield* Effect.tryPromise({
      try: async signal => {
        const check = () => { if (signal.aborted || !active()) reject('stopped') }
        check()
        if (p.actualForeground && usedObservation) {
          const current = await p.actualForeground().catch(() => null)
          if (!current || !sameOwner(window, current)) reject('target_changed')
        }
        check()
        if (usedObservation && !canInspect()) reject('target_changed')

        let pending = attempts.get(owner)
        if (actions.some(action => pending?.has(action))) reject('repeat_blocked')
        if (!pending) attempts.set(owner, pending = new Map())
        for (const action of actions) pending.set(action, null)
        let uncertainty: number | undefined
        try {
          return await send(delivery)
        } catch (error) {
          if (!(error instanceof DesktopInputError || error instanceof DispatchFailure)) uncertainty = ++latestUncertainty
          throw error
        } finally {
          for (const action of actions) {
            if (uncertainty === undefined) pending.delete(action)
            else pending.set(action, uncertainty)
          }
          if (!pending.size) attempts.delete(owner)
        }
      },
      catch: e => e instanceof DispatchFailure || e instanceof DesktopInputError ? e.reason : 'uncertain_delivery' as const
    }).pipe(Effect.catch(fail))
    finish('routine', 'allowed')
    return sent
  })

  return Object.assign(dispatch, {
    // An explicit view must start after the reported uncertainty. A slow
    // capture already underway could still show the state before the action.
    beginReview() {
      const version = latestUncertainty
      return (window: WindowInfo) => {
        const owner = ownerKey(window)
        const pending = attempts.get(owner)
        if (!pending) return
        for (const [action, uncertainty] of pending) {
          if (uncertainty !== null && uncertainty <= version) pending.delete(action)
        }
        if (!pending.size) attempts.delete(owner)
      }
    }
  })
}
