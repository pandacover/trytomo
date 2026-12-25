import type { EditCheck, Input } from './inputs'

type Point = { x: number; y: number }
type Bounds = Point & { width: number; height: number }

// Clip the entire segment, including the space between waypoints. Include
// the same four-pixel neighborhood around a target as the native click check.
function crosses(box: Bounds, start: Point, end = start) {
  let first = 0, last = 1
  for (const axis of ['x', 'y'] as const) {
    const low = box[axis] - 4
    const high = box[axis] + (axis === 'x' ? box.width : box.height) + 3
    const d = end[axis] - start[axis]
    if (!d) {
      if (start[axis] < low || start[axis] > high) return false
      continue
    }
    const a = (low - start[axis]) / d, b = (high - start[axis]) / d
    first = Math.max(first, Math.min(a, b))
    last = Math.min(last, Math.max(a, b))
    if (last < first) return false
  }
  return true
}

export type VisualProposal = { actions: readonly Input[]; edit?: EditCheck } | { field: true; point?: Point }

/** Only an entirely spatial proposal can establish separation from an
 * overlay. A keyboard or field destination depends on non-pixel state. */
export function touchesChange(proposal: VisualProposal, box: Bounds, overlay: boolean) {
  if ('field' in proposal) return overlay || !!proposal.point && crosses(box, proposal.point)
  const { actions, edit } = proposal
  const overlaps = (region: Bounds) => region.x < box.x + box.width && box.x < region.x + region.width &&
    region.y < box.y + box.height && box.y < region.y + region.height
  if (edit && (edit.targets.some(overlaps) || edit.preserve.some(overlaps))) return true
  return actions.some(action => {
    if (action.kind === 'drag') return crosses(box, { x: action.from_x, y: action.from_y }, action)
    if ('x' in action) return crosses(box, action)
    if (action.kind !== 'pointer_path') return overlay
    return action.paths.some(path => {
      let previous: Point | undefined
      for (const p of path.points) {
        const point = Array.isArray(p) ? { x: p[0]!, y: p[1]! } : p
        if (crosses(box, point, previous)) return true
        previous = point
      }
      return false
    })
  })
}
