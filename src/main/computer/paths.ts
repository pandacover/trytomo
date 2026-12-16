import { z } from 'zod'
import type { PathSample, ScreenRect, UiElement } from './platform/types'

export const pathInput = {
  paths: z.array(z.object({
    points: z.array(z.object({ x: z.number(), y: z.number() })).min(2).max(64),
    duration_ms: z.number().int().min(80).max(2000)
  })).min(1).max(4),
  surface: z.number().int().positive().optional().describe('Live ui_elements id of the document or canvas. Required for several strokes.'),
  tool: z.number().int().positive().optional().describe('Live ui_elements id of the selected drawing tool. Required for several strokes.')
}

export type PathInput = z.infer<z.ZodObject<typeof pathInput>>
type Point = { x: number; y: number }

export const containsPath = (bounds: ScreenRect, points: readonly Point[]) => points.every(p =>
  p.x >= bounds.x && p.x < bounds.x + bounds.width && p.y >= bounds.y && p.y < bounds.y + bounds.height)

// A selected tab or list item on its own is not evidence of a drawing tool.
// The native adapter must additionally verify the tool and drawing surface together.
const selectedButton = (brush: UiElement) =>
  (brush.checked === true || brush.selected === true) &&
  /^(button|togglebutton|radiobutton|checkbox)$/i.test(brush.type)

export const selectedShape = (tool: UiElement) =>
  selectedButton(tool) && /^(rectangle|ellipse|line|arrow)(?:\s+—.*)?$/i.test(tool.name)

export const selectedTool = (brush: UiElement) =>
  selectedButton(brush) && /\b(pen|pencil|brush|paintbrush|marker|highlighter|eraser|freehand|lasso|draw|airbrush)\b/i.test(brush.name)

export const sameControl = (a: UiElement, b: UiElement) =>
  a.id === b.id && a.nativeId === b.nativeId && a.type === b.type && a.name === b.name &&
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height &&
  a.checked === b.checked && a.selected === b.selected && a.expanded === b.expanded

// A gesture with barely any displacement can activate the underlying button.
// Use native pixels after rounding, and reject tiny loops regardless of arc length.
export const movedBeyondClick = (a: Point, b: Point) => Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) >= 8

/** Schedule by arc length, retaining every vertex (including sharp corners).
 * Round only in native pixels. Absolute times avoid accumulating host jitter. */
export const samplePath = (points: readonly Point[], duration: number): PathSample[] => {
  const segments = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y))
  const total = segments.reduce((a, b) => a + b, 0)
  if (!points.some(point => movedBeyondClick(points[0]!, point))) return []
  const samples = [{ ...points[0]!, ms: 0 }]
  let distance = 0
  segments.forEach((length, i) => {
    const a = points[i]!, b = points[i + 1]!
    const steps = Math.ceil(duration * length / total / 16)
    for (let j = 1; j <= steps; j++) {
      const t = j / steps
      samples.push({
        x: Math.round(a.x + (b.x - a.x) * t),
        y: Math.round(a.y + (b.y - a.y) * t),
        ms: Math.round(duration * (distance + length * t) / total)
      })
    }
    distance += length
  })
  return samples
}
