export type Box = { x: number; y: number; w: number; h: number }
export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
/** Keep the whole box inside the viewport, including after a display or scale change. */
export const clamp = (v: number, max: number) => Math.min(Math.max(8, v), Math.max(8, max - 8))

export function pinnedPosition(pin: { left: number; top: number } | null, vw: number, vh: number, w: number, h: number, hole: Box | null, dragging: boolean) {
  if (!pin) return null
  const left = clamp(pin.left, vw - w)
  const top = clamp(pin.top, vh - h)
  if (!dragging && hole && overlaps({ x: left, y: top, w, h }, hole)) return null
  return { left, top }
}

/** Keep all four sides of the 4px keyline visible around tabs and controls at a screen edge. */
export function spotlight(r: { x: number; y: number; width: number; height: number }, vw: number, vh: number): Box {
  const pad = 6
  const x = Math.max(4, r.x - pad)
  const y = Math.max(4, r.y - pad)
  return {
    x, y,
    w: Math.max(1, Math.min(vw - 4, r.x + r.width + pad) - x),
    h: Math.max(1, Math.min(vh - 4, r.y + r.height + pad) - y)
  }
}

export const GAP = 22
export const BAR_HEIGHT = 42
export const GUTTER = 8

/** Keep controls visible and let the instruction scroll on a small or zoomed display. */
export function lessonHeightLimit(vh: number, hole: Box | null, hasBar: boolean) {
  const reserve = hasBar ? BAR_HEIGHT + GUTTER : 0
  const full = Math.min(300, vh - 2 * GUTTER - reserve)
  if (!hole) return full
  const room = Math.max(hole.y, vh - hole.y - hole.h) - GAP - GUTTER - reserve
  return Math.min(full, Math.max(140, room))
}

/** Centre the card on the visible part of the control. Never invent a target for a keyboard step. */
export function lessonPosition(vw: number, vh: number, w: number, h: number, hole: Box | null) {
  if (!hole) return { left: (vw - w) / 2, top: clamp(Math.max(BAR_HEIGHT + 2 * GUTTER, vh - h - 48), vh - h), side: 'free' as const }
  const left = clamp((Math.max(0, hole.x) + Math.min(vw, hole.x + hole.w) - w) / 2, vw - w)
  const top = clamp((Math.max(0, hole.y) + Math.min(vh, hole.y + hole.h) - h) / 2, vh - h)
  const below = hole.y + hole.h + GAP
  const above = hole.y - GAP - h
  const right = hole.x + hole.w + GAP
  const before = hole.x - GAP - w
  if (below + h <= vh - GUTTER) return { left, top: below, side: 'below' as const }
  if (above >= GUTTER) return { left, top: above, side: 'above' as const }
  if (right + w <= vw - GUTTER) return { left: right, top, side: 'right' as const }
  if (before >= GUTTER) return { left: before, top, side: 'left' as const }
  // On small screens sacrifice the arrow before covering a control.
  if (below + h - GAP <= vh - GUTTER) return { left, top: vh - h - GUTTER, side: 'free' as const }
  if (above + GAP >= GUTTER) return { left, top: GUTTER, side: 'free' as const }
  if (right + w - GAP <= vw - GUTTER) return { left: vw - w - GUTTER, top, side: 'free' as const }
  if (before + GAP >= GUTTER) return { left: GUTTER, top, side: 'free' as const }
  // A full-screen target can't be avoided. Leave its centre clear.
  return { left: GUTTER, top: vh - h - GUTTER, side: 'free' as const }
}

/** Prefer the camera-aligned status bar. Try the other edge and corners before covering a control. */
export function notchPosition(vw: number, vh: number, camera: { width: number; height: number } | null, panelHeight: number, hole: Box | null, card: Box | null) {
  const w = Math.min(card && !panelHeight ? 292 : 380, vw - 24)
  const h = BAR_HEIGHT + panelHeight
  const centered = camera && camera.width + 356 <= vw - 24
    ? { x: (vw - camera.width - 356) / 2, y: 0, w: camera.width + 356, h: camera.height + panelHeight, camera: true }
    : { x: (vw - w) / 2, y: GUTTER, w, h, camera: false }
  if (!hole && !card) return centered
  const candidates = [centered]
  for (const x of [(vw - w) / 2, 12, vw - w - 12]) {
    candidates.push({ x, y: vh - h - GUTTER, w, h, camera: false })
    if (x !== (vw - w) / 2 && (!camera || Math.abs(x + w / 2 - vw / 2) >= (w + camera.width) / 2))
      candidates.push({ x, y: GUTTER, w, h, camera: false })
  }
  const free = candidates.filter((c) => !hole || !overlaps(c, hole))
  // Keep the bar's shadow and the target's keyline apart if space permits.
  const roomy = free.find((c) => {
    const margin = { x: c.x - 14, y: c.y - 14, w: c.w + 28, h: c.h + 28 }
    return (!hole || !overlaps(margin, hole)) && (!card || !overlaps(margin, card))
  })
  const clearsCard = (c: Box) => !card || !overlaps(c, card)
  return roomy ?? free.find(clearsCard) ?? free[0] ?? candidates.find(clearsCard) ?? centered
}
