// `use:longpress={(e, node) => ...}`: a touch held still for half a second, as a right-click is with a
// mouse (a job's row opens its menu). Android fires `contextmenu` for it too, iPhones never do, so
// this times the press itself; whichever comes first acts, and the handler must not mind running
// twice. The tap that ends the press doesn't also press what's under it. Sets [data-longpress], so
// tooltips inside (lib/tooltip.ts) leave the press to it.
export const longpress = (node: HTMLElement, handler: (e: PointerEvent, node: HTMLElement) => void) => {
  let current = handler
  let timer: ReturnType<typeof setTimeout> | undefined
  let from: [number, number] | null = null
  let swallow = false
  node.dataset.longpress = ''
  const down = (e: PointerEvent) => {
    swallow = false
    clearTimeout(timer)
    if (e.pointerType !== 'touch') return
    from = [e.clientX, e.clientY]
    timer = setTimeout(() => {
      from = null
      swallow = true
      current(e, node)
    }, 500)
  }
  const move = (e: PointerEvent) => {
    if (from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 10) up()
  }
  const up = () => {
    clearTimeout(timer)
    from = null
  }
  const click = (e: MouseEvent) => {
    if (!swallow) return
    swallow = false
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  node.addEventListener('pointerdown', down)
  node.addEventListener('pointermove', move)
  node.addEventListener('pointerup', up)
  node.addEventListener('pointercancel', up)
  node.addEventListener('click', click, true)
  return {
    update(next: (e: PointerEvent, node: HTMLElement) => void) {
      current = next
    },
    destroy() {
      clearTimeout(timer)
      node.removeEventListener('pointerdown', down)
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerup', up)
      node.removeEventListener('pointercancel', up)
      node.removeEventListener('click', click, true)
    }
  }
}
