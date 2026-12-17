import type { Core } from './controller.svelte'

/** The transparent part of the window belongs to the app underneath, including between panels. */
export function trackWindow(root: HTMLElement, core: Core) {
  let bounds = ''
  let hits = ''
  const measure = () => {
    const height = Math.min(760, Math.ceil(root.getBoundingClientRect().height))
    const size = '816x' + height
    if (size !== bounds) {
      bounds = size
      core.orbBounds(816, height)
    }
    const rects = [...root.querySelectorAll('[data-hit]')].map(el => {
      const { left, top, right, bottom } = el.getBoundingClientRect()
      const x = Math.floor(left)
      const y = Math.floor(top)
      return { x, y, width: Math.ceil(right) - x, height: Math.ceil(bottom) - y }
    })
    const stop = root.querySelector<HTMLElement>('[data-desktop-stop]:enabled')
    const box = stop?.getBoundingClientRect()
    const stopSession = box && box.width && box.height && box.left >= 0 && box.top >= 0 &&
      box.right <= innerWidth && box.bottom <= height ? stop?.dataset.desktopStop : undefined
    const next = JSON.stringify([rects, stopSession])
    if (next !== hits) {
      hits = next
      core.orbHits(rects, stopSession)
    }
  }
  const resize = new ResizeObserver(measure)
  const observe = () => {
    resize.disconnect()
    resize.observe(root)
    root.querySelectorAll('[data-hit]').forEach(el => resize.observe(el))
    measure()
  }
  const observer = new MutationObserver(records => {
    if (records.some(r => r.type === 'attributes' || [...r.addedNodes, ...r.removedNodes].some(n => n instanceof Element))) observe()
  })
  observer.observe(root, { childList: true, subtree: true, attributeFilter: ['disabled', 'data-desktop-stop'] })
  const off = core.onRearm(() => {
    bounds = hits = ''
    measure()
  })
  observe()
  return {
    destroy() {
      off()
      observer.disconnect()
      resize.disconnect()
      core.orbHits([])
    }
  }
}
