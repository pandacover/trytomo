// A single shared tooltip, used through the `tip` action instead of the native `title`
// attribute (which cannot be styled). It keeps title's manner, though: it waits a moment under a
// still pointer before showing, so passing over the UI never flashes one.
//
// On a touch screen nothing hovers: a finger's tap never shows one (on an iPhone, something shown
// as a tap "hovers" would take that tap, and pressing would need a second). A press held still for
// half a second shows it instead, for a few seconds, and the tap that ends the press doesn't press
// the control. A control inside [data-longpress] (a job's row, whose press opens its menu) skips it.

export type TipInput = string | { text: string; kbd?: string; placement?: 'top' | 'bottom' } | null | undefined

// As a native title waits: a resting pointer, not one crossing the UI. The hover popovers
// (UpdateButton, UsageMeter) wait as long.
export const TIP_DELAY = 700
const DELAY = TIP_DELAY
// After a tooltip hides, the next one shows instantly for this long (moving along a toolbar).
const WARM = 450

let el: HTMLDivElement | null = null
let showTimer: ReturnType<typeof setTimeout> | undefined
let warmUntil = 0
let owner: HTMLElement | null = null
/** The control a tooltip is about to show for, while its wait runs. */
let waiting: HTMLElement | null = null
/** The side the open tooltip asked for, kept to place it again when its size changes. */
let openPlacement: 'top' | 'bottom' = 'top'

const ensure = () => {
  if (el) return el
  el = document.createElement('div')
  el.setAttribute('role', 'tooltip')
  el.id = 'app-tooltip'
  el.className = 'app-tooltip'
  document.body.appendChild(el)
  // Placed by its size when it opens; a face that loads after that (fonts download on first use)
  // can rewrap the text, so it is placed again rather than left over its anchor or off screen.
  new ResizeObserver(() => owner && place(owner, openPlacement)).observe(el)
  return el
}

const normalize = (input: TipInput) =>
  input == null || input === '' ? null : typeof input === 'string' ? { text: input } : input

const place = (anchor: HTMLElement, preferred: 'top' | 'bottom') => {
  const tip = ensure()
  const a = anchor.getBoundingClientRect()
  const t = tip.getBoundingClientRect()
  const gap = 7
  let top = preferred === 'top' ? a.top - t.height - gap : a.bottom + gap
  let side = preferred
  // Flip when there is no room on the preferred side.
  if (side === 'top' && top < 6) {
    top = a.bottom + gap
    side = 'bottom'
  } else if (side === 'bottom' && top + t.height > innerHeight - 6) {
    top = a.top - t.height - gap
    side = 'top'
  }
  const left = Math.min(innerWidth - t.width - 6, Math.max(6, a.left + a.width / 2 - t.width / 2))
  tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
  tip.dataset.side = side
}

const show = (anchor: HTMLElement, input: TipInput) => {
  const tip = ensure()
  const data = normalize(input)
  if (!data) return
  const text = document.createElement('span')
  text.textContent = data.text
  tip.replaceChildren(text)
  if (data.kbd) {
    const k = document.createElement('kbd')
    k.textContent = data.kbd
    tip.appendChild(k)
  }
  owner = anchor
  anchor.setAttribute('aria-describedby', 'app-tooltip')
  tip.dataset.open = 'false'
  openPlacement = data.placement ?? 'top'
  place(anchor, openPlacement)
  // Commit the closed state, then open in the same frame (no wait for requestAnimationFrame).
  void tip.offsetWidth
  tip.dataset.open = 'true'
}

const hide = () => {
  clearTimeout(showTimer)
  waiting = null
  if (!owner) return
  owner.removeAttribute('aria-describedby')
  owner = null
  warmUntil = Date.now() + WARM
  if (el) el.dataset.open = 'false'
}

const schedule = (anchor: HTMLElement, input: TipInput) => {
  clearTimeout(showTimer)
  waiting = null
  if (!normalize(input)) return
  const delay = Date.now() < warmUntil || owner ? 0 : DELAY
  waiting = anchor
  showTimer = setTimeout(() => {
    waiting = null
    show(anchor, input)
  }, delay)
}

// Create the element up front so the first tooltip does not pay for it.
if (document.body) ensure()
else addEventListener('DOMContentLoaded', () => ensure(), { once: true })

// A tooltip goes when its control scrolls away under it, not on any scroll: the thread scrolls with
// every line of a streaming reply, which kept every tooltip from showing while one ran.
addEventListener(
  'scroll',
  (e) => {
    const anchor = owner ?? waiting
    if (anchor && e.target instanceof Node && e.target.contains(anchor)) hide()
  },
  true
)
addEventListener('keydown', (e) => e.key === 'Escape' && hide())
// A tooltip a press showed goes at the next touch elsewhere.
addEventListener('pointerdown', (e) => owner && e.target instanceof Node && !owner.contains(e.target) && hide(), true)
addEventListener('blur', hide)

/**
 * `use:tip={'Copy'}` or `use:tip={{ text: 'New chat', kbd: 'Ctrl N' }}`.
 * Icon-only controls also get the text as their accessible name.
 */
export const tip = (node: HTMLElement, input: TipInput) => {
  let current = input
  const label = () => {
    const data = normalize(current)
    if (data && !node.textContent?.trim() && !node.hasAttribute('data-tip-no-label')) node.setAttribute('aria-label', data.text)
  }
  label()
  const enter = (e: PointerEvent) => e.pointerType !== 'touch' && schedule(node, current)
  const leave = () => {
    if (owner === node || showTimer) hide()
  }
  const pointerLeave = (e: PointerEvent) => e.pointerType !== 'touch' && leave()
  const focus = () => node.matches(':focus-visible') && schedule(node, current)
  // A touch held still: the tooltip, and the tap that ends the press is swallowed.
  let press: ReturnType<typeof setTimeout> | undefined
  let from: [number, number] | null = null
  let swallow = false
  const down = (e: PointerEvent) => {
    hide()
    swallow = false
    clearTimeout(press)
    if (e.pointerType !== 'touch' || !normalize(current) || node.closest('[data-longpress]')) return
    from = [e.clientX, e.clientY]
    press = setTimeout(() => {
      from = null
      swallow = true
      show(node, current)
      setTimeout(() => owner === node && hide(), 3000)
    }, 500)
  }
  const move = (e: PointerEvent) => {
    if (from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 10) up()
  }
  const up = () => {
    clearTimeout(press)
    from = null
  }
  const click = (e: MouseEvent) => {
    if (!swallow) return
    swallow = false
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  node.addEventListener('pointerenter', enter)
  node.addEventListener('pointerleave', pointerLeave)
  node.addEventListener('pointerdown', down)
  node.addEventListener('pointermove', move)
  node.addEventListener('pointerup', up)
  node.addEventListener('pointercancel', up)
  node.addEventListener('click', click, true)
  node.addEventListener('focus', focus)
  node.addEventListener('blur', leave)
  return {
    update(next: TipInput) {
      current = next
      label()
      // Live-update an open tooltip (e.g. "Copy" → "Copied").
      if (owner === node) {
        const data = normalize(next)
        if (data) show(node, next)
        else hide()
      }
    },
    destroy() {
      if (owner === node) hide()
      clearTimeout(press)
      node.removeEventListener('pointerenter', enter)
      node.removeEventListener('pointerleave', pointerLeave)
      node.removeEventListener('pointerdown', down)
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerup', up)
      node.removeEventListener('pointercancel', up)
      node.removeEventListener('click', click, true)
      node.removeEventListener('focus', focus)
      node.removeEventListener('blur', leave)
    }
  }
}
