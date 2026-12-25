import { setImmediate } from 'node:timers/promises'
import { sameFrame, type Frame } from './desktop'
import { deltaAt, framePixels } from './frame-pixels'

export interface EditRegion {
  x: number
  y: number
  width: number
  height: number
}

type Intent = 'remove' | 'add' | 'change'

interface RegionEvidence {
  changed: number
  lost: number
  added: number
  prior: number
  remaining: number
  historical?: number
  surviving?: number
}

export type EditEvidence =
  | { status: 'geometry' | 'undecodable' | 'missing' }
  | {
      status: 'compared'
      intent?: Intent
      wholeView: boolean
      changed: number
      outside: number
      outsideLost: number
      targets: RegionEvidence[]
      preserve: RegionEvidence[]
    }

// Strong channel differences discount JPEG noise. A pixel contrasting with
// *both* sides of a narrow strip is a useful trace of lines or lettering on
// light or dark backgrounds. This cannot identify an object or a hidden layer.
const threshold = 48
function differs(p: Buffer, i: number, j: number) {
  return Math.abs(p[i]! - p[j]!) >= threshold ||
    Math.abs(p[i + 1]! - p[j + 1]!) >= threshold ||
    Math.abs(p[i + 2]! - p[j + 2]!) >= threshold
}

function trace(p: Buffer, i: number, x: number, y: number, width: number, height: number) {
  const rows = 3 * (width * 4 + 1)
  return (x >= 3 && x < width - 3 && differs(p, i, i - 12) && differs(p, i, i + 12)) ||
    (y >= 3 && y < height - 3 && differs(p, i, i - rows) && differs(p, i, i + rows))
}

function fits(r: EditRegion, frame: Frame) {
  return [r.x, r.y, r.width, r.height].every(Number.isInteger) &&
    r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0 &&
    r.x + r.width <= frame.width && r.y + r.height <= frame.height
}

// The previous result normally becomes the next baseline. Retain at most one
// decode, only while its caller holds that frame, and check for buffer reuse.
let last = new WeakMap<Frame, { snapshot: Frame; pixels: Buffer }>()

export async function compareEdit({ before, after, reference, targets = [], preserve = [], intent, signal }: {
  before?: Frame
  after: Frame
  reference?: Frame
  targets?: EditRegion[]
  preserve?: EditRegion[]
  intent?: Intent
  signal?: AbortSignal
}): Promise<EditEvidence> {
  signal?.throwIfAborted()
  if (!before) return { status: 'missing' }
  const { width, height } = after
  const sameSize = (frame: Frame) => frame.width === width && frame.height === height
  if (!sameSize(before) || ![...targets, ...preserve].every(r => fits(r, after)))
    return { status: 'geometry' }
  const cached = last.get(before)
  const snapshot = { ...after }
  const priorPixels = cached && sameFrame(cached.snapshot, before) ? cached.pixels : framePixels(before)
  const nextPixels = sameFrame(before, after) ? priorPixels : framePixels(after)
  const [left, right, history] = await Promise.all([priorPixels, nextPixels,
    reference && sameSize(reference) ? (sameFrame(reference, before) ? priorPixels : framePixels(reference)) : undefined
  ])
  signal?.throwIfAborted()
  if (!left || !right) return { status: 'undecodable' }
  last = new WeakMap([[after, { snapshot, pixels: right }]])

  // Compare exactly the same screen positions. Realignment would conceal
  // whole-artwork movement. Yield during large scans for steering and pause.
  const stride = width * 4 + 1
  const regions = targets.length ? targets : [{ x: 0, y: 0, width, height }]
  const covered = targets.length ? new Uint8Array(width * height) : undefined
  const results: RegionEvidence[] = []
  for (const region of [...regions, ...preserve]) {
    const r: RegionEvidence = { changed: 0, prior: 0, remaining: 0, added: 0, lost: 0 }
    if (history) r.historical = r.surviving = 0
    for (let y = region.y; y < region.y + region.height; y++) {
      if (y !== region.y && y % 64 === 0) {
        await setImmediate()
        signal?.throwIfAborted()
      }
      for (let x = region.x, i = y * stride + x * 4 + 1; x < region.x + region.width; x++, i += 4) {
        if (covered && results.length < regions.length) covered[y * width + x] = 1
        const prior = trace(left, i, x, y, width, height)
        if (prior) r.prior++
        if (deltaAt(left, right, i) >= threshold) {
          r.changed++
          const current = trace(right, i, x, y, width, height)
          if (prior && !current) r.lost++
          if (!prior && current) r.added++
        } else if (prior) r.remaining++
        if (history && trace(history, i, x, y, width, height)) {
          r.historical!++
          if (deltaAt(history, right, i) < threshold) r.surviving!++
        }
      }
    }
    results.push(r)
  }

  let changed = results[0]!.changed, outside = 0, outsideLost = 0
  if (covered) {
    changed = 0
    for (let y = 0; y < height; y++) {
      if (y % 64 === 0) {
        await setImmediate()
        signal?.throwIfAborted()
      }
      for (let x = 0, i = y * stride + 1; x < width; x++, i += 4) {
        if (deltaAt(left, right, i) < threshold) continue
        changed++
        if (covered[y * width + x]) continue
        outside++
        if (trace(left, i, x, y, width, height) && !trace(right, i, x, y, width, height)) outsideLost++
      }
    }
  }
  return {
    status: 'compared', intent, changed, outside, outsideLost, wholeView: !targets.length,
    targets: results.slice(0, regions.length), preserve: results.slice(regions.length)
  }
}

export function describeEdit(evidence: EditEvidence) {
  const prefix = 'Visual outcome unresolved.'
  if (evidence.status !== 'compared') return prefix + ' Comparison unavailable (' + evidence.status + '). Inspect a fresh view.'
  const { targets, preserve, outside, outsideLost, changed, intent, wholeView } = evidence
  const parts = [prefix, changed ? changed + ' changed pixels.' : 'No clear change.']
  const history = targets[0]?.historical !== undefined
  const scope = wholeView ? 'Whole view' : intent ? 'Targets in order' : 'Gesture areas in order'
  parts.push(scope +
    ' (changed pixels, +/− narrow contrast, prior matches' + (history ? ', historical matches' : '') + ')')
  for (const [index, r] of targets.entries()) {
    let counts = (wholeView ? '' : '#' + (index + 1) + ' ') + r.changed + ', +' + r.added + '/−' + r.lost +
      ', ' + r.remaining + '/' + r.prior
    if (history) counts += ', ' + r.surviving + '/' + r.historical
    parts.push(counts + '.')
  }
  if (outside) parts.push(outside + ' changed elsewhere (' + outsideLost + ' lost contrast).')
  if (preserve.length) parts.push('Changed pixels in protected regions (' + preserve.map(r => r.changed).join(', ') + ').')
  if ((intent && outsideLost) || preserve.some(r => r.changed))
    parts.push('Possible collateral change. Check neighbors, movement and overlays before proceeding.')
  // The immediate pre-edit view can include replacements intended to stay.
  // Keep both counts visible, using the older traces as a hint for cleanup.
  const residue = targets.flatMap((r, i) => (r.historical ? r.surviving : r.remaining) ? [i + 1] : [])
  if (intent === 'remove' && residue.length && !wholeView)
    parts.push('Possible partial cleanup at targets ' + residue.join(', ') + '. Inspect before replacement.')
  else if (intent && changed && !wholeView && targets.some(r => !r.changed))
    parts.push('Inspect targets with no clear change before continuing.')
  if (!wholeView && targets.some(r => r.added && (r.remaining || r.surviving)))
    parts.push('If replacing marks, check for overdraw. Overlap can hide originals.')
  return parts.join(' ')
}
