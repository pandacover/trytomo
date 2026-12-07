// What the page knows about the screen it's on, for phones and tablets over remote access (the
// window on the computer never changes any of it). Imported first (main.ts), before anything renders.
//
// - `data-touch` on <html>: a touch screen with nothing that hovers. Hover-only affordances show
//   outright there, and controls get finger-sized (app.css).
// - `--vvh` / `--vv-top`: the part of the page the user can see. On an iPhone the keyboard covers the
//   bottom of the page rather than shrinking it, and Safari then pans the page up to show the field,
//   taking the app bar off the top. The app is sized to what is visible instead, so the composer sits
//   on the keyboard and the bar stays put (app.css, `:root[data-remote] #app`).
// - `data-keyboard`: the soft keyboard is up, so the home bar's inset at the bottom isn't kept clear.

/** Safari has no requestIdleCallback: a timer stands in, with a deadline that says a few ms are left. */
if (typeof window.requestIdleCallback !== 'function') {
  const w = window as unknown as Record<string, unknown>
  w.requestIdleCallback = (cb: IdleRequestCallback, opts?: IdleRequestOptions) => {
    const start = performance.now()
    return window.setTimeout(
      () => cb({ didTimeout: false, timeRemaining: () => Math.max(0, 8 - (performance.now() - start - 1)) }),
      Math.min(opts?.timeout ?? 1, 50)
    )
  }
  w.cancelIdleCallback = (id: number) => window.clearTimeout(id)
}

const root = document.documentElement

const touch = matchMedia('(hover: none) and (pointer: coarse)')
const followTouch = () => {
  if (touch.matches) root.dataset.touch = ''
  else delete root.dataset.touch
}
followTouch()
touch.addEventListener('change', followTouch)

/** True on a touch screen with no hover (a phone or tablet). */
export const isTouch = () => touch.matches

const vv = window.visualViewport
if (vv) {
  let frame = 0
  const follow = () => {
    frame = 0
    // Pinch-zoomed in, the visible part is smaller too, but the page mustn't shrink to it: only
    // what the keyboard takes counts.
    if (Math.abs(vv.scale - 1) > 0.01) return
    const h = Math.round(vv.height)
    root.style.setProperty('--vvh', `${h}px`)
    root.style.setProperty('--vv-top', `${Math.max(0, Math.round(vv.offsetTop))}px`)
    // A keyboard takes far more than a toolbar sliding away does.
    if (window.innerHeight - h > 120 && touch.matches) root.dataset.keyboard = ''
    else delete root.dataset.keyboard
  }
  const later = () => (frame ||= requestAnimationFrame(follow))
  follow()
  vv.addEventListener('resize', later)
  vv.addEventListener('scroll', later)
}

/**
 * For a `resize` handler: whether the screen got narrower or wider since it last asked, not just
 * shorter. A phone's keyboard or toolbar coming and going changes only the height, and mustn't
 * close what was just opened. One per handler.
 */
export const widthWatch = () => {
  let last = window.innerWidth
  return () => {
    const changed = window.innerWidth !== last
    last = window.innerWidth
    return changed
  }
}
