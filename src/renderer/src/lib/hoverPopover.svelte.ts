import { TIP_DELAY } from './tooltip'

/**
 * A popover over the control it is about (the sidebar's update and usage rows): it opens once the
 * pointer or the keyboard rests there, as a tooltip does, above the control and fixed to the
 * viewport so the sidebar's overflow can't clip it. `onopen` runs as it opens.
 */
export const hoverPopover = (anchor: () => HTMLElement | undefined, width: number, onopen: () => void = () => {}) => {
  let open = $state(false)
  let pos = $state({ left: 0, bottom: 0 })
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    get open() {
      return open
    },
    get pos() {
      return pos
    },
    show() {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const el = anchor()
        if (!el) return
        const r = el.getBoundingClientRect()
        pos = { left: Math.max(8, Math.min(innerWidth - width - 8, r.left)), bottom: innerHeight - r.top + 8 }
        onopen()
        open = true
      }, TIP_DELAY)
    },
    hide() {
      clearTimeout(timer)
      open = false
    }
  }
}
