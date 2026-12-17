import { expect, test } from 'bun:test'
import { planPath, pointerPathSchema } from '../src/main/computer/paths'

const frame = { width: 1440, height: 810 }
const point = (x: number, y = 0) => ({ x, y })
const stroke = (points = [point(0), point(100)], duration_ms = 320) => ({ points, duration_ms })
const drag = (...paths: ReturnType<typeof stroke>[]) => ({ kind: 'pointer_path' as const, mode: 'drag' as const, paths })

test('hover paths preserve the turn at its distance-weighted time and reach the last pixel', () => {
  const path = stroke([point(1349, 779), point(1439, 779), point(1439, 809)])
  const plan = planPath({ ...drag(path), mode: 'move' }, frame)
  expect(plan.mode).toBe('move')
  const samples = plan.paths[0]!.points
  expect(samples[0]).toEqual({ x: 1349, y: 779, ms: 0 })
  expect(samples).toContainEqual({ x: 1439, y: 779, ms: 240 })
  expect(samples.at(-1)).toEqual({ x: 1439, y: 809, ms: 320 })
  for (const [i, p] of samples.entries()) {
    expect(p.y === 779 || p.x === 1439).toBe(true)
    if (i > 0) expect(p.ms - samples[i - 1]!.ms).toBeWithin(0, 17)
  }
})

test('a drag can trace a closed outline with repeated vertices or a short mark', () => {
  const start = point(0)
  const paths = [stroke([start, start, point(30), point(0, 30), start]), stroke([start, point(1)], 80)]
  const plan = planPath(drag(...paths), frame)
  const loop = plan.paths[0]!.points
  expect(loop[0]).toEqual({ ...start, ms: 0 })
  expect(loop.at(-1)).toEqual({ ...start, ms: 320 })
  expect(loop).toContainEqual({ x: 30, y: 0, ms: 94 })
  expect(loop).toContainEqual({ x: 0, y: 30, ms: 226 })
  expect(plan.paths[1]!.points.at(-1)).toEqual({ x: 1, y: 0, ms: 80 })
})

test('all six whiskers fit one action and start independent clocks', () => {
  const paths = [
    stroke([point(650, 443), point(495, 419)]), stroke([point(650, 457), point(488, 457)]),
    stroke([point(650, 470), point(500, 495)]), stroke([point(788, 443), point(944, 419)]),
    stroke([point(788, 457), point(950, 457)]), stroke([point(788, 470), point(938, 495)])
  ]
  const plan = planPath(drag(...paths), frame)
  expect(plan.paths).toHaveLength(6)
  for (const [i, { points }] of plan.paths.entries()) {
    expect(points[0]).toEqual({ ...paths[i]!.points[0]!, ms: 0 })
    expect(points.at(-1)).toEqual({ ...paths[i]!.points[1]!, ms: 320 })
  }
})

test('long strokes preserve every waypoint across a group', () => {
  const paths = [100, 200].map(y => ({
    points: Array.from({ length: 160 }, (_, x) => [x, y + x % 2])
  }))
  const plan = planPath({ ...drag(), paths }, frame)
  expect(plan.paths.map(path => path.points.map(({ x, y }) => [x, y]))).toEqual(paths.map(path => path.points))
})

test('malformed paths are rejected at the tool boundary', () => {
  for (const input of [
    drag(), drag(stroke([point(0)])),
    drag(stroke([point(0), point(-1)])), drag(stroke([point(0), point(1, 0.5)])),
    drag(stroke(undefined, 0)), drag(stroke(undefined, -5)), drag(stroke(undefined, 100.5)),
    drag(stroke(undefined, Number.MAX_SAFE_INTEGER + 1)),
    ...[[1], [1, 2, 3], [-1, 3], [1, 0.5], [1, '2']].map(pair =>
      ({ ...drag(), paths: [{ points: [[0, 0], pair] }] })),
    { ...drag(stroke()), mode: 'click' }, { ...drag(stroke()), expect: { window: 'Editor' } }
  ]) expect(pointerPathSchema.safeParse(input).success).toBe(false)
})

test('the whole group is checked before dispatch, including intermediate points of the last stroke', () => {
  for (const p of [point(1440), point(1, 810)]) {
    const invalid = drag(stroke(), stroke([point(1), p, point(3)]))
    expect(() => planPath(invalid, frame)).toThrow('outside the screenshot')
  }
  expect(() => planPath(drag(stroke(), stroke([point(1), point(1)])), frame)).toThrow('distinct points')
})

test('compact pairs and legacy points yield the same native samples and preserve closed paths', () => {
  const points = [[20, 20], [90, 20], [90, 20], [40, 80], [20, 20]]
  const legacy = points.map(p => point(p[0]!, p[1]!))
  const plan = planPath({ ...drag(), paths: [{ points }, { points: legacy }] }, frame)
  expect(plan.paths[0]).toEqual(plan.paths[1])
  const samples = plan.paths[0]!.points
  expect(samples[0]).toEqual({ x: 20, y: 20, ms: 0 })
  expect(samples.at(-1)).toMatchObject({ x: 20, y: 20 })
  expect(samples.at(-1)!.ms).toBeGreaterThan(0)
  expect(() => planPath({ ...drag(), paths: [{ points: [[0, 0], [1440, 1]] }] }, frame)).toThrow('outside')
  expect(() => planPath({ ...drag(), paths: [{ points: [[10, 20], point(10, 20)] }] }, frame)).toThrow('distinct')
})

test('automatic pacing speeds up on straights and slows down on both sides of a corner', () => {
  const auto = (points: number[][]) => planPath({ ...drag(), paths: [{ points }] }, frame).paths[0]!.points
  const short = auto([[0, 0], [160, 0]])
  const straight = auto([[0, 0], [160, 0], [320, 0]])
  const turn = auto([[0, 0], [160, 0], [160, 160]])
  expect(short.at(-1)!.ms).toBeLessThan(straight.at(-1)!.ms)
  expect(straight.at(-1)!.ms).toBeLessThan(turn.at(-1)!.ms)
  const corner = turn.findIndex(p => p.x === 160 && p.y === 0)
  expect(corner).toBeGreaterThan(1)
  const pace = (i: number) => {
    const a = turn[i - 1]!, b = turn[i]!
    return (b.ms - a.ms) / Math.hypot(b.x - a.x, b.y - a.y)
  }
  expect(pace(1)).toBeGreaterThan(pace(Math.floor(corner / 2)))
  expect(pace(corner)).toBeGreaterThan(pace(corner - 1))
  expect(pace(corner + 1)).toBeGreaterThan(pace(corner + 2))
  for (let i = 1; i < turn.length; i++) expect(turn[i]!.ms).toBeGreaterThan(turn[i - 1]!.ms)
})

test('explicit timing supports short, long and grouped paths without allocating by wait duration', () => {
  // The first car plan previously failed the 4000 ms group check.
  const durations = [1800, 500, 400, 1200, 1200, 1000, 1000, 500]
  const plan = planPath({ ...drag(), paths: durations.map(duration_ms => ({
    points: [[0, 10], [130, 10]], duration_ms
  })) }, frame)
  expect(plan.paths.map(p => p.points.at(-1)!.ms)).toEqual(durations)
  const short = planPath(drag(stroke(undefined, 1)), frame).paths[0]!.points
  expect(short.at(-1)!.ms).toBe(1)
  const long = planPath(drag(stroke(undefined, Number.MAX_SAFE_INTEGER)), frame).paths[0]!.points
  expect(long.at(-1)!.ms).toBe(Number.MAX_SAFE_INTEGER)
  expect(long.length).toBeLessThanOrEqual(101)
})
