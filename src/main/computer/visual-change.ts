import type { Frame } from './desktop'
import { deltaAt, framePixels } from './frame-pixels'

const width = 160
const height = 96
const stride = 1 + width * 4
const changeThreshold = 24
const minimumCells = 16

interface Sample {
  width: number
  height: number
  hash: bigint
  pixels: Promise<Buffer | undefined>
}

function sample(frame: Frame, ...recent: (Sample | undefined)[]): Sample {
  const hash = Bun.hash.xxHash64(frame.data)
  const cached = recent.find(s => s?.hash === hash)
  return { width: frame.width, height: frame.height, hash, pixels: cached?.pixels ?? framePixels(frame, { width, height }) }
}

type Bounds = { x: number; y: number; width: number; height: number }
type Point = { x: number; y: number }
export type VisualOverlay = { kind: 'tooltip' | 'status'; bounds: Bounds }

// Map affected thumbnail cells outwards to screenshot coordinates.
function boundsFor(view: Sample, x0: number, y0: number, x1: number, y1: number): Bounds {
  const x = Math.floor(x0 * view.width / width)
  const y = Math.floor(y0 * view.height / height)
  return { x, y, width: Math.ceil(x1 * view.width / width) - x, height: Math.ceil(y1 * view.height / height) - y }
}

async function similar(a: Sample, b: Sample, settling = false, minor?: Bounds[]) {
  if (a.width !== b.width || a.height !== b.height) return false
  if (a.hash === b.hash) return true
  const [left, right] = await Promise.all([a.pixels, b.pixels])
  if (!left || !right) return false
  // A caret or compression noise should not displace the model's view.
  // Require closer agreement between polls so gradual movement can finish.
  const threshold = settling ? 8 : changeThreshold
  let changed = 0
  let drift = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * stride + 1; x < width; x++, i += 4) {
      const delta = deltaAt(left, right, i)
      if (delta >= threshold) {
        if (++changed >= minimumCells) return false
        minor?.push(boundsFor(a, x, y, x + 1, y + 1))
      }
      drift += delta
    }
  }
  // Whole-screen fades can be subtle at each individual pixel.
  return !settling || drift < width * height * 2
}

function footprint(left: Buffer, right: Buffer) {
  let changed = 0
  let x0 = width, y0 = height, x1 = 0, y1 = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * stride + 1; x < width; x++, i += 4) {
      if (deltaAt(left, right, i) < changeThreshold) continue
      changed++
      x0 = Math.min(x0, x)
      y0 = Math.min(y0, y)
      x1 = Math.max(x1, x + 1)
      y1 = y + 1
    }
  }
  return { changed, x0, y0, x1, y1 }
}

export type VisualComparison =
  | { status: 'initial' }
  | { status: 'geometry' | 'undecodable'; previousScreenshot: string }
  | { status: 'compared'; previousScreenshot: string; changedPercent: number
      bounds?: { x: number; y: number; width: number; height: number } }

/** Call serially on saved observations within one run. The diagnostic reports
 * even a single changed thumbnail pixel, without waiting for stability. */
export function createVisualComparison() {
  let previous: { view: Sample; screenshot: string } | undefined
  return async (frame: Frame, screenshot: string): Promise<VisualComparison> => {
    const prior = previous
    const view = sample(frame, prior?.view)
    const right = await view.pixels
    previous = { view, screenshot }
    if (!prior) return { status: 'initial' }
    const { screenshot: previousScreenshot, view: before } = prior
    if (before.width !== view.width || before.height !== view.height)
      return { status: 'geometry', previousScreenshot }
    const left = await before.pixels
    if (!left || !right) return { status: 'undecodable', previousScreenshot }

    const comparison: VisualComparison = { status: 'compared', previousScreenshot, changedPercent: 0 }
    if (left === right) return comparison
    const { changed, x0, y0, x1, y1 } = footprint(left, right)
    if (changed) {
      comparison.bounds = boundsFor(view, x0, y0, x1, y1)
      comparison.changedPercent = Number((100 * changed / (width * height)).toFixed(3))
    }
    return comparison
  }
}

// Only defer a single dense, recognizable overlay. Include every changed cell,
// even a remote change too small to trigger replacement on its own.
async function probableOverlay(before: Sample, after: Sample, prior?: Sample, pointer?: Point): Promise<VisualOverlay | undefined> {
  if (before.width !== after.width || before.height !== after.height) return
  const [left, right] = await Promise.all([before.pixels, after.pixels])
  if (!left || !right) return
  const { changed, x0, y0, x1, y1 } = footprint(left, right)
  const w = x1 - x0, h = y1 - y0
  if (changed < w * h * 0.8) return
  // Translucent edges can fall below threshold. Reserve a further cell on
  // each side when deciding whether the proposed input could touch them.
  const bounds = boundsFor(before, Math.max(0, x0 - 1), Math.max(0, y0 - 1),
    Math.min(width, x1 + 1), Math.min(height, y1 + 1))
  const box = boundsFor(before, x0, y0, x1, y1)
  const aspect = box.width / box.height
  // Tooltip: a newly dark, neutral, text-like strip next to the last pointer.
  // Check texture across the interior, excluding partially covered edge cells.
  if (pointer && h >= 2 && h <= 4 && w <= 20 && aspect >= 1.6 &&
      pointer.y >= box.y - box.height && pointer.y <= box.y &&
      pointer.x >= box.x - box.height && pointer.x <= box.x + box.width + box.height) {
    let low = 255, high = 0
    for (let x = x0 + 1; x < x1 - 1; x++) {
      const i = (y0 + Math.floor(h / 2)) * stride + 1 + 4 * x
      const shade = Math.max(right[i]!, right[i + 1]!, right[i + 2]!)
      if (shade > 145 || shade - Math.min(right[i]!, right[i + 1]!, right[i + 2]!) > 24 ||
          Math.max(left[i]!, left[i + 1]!, left[i + 2]!) < shade + changeThreshold) return
      low = Math.min(low, shade)
      high = Math.max(high, shade)
    }
    if (high - low >= 12) return { kind: 'tooltip', bounds }
  }
  // Status tile: a translucent square with a lighter glyph, horizontally
  // centered near the bottom. Its disappearance must restore the region from
  // the preceding authorized view. A return to old pixels alone is ambiguous.
  if (!prior || prior.width !== before.width || prior.height !== before.height ||
      aspect < 0.8 || aspect > 1.2 || h < 8 || h > 18 ||
      Math.abs(x0 + x1 - width) > 2 || y0 < height * 0.6) return
  const original = await prior.pixels
  if (!original) return
  let rimLow = 255, rimHigh = 0, centerHigh = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * stride + 1 + x * 4
      if (deltaAt(original, right, i) >= 8 || Math.min(right[i]!, right[i + 1]!, right[i + 2]!) < 240) return
      if (x === x0 || x === x1 - 1 || y === y0 || y === y1 - 1) continue
      const shade = Math.max(left[i]!, left[i + 1]!, left[i + 2]!)
      if (shade < 120 || shade - Math.min(left[i]!, left[i + 1]!, left[i + 2]!) > 16) return
      if (x === x0 + 1 || x === x1 - 2 || y === y0 + 1 || y === y1 - 2) {
        rimLow = Math.min(rimLow, shade)
        rimHigh = Math.max(rimHigh, shade)
      } else centerHigh = Math.max(centerHigh, shade)
    }
  }
  if (rimHigh - rimLow <= 16 && centerHigh - rimHigh >= 16) return { kind: 'status', bounds }
}

/** A confirmed probable overlay leaves the model's reference intact. The
 * executor must check the full proposal against its footprint before input. */
export function createVisualChangeDetector({ overlays = false } = {}) {
  let reference: Sample | undefined
  let previous: Sample | undefined
  let visible: Sample | undefined
  let prior: Sample | undefined
  let pointer: Point | undefined
  let minor: Bounds[] = []
  let reversed = false
  let pending: { sample: Sample; count: number; signal?: AbortSignal; overlay?: VisualOverlay } | undefined

  function clearPending() {
    pending = undefined
    minor = []
    // Invalidate any outstanding comparison without losing the model's view.
    if (reference) reference = { ...reference }
  }

  function reset(frame?: Frame, position?: Point) {
    const next = frame && sample(frame, reference, pending?.sample)
    // reference may have advanced to an invalidating passive sample. Only
    // frames supplied through reset can establish the older visible region.
    prior = overlays && next ? visible : undefined
    visible = next
    pointer = position
    minor = []
    if (!next || next.hash !== reference?.hash || next.width !== reference.width || next.height !== reference.height) {
      previous = undefined
      reversed = false
    }
    reference = next
    pending = undefined
  }

  async function changed(frame: Frame, signal?: AbortSignal) {
    const baseline = reference
    if (!baseline || signal?.aborted) return false
    const candidate = pending?.signal === signal ? pending : undefined
    const current = sample(frame, baseline, candidate?.sample, previous)
    if (candidate?.overlay && candidate.sample.hash === current.hash &&
        candidate.sample.width === current.width && candidate.sample.height === current.height) return false
    const cells: Bounds[] = []
    const unchanged = await similar(baseline, current, false, overlays ? cells : undefined)
    const stable = !unchanged && candidate && await similar(candidate.sample, current, true)
    const returning = !!(stable && previous && await similar(previous, current))
    const overlay = overlays && stable ? await probableOverlay(baseline, current, prior, pointer) : undefined
    if (baseline !== reference || signal?.aborted) return false
    minor = unchanged ? cells : []
    if (unchanged) {
      pending = undefined
      return false
    }
    // Let A → B → A through promptly. Repeated oscillation between the same
    // two views must settle longer before it can invalidate more decisions.
    const count = stable ? candidate.count + 1 : 1
    if (overlay) {
      pending = { sample: current, count, signal, overlay }
      return false
    }
    if (count < (returning && reversed ? 4 : 2)) {
      pending = { sample: current, count, signal }
      return false
    }
    previous = baseline
    reversed = returning
    reference = current
    pending = undefined
    return true
  }

  return {
    reset, changed, clearPending,
    hasPending: () => !!pending && !pending.overlay,
    overlay: () => pending?.overlay,
    minorChanges: () => minor
  }
}
