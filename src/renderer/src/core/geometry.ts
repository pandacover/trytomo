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
    const next = JSON.stringify(rects)
    if (next !== hits) {
      hits = next
      core.orbHits(rects)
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
    if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(n => n instanceof Element))) observe()
  })
  observer.observe(root, { childList: true, subtree: true })
  observe()
  return {
    destroy() {
      observer.disconnect()
      resize.disconnect()
      core.orbHits([])
    }
  }
}
