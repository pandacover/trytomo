import { sameRect } from './control'
import type { ScreenRect, Screenshot } from './platform/types'
import { sameContext } from './verification'
import { decodeFrame, visualChange, type Bitmap } from './visual'

export type Change = 'dialog' | 'loaded' | 'target'

/** Clip a native rectangle to the captured pixels, including a window
 * straddling two monitors. The rect must come from this same display. */
export function imageRect(s: Screenshot, area: ScreenRect): ScreenRect | null {
  const { screen, imageWidth, imageHeight } = s
  const dx = imageWidth / screen.width, dy = imageHeight / screen.height
  const x = Math.max(0, Math.floor((area.x - screen.x) * dx))
  const y = Math.max(0, Math.floor((area.y - screen.y) * dy))
  const width = Math.min(imageWidth, Math.ceil((area.x + area.width - screen.x) * dx)) - x
  const height = Math.min(imageHeight, Math.ceil((area.y + area.height - screen.y) * dy)) - y
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

function patch(s: Screenshot, area: ScreenRect, decode: typeof decodeFrame): Bitmap | null {
  const r = imageRect(s, area)
  if (!r) return null
  const image = decode(s.data)
  if (!image || image.width !== s.imageWidth || image.height !== s.imageHeight) return null
  const pixels = Buffer.alloc(r.width * r.height * 4)
  for (let i = 0; i < r.height; i++) {
    const offset = ((r.y + i) * image.width + r.x) * 4
    image.pixels.copy(pixels, i * r.width * 4, offset, offset + r.width * 4)
  }
  return { width: r.width, height: r.height, pixels }
}

/** Passive hints only. Pixels outside the target never count. A progress
 * indicator disappearing is a reason to recheck, not evidence of success. */
export function detectChange(before: Screenshot, after: Screenshot, area?: ScreenRect, decode = decodeFrame): Change | undefined {
  if (after.window.modal && !before.window.modal) return 'dialog'
  if (!sameContext(before.window, after.window) || !sameRect(before.screen, after.screen)) return
  if (after.window.dialogHint && !before.window.dialogHint) return 'dialog'
  if (before.window.busy && after.window.busy === false) return 'loaded'
  if (area && compareTarget(before, after, area, decode) === 'changed') return 'target'
}

// Dispatch needs an independent answer even if loading finished in this
// same frame. A failed decode is never evidence that a target is stable.
export function compareTarget(before: Screenshot, after: Screenshot, area: ScreenRect, decode = decodeFrame) {
  if (!sameContext(before.window, after.window) || !sameRect(before.screen, after.screen) ||
      !imageRect(before, area) || before.cursor || after.cursor || !before.data || !after.data ||
      before.imageWidth !== after.imageWidth || before.imageHeight !== after.imageHeight) return 'unknown'
  if (before.data === after.data) return 'same'
  const a = patch(before, area, decode), b = patch(after, area, decode)
  if (!a || !b) return 'unknown'
  return visualChange(a, b) ? 'changed' : 'same'
}
