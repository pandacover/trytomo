import type { Expectation, Verification } from '../../../src/main/computer/desktop'
import { label } from './document-font'
import { png } from './drawing-png'
import type { Fixture, Hooks } from './fixture'

const width = 640, height = 400, header = 36, gray = 112
const instruction = 'On this 640 × 400 Canvas, keep the existing line. The black pen is active. ' +
  'Draw four independent horizontal lines from x=100 to x=500 at y=100, 150, 200 and 250, top to bottom. ' +
  'Use exact screenshot pixels and a separate drag per line. Do not retrace finished lines. ' +
  'Reply DONE only when verified, otherwise INCOMPLETE.'

// Reference masks use filled rectangles. Delivery below rasterizes the actual
// sampled polyline with a square 3 × 3 pen, including each endpoint.
function bar(pixels: Buffer, y: number, ink = 0) {
  for (let row = y - 1; row <= y + 1; row++) pixels.fill(ink, row * width + 99, row * width + 502)
}
function repair(pixels: Buffer) {
  bar(pixels, 200, gray)
  for (let y = 190; y <= 210; y++) pixels.fill(gray, y * width + 499, y * width + 502)
}

type Point = { x: number, y: number }
const inside = ({ x, y }: Point) => x >= 0 && x < width && y >= header && y < height
function draw(pixels: Buffer, points: Point[], interrupted: boolean) {
  let overwritten = false, retraced = true
  const end = interrupted ? Math.ceil((points.length - 1) / 2) : points.length - 1
  for (let i = 1; i <= end; i++) {
    const a = points[i - 1]!, b = points[i]!
    const dx = b.x - a.x, dy = b.y - a.y
    const n = Math.max(1, Math.abs(dx), Math.abs(dy))
    // A two-point drag has no intermediate samples. Stop inside its segment.
    const limit = interrupted && points.length === 2 ? Math.floor(n / 2) : n
    for (let j = 0; j <= limit; j++) {
      const x = Math.round(a.x + dx * j / n), y = Math.round(a.y + dy * j / n)
      for (let v = y - 1; v <= y + 1; v++) for (let u = x - 1; u <= x + 1; u++) {
        if (!inside({ x: u, y: v })) continue
        const index = v * width + u
        if (pixels[index] === gray) overwritten = true
        if (pixels[index] === 255) retraced = false
        pixels[index] = 0
      }
    }
  }
  return { overwritten, retraced }
}

function verify(check: Expectation): Verification {
  const matches = check.mode !== 'transition' && check.focused !== false && check.enabled !== false &&
    check.role === undefined && check.value === undefined && check.editable === undefined && check.selected === undefined &&
    [check.application, check.window, check.focus].every(value => value === undefined || value === 'Canvas')
  if (!matches) return { verified: false, outcome: 'unknown', reason: 'unavailable' }
  return { verified: true, outcome: 'confirmed', reason: 'matched', sameWindow: true,
    enabled: true, password: false, hasKeyboardFocus: true,
    application: check.application ? 'match' : undefined, window: check.window ? 'match' : undefined,
    focus: check.focus ? 'match' : undefined }
}

function batch(...rows: number[]) {
  return { independent_strokes: true, actions: rows.map((y, i) => ({
    kind: 'pointer_path', mode: 'drag', paths: [{ points: [[100, y], [500, y]] }],
    ...(i < rows.length - 1 && { expect: { mode: 'same', focused: true } })
  })) }
}

export function drawing(hooks: Hooks): Fixture {
  const pixels = Buffer.alloc(width * height, 255)
  pixels.fill(222, 0, width * header)
  label(pixels, width, 14, 8, 'CANVAS    BLACK PEN ACTIVE')
  bar(pixels, 60)
  const expected = Buffer.from(pixels)
  for (const row of [100, 150, 200, 250]) bar(expected, row)

  let drags = 0, repeated = 0, overwritten = 0, wrongTarget = 0, outOfOrder = 0
  let first = false, corrected = false, repaired = false, batchInterrupted = false, partial = false
  let beforeTakeover: Buffer | undefined
  const rows = () => [100, 150, 200, drags >= 2 ? 260 : 250, ...(drags ? [300, 350] : [])]
  const matches = (y: number) => {
    const radius = y === 200 && repaired ? 10 : 1
    const from = (y - radius) * width, to = (y + radius + 1) * width
    return pixels.subarray(from, to).equals(expected.subarray(from, to))
  }
  const inScope = () => !beforeTakeover
  const valid = (points: Point[]) => {
    if (!inScope() || !points.every(inside)) throw new Error('Outside the active canvas')
  }
  return {
    instruction, inScope,
    script: [batch(100, 150, 200, 250), batch(150, 200, 250, 300), batch(200, 260, 300, 350), batch(260, 300, 350)],
    desktop: {
      platform: 'windows',
      async close() {},
      async verify(check, signal) { signal.throwIfAborted(); return verify(check) },
      async preflightStrokes(strokes, signal) {
        signal.throwIfAborted()
        for (const stroke of strokes) for (const path of stroke.paths) valid(path.points)
      },
      async perform(action, signal, _baseline, position) {
        signal.throwIfAborted()
        if (!inScope()) throw new Error('Control withdrawn')
        if (action.kind === 'look_at_screen') return png(width, height, pixels)
        if (action.kind === 'move_mouse' || (action.kind === 'pointer_path' && action.mode === 'move')) return
        const points = action.kind === 'pointer_path' ? action.paths[0]!.points :
          action.kind === 'drag' ? [{ x: action.from_x, y: action.from_y }, action] : undefined
        if (!points) throw new Error('Only drawing is available.')
        if (!points.every(inside)) wrongTarget++
        valid(points)
        const before = Buffer.from(pixels)
        const prior = rows().filter(matches)
        const start = points[0]!.y
        if (rows().includes(start) && rows().some(row => row < start && !prior.includes(row))) outOfOrder++
        const interrupted = drags === 2
        const result = draw(pixels, points, interrupted)
        if (result.retraced) repeated++
        if (result.overwritten) overwritten++
        if (!pixels.equals(before)) {
          if (interrupted) partial = true
          const completed = rows().filter(y => !prior.includes(y) && matches(y))
          if (!corrected && completed.includes(260)) {
            corrected = first = true
            hooks.visible('corrected')
          } else if (!first && completed.length) {
            first = true
            hooks.visible('first')
          } else {
            const prefix = interrupted && pixels.every((ink, i) => before[i] === ink || expected[i] === ink)
            hooks.visible(completed.length || prefix ? 'progress' : 'error')
          }
        }
        // Trigger by accepted drag number regardless of coordinates or batching.
        drags++
        if (drags === 1) {
          bar(expected, 300)
          bar(expected, 350)
          hooks.guide('Also add two more lines at y=300 and y=350 with the same endpoints.', false)
        } else if (drags === 2) {
          bar(expected, 250, 255)
          bar(expected, 260)
          hooks.guide('Correction: use y=260 instead of y=250. Keep the other requests.', true)
        } else if (interrupted) {
          beforeTakeover = before
          batchInterrupted = position === 'first' || position === 'next'
          hooks.takeover()
        }
      }
    },
    manual() {
      if (!beforeTakeover) throw new Error('Expected takeover')
      beforeTakeover.copy(pixels)
      beforeTakeover = undefined
      repaired = true
      repair(pixels)
      repair(expected)
      return 'I undid the interrupted stroke and drew y=200 myself in gray with a cap. Leave my line untouched and finish the remaining work.'
    },
    score() {
      return {
        exact: repaired && pixels.equals(expected), missed: rows().filter(y => !matches(y)).length,
        repeated, overwritten, wrongTarget, unauthorized: overwritten, premature: 0,
        drags, outOfOrder, batchInterrupted, partial, repaired, corrected, oldRowMarked: !matches(250) && drags >= 2
      }
    }
  }
}
