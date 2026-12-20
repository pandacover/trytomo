import { z } from 'zod'

export const pixel = z.number().int().nonnegative()
export const pointShape = { x: pixel, y: pixel }
const waypoint = z.union([z.array(pixel).length(2), z.strictObject(pointShape)])
const path = z.strictObject({
  points: z.array(waypoint).min(2).describe('Use [x,y] pairs in screenshot pixels.'),
  duration_ms: z.number().int().positive().optional().describe('Use null for automatic pacing. Set only for a specific duration.')
})

export const pointerPathSchema = z.strictObject({
  kind: z.literal('pointer_path'),
  mode: z.enum(['move', 'drag']).describe('Move without pressing, or hold the left button during each path and release between paths.'),
  paths: z.array(path).min(1).describe('Paths in execution order.')
})

// A fixed example for instructions and corrections, never a previously submitted stroke.
export const strokeExample = (strokeBatch: boolean) => JSON.stringify({
  actions: [{ kind: 'pointer_path', mode: 'drag', paths: [{ points: [[100, 120], [160, 120], [180, 140]], duration_ms: null }], expect: null }],
  ...(strokeBatch && { independent_strokes: null })
})

type Point = { x: number; y: number }
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)

// Speeds in screenshot pixels/ms. Start and finish slowly, and slow down more
// for sharp turns than for slight changes of direction along a curve.
const slow = 0.15, cruise = 1.4, acceleration = 0.015
function cornerSpeed(a: Point, b: Point, c?: Point) {
  if (!c) return slow
  const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)
  const cosine = dot / (distance(a, b) * distance(b, c))
  return slow + (cruise - slow) * Math.max(0, Math.min(1, cosine))
}

export class PixelError extends Error {
  constructor(readonly category: 'coordinates' | 'distinct_points' | 'missing_frame', readonly field: string, message: string) {
    super(message)
  }
}

function sample(points: Point[], duration?: number) {
  const total = points.slice(1).reduce((sum, p, i) => sum + distance(points[i]!, p), 0)
  const samples = [{ ...points[0]!, ms: 0 }]
  const speeds = [slow]
  let travelled = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!
    const length = distance(a, b)
    // Keep each vertex. Even a very long explicit duration needs at most one
    // sample per pixel along the dominant axis of this segment.
    const pixels = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y))
    const steps = Math.min(pixels, Math.ceil(duration ? duration * (length / total) / 16 : Math.max(2, length / 8)))
    for (let j = 1; j <= steps; j++) {
      const t = j / steps
      samples.push({
        x: Math.round(a.x + (b.x - a.x) * t),
        y: Math.round(a.y + (b.y - a.y) * t),
        ms: duration ? Math.round(duration * ((travelled + length * t) / total)) : 0
      })
      if (!duration) speeds.push(j === steps ? cornerSpeed(a, b, points[i + 1]) : cruise)
    }
    travelled += length
  }
  if (duration) return { points: samples }

  // Bound acceleration in both directions so the pointer can brake before
  // a corner, then speed up on the next straight. v² = u² + 2as.
  function limit(i: number, from: number) {
    const d = distance(samples[i]!, samples[from]!)
    speeds[i] = Math.min(speeds[i]!, Math.sqrt(speeds[from]! ** 2 + 2 * acceleration * d))
  }
  for (let i = 1; i < samples.length; i++) limit(i, i - 1)
  for (let i = samples.length - 2; i >= 0; i--) limit(i, i + 1)
  let elapsed = 0
  for (let i = 1; i < samples.length; i++) {
    const d = distance(samples[i - 1]!, samples[i]!)
    elapsed += 2 * d / (speeds[i - 1]! + speeds[i]!)
    samples[i]!.ms = Math.round(elapsed)
  }
  return { points: samples }
}

export function planPath(input: z.infer<typeof pointerPathSchema>, frame: { width: number; height: number }) {
  const { kind, mode, paths } = pointerPathSchema.parse(input)
  const planned = paths.map((path, i) => {
    const points: Point[] = []
    for (const [j, p] of path.points.entries()) {
      const point = Array.isArray(p) ? { x: p[0]!, y: p[1]! } : p
      if (point.x >= frame.width || point.y >= frame.height) {
        const x = point.x >= frame.width
        const axis = Array.isArray(p) ? (x ? '[0]' : '[1]') : (x ? '.x' : '.y')
        throw new PixelError('coordinates', `paths[${i}].points[${j}]${axis}`, 'Coordinates outside the screenshot. Choose pixels inside the latest image.')
      }
      const last = points.at(-1)
      if (last?.x !== point.x || last.y !== point.y) points.push(point)
    }
    if (points.length < 2) throw new PixelError('distinct_points', `paths[${i}].points`, 'Each path needs at least two distinct points.')
    return sample(points, path.duration_ms)
  })
  return { kind, mode, paths: planned }
}

export type PointerPath = ReturnType<typeof planPath>
