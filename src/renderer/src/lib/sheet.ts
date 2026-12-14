// On a phone, a menu or popover is a sheet: it rises from the bottom of the screen, full width,
// over a scrim, where a thumb reaches it and nothing it holds runs off an edge. On a wider screen
// `use:sheet` does nothing, and the menu opens where it always has, beside its control.
//
//   <ul class="menu ..." use:sheet>...</ul>
//
// The element moves to the app's root while it's open (out of the composer's glass, whose blur
// would make "fixed" mean "fixed to the composer", and out of any box that clips it); app.css
// `.sheet` places it. A tap on the scrim lands on nothing: the menu's own click-away closes it, and
// the scrim outlives it long enough that what lies under isn't pressed by the same tap. A menu that asks whether a tap fell inside
// its control (`root.contains(target)`) asks `within(root, target)` instead, which counts its sheet.
const narrow = matchMedia('(max-width: 640px), (pointer: coarse) and (max-height: 500px)')

/** Where each sheet came from: its control's box, which `within` counts it part of. */
const homes = new WeakMap<Element, Element>()

/** True while the screen is phone-narrow: menus open as sheets. */
export const sheetsOn = () => narrow.matches

export const sheet = (node: HTMLElement, on: boolean = true) => {
  if (!on || !narrow.matches) return
  const home = node.parentElement
  if (home) homes.set(node, home)
  const host = document.getElementById('app') ?? document.body
  const scrim = document.createElement('div')
  scrim.className = 'sheet-scrim'
  scrim.setAttribute('aria-hidden', 'true')
  node.classList.add('sheet')
  node.dataset.sheet = ''
  host.append(scrim, node)
  // Menus close on the press (pointerdown) outside them, so the scrim would be gone before that
  // press's click: the click would then land on whatever lay under it (Search, a job's row). A scrim
  // pressed to close its sheet stays, faded and empty, until the press has ended and its click has
  // come to it.
  let pressed = false
  scrim.addEventListener('pointerdown', () => (pressed = true))
  return {
    destroy() {
      if (!pressed) return scrim.remove()
      scrim.classList.add('leaving')
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(timer)
        window.removeEventListener('pointerup', ended, true)
        window.removeEventListener('pointercancel', ended, true)
        scrim.remove()
      }
      // The click follows the release at once; a moment's grace, in case it never comes (a drag).
      const ended = () => {
        clearTimeout(timer)
        timer = setTimeout(done, 400)
      }
      scrim.addEventListener('click', done, { once: true })
      window.addEventListener('pointerup', ended, true)
      window.addEventListener('pointercancel', ended, true)
      timer = setTimeout(done, 3000)
    }
  }
}

/** Whether `target` is inside `box`, or inside a sheet that opened from it. */
export const within = (box: Element | null | undefined, target: EventTarget | null): boolean => {
  if (!box || !(target instanceof Node)) return false
  if (box.contains(target)) return true
  const el = target instanceof Element ? target : target.parentElement
  const s = el?.closest('[data-sheet]')
  const home = s && homes.get(s)
  return !!home && (box.contains(home) || home === box)
}
