import type { WebContents } from 'electron'
import { Effect } from 'effect'
import { TARGET_WORLD } from './browserTargets'
import { waitForStable } from '../readiness'

type Intent =
  | { kind: 'click'; ref?: string; x: number; y: number }
  | { kind: 'type'; ref: string; length: number }
  | { kind: 'scroll' | 'tab' | 'navigation' }

interface Sample {
  document: string
  signal: string | null
  pending: boolean
}

// Inspect only the intended control. In particular, focusing a menu button
// or changing aria-expanded alone can precede the arrival of usable items.
// No typed text goes into the probe and no field contents come back.
const sampleJs = (intent: Intent) => `(() => {
  const action = ${JSON.stringify(intent)}
  const active = document.activeElement
  const visible = el => {
    if (!el || el.matches(':disabled') || el.closest('[inert],[aria-disabled=true],[aria-busy=true],[aria-hidden=true]')) return false
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  }
  const key = el => {
    const r = el.getBoundingClientRect()
    return [el.tagName, el.id, r.x, r.y, r.width, r.height]
  }
  let pending = false
  const read = () => {
    if (document.readyState === 'loading' || action.kind === 'navigation') return null
    if (action.kind === 'scroll') return [scrollX, scrollY]
    if (action.kind === 'tab') return active !== document.body && visible(active) ? key(active) : null
    const el = action.ref ? globalThis[Symbol.for('tomo.observation')]?.refs.get(action.ref)?.el
      : document.elementFromPoint(action.x, action.y)
    if (!el) return null
    const controls = el.getAttribute('aria-controls')
    if (controls && action.kind === 'click') {
      const menu = document.getElementById(controls)
      const expanded = el.getAttribute('aria-expanded')
      pending = expanded === 'true'
      if (!menu || expanded === 'false') return null
      const items = menu.querySelectorAll('[role=menuitem],[role=option],button,a[href]')
      for (const item of items) if (visible(item)) return [controls, items.length, ...key(item)]
      return null
    }
    if (el.hasAttribute('aria-haspopup') || !visible(el)) return null
    if (el.matches('input[type=checkbox],input[type=radio]')) return [el.checked, ...key(el)]
    const field = el.matches('textarea') || el.isContentEditable ||
      (el.matches('input') && ['text','search','number','url','email','tel','password'].includes(el.type))
    if (!field || el !== active || el.readOnly) return null
    if (action.kind === 'type' && (el.value ?? el.textContent).length !== action.length) return null
    return key(el)
  }
  const state = read()
  return { document: JSON.stringify([performance.timeOrigin, location.href]), signal: state && JSON.stringify(state), pending: pending && !state }
})()`

// A destroyed execution context is common during redirects. Probe failures
// are inconclusive. Effect owns the deadline so Stop cancels the polling loop.
const probe = <A>(wc: WebContents, js: string) =>
  Effect.tryPromise(() => wc.mainFrame.executeJavaScript(js) as Promise<A>).pipe(Effect.orElseSucceed(() => null))

/** A subframe can keep isLoading true indefinitely. Wait for the main document
 * and a quiet text sample, restarting the pair if a redirect intervenes. */
export const waitForDocument = (wc: WebContents) => Effect.gen(function* () {
  const read = probe<{ key: string; size: number }>(wc, `document.readyState === 'loading' || !document.body ? null :
    { key: JSON.stringify([performance.timeOrigin, location.href]), size: document.body.innerText.length }`)
  let last: { key: string; size: number } | null = null
  let parsedAt = 0
  for (;;) {
    if (wc.isDestroyed()) return
    const now = wc.isWaitingForResponse() ? null : yield* read
    if (now) {
      if (wc.isDestroyed()) return
      if (now.key !== last?.key) parsedAt = Date.now()
      else if (now.size === last.size && (now.size > 200 || !wc.isLoading())) return
      else if (Date.now() - parsedAt >= 4000) return
    }
    last = now
    yield* Effect.sleep(now ? 250 : 150)
  }
}).pipe(Effect.timeout(16_000), Effect.ignore)

/** Capture a baseline before dispatch. The returned wait only determines
 * when to take a new snapshot. Opaque pages retain the old settle budget. */
export const watchPage = (wc: WebContents, intent: Intent, budget = 500) => Effect.gen(function* () {
  const read = Effect.tryPromise(() => wc.executeJavaScriptInIsolatedWorld(TARGET_WORLD, [{ code: sampleJs(intent) }]) as Promise<Sample>)
    .pipe(Effect.orElseSucceed(() => null))
  const before = yield* read.pipe(Effect.timeout(100), Effect.orElseSucceed(() => null))
  return Effect.gen(function* () {
    let navigating = false, pending = false
    const sample = Effect.gen(function* () {
      if (wc.isDestroyed()) return null
      if (wc.isWaitingForResponse()) navigating = true
      if (navigating) return 'navigation'
      const now = yield* read
      if (!before?.document || !now?.document) return null
      if (now.document !== before.document) {
        navigating = true
        return 'navigation'
      }
      pending = now.pending && !before.pending
      return now.signal !== before.signal ? now.signal : null
    })
    yield* waitForStable(sample, budget)
    // A menu announced as open can still be fetching its first usable item.
    if (pending && !navigating) yield* waitForStable(sample, 1000)
    if (!wc.isDestroyed() && (navigating || wc.isLoading())) yield* waitForDocument(wc)
  })
})
