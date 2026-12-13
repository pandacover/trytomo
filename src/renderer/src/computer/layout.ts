export type Box = { x: number; y: number; w: number; h: number }
export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
/** Keep the whole box inside the viewport, including after a display or scale change. */
export const clamp = (v: number, max: number) => Math.min(Math.max(8, v), Math.max(8, max - 8))

export function pinnedPosition(pin: { left: number; top: number } | null, vw: number, vh: number, w: number, h: number, hole: Box | null, dragging: boolean) {
  if (!pin || !hole) return null
  const left = clamp(pin.left, vw - w)
  const top = clamp(pin.top, vh - h)
  if (!dragging && overlaps({ x: left, y: top, w, h }, hole)) return null
  return { left, top }
}

/** Prefer the camera-aligned status bar. Try the other edge and corners before covering a control. */
export function notchPosition(vw: number, vh: number, camera: { width: number; height: number } | null, panelHeight: number, hole: Box | null, card: Box | null) {
  const w = Math.min(460, vw - 24)
  const h = 42 + panelHeight
  const centered = camera && camera.width + 356 <= vw - 24
    ? { x: (vw - camera.width - 356) / 2, y: 0, w: camera.width + 356, h: camera.height + panelHeight, camera: true }
    : { x: (vw - w) / 2, y: 0, w, h, camera: false }
  if (!hole) return centered
  const candidates = [centered]
  for (const x of [(vw - w) / 2, 12, vw - w - 12]) {
    candidates.push({ x, y: vh - h, w, h, camera: false })
    if (x !== (vw - w) / 2 && (!camera || Math.abs(x + w / 2 - vw / 2) >= (w + camera.width) / 2))
      candidates.push({ x, y: 0, w, h, camera: false })
  }
  const free = candidates.filter((c) => !overlaps(c, hole))
  return free.find((c) => !card || !overlaps(c, card)) ?? free[0] ?? candidates.find((c) => !card || !overlaps(c, card)) ?? centered
}
