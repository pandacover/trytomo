import { inflateSync } from 'node:zlib'
import type { Frame } from './desktop'

const width = 160
const height = 96
const stride = 1 + width * 4
const changeThreshold = 24

// Bun.Image downsamples JPEG during decode, off the JS thread. It has no raw
// pixel output. Read only our own level-zero PNG's unfiltered RGBA scanlines.
async function thumbnail(data: string) {
  try {
    const png = await new Bun.Image(Buffer.from(data, 'base64'))
      .resize(width, height, { filter: 'box' }).png({ compressionLevel: 0 }).buffer()
    if (png[24] !== 8 || png[25] !== 6) return
    const chunks: Buffer[] = []
    for (let offset = 8; offset < png.length;) {
      const length = png.readUInt32BE(offset)
      if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT')
        chunks.push(png.subarray(offset + 8, offset + 8 + length))
      offset += 12 + length
    }
    const pixels = inflateSync(Buffer.concat(chunks), { maxOutputLength: stride * height })
    if (pixels.length !== stride * height) return
    for (let i = 0; i < pixels.length; i += stride) if (pixels[i] !== 0) return
    return pixels
  } catch {
    // Opaque adapter payloads can still be compared for exact stability.
    return undefined
  }
}

interface Sample {
  width: number
  height: number
  hash: bigint
  pixels: Promise<Buffer | undefined>
}

function sample({ width, height, data }: Frame, ...recent: (Sample | undefined)[]): Sample {
  const hash = Bun.hash.xxHash64(data)
  const cached = recent.find(s => s?.hash === hash)
  return { width, height, hash, pixels: cached?.pixels ?? thumbnail(data) }
}

function deltaAt(left: Buffer, right: Buffer, i: number) {
  return Math.max(
    Math.abs(left[i]! - right[i]!),
    Math.abs(left[i + 1]! - right[i + 1]!),
    Math.abs(left[i + 2]! - right[i + 2]!)
  )
}

async function similar(a: Sample, b: Sample, settling = false) {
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
      if (delta >= threshold && ++changed >= 16) return false
      drift += delta
    }
  }
  // Whole-screen fades can be subtle at each individual pixel.
  return !settling || drift < width * height * 2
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
    if (changed) {
      // Map the affected thumbnail cells outwards to screenshot coordinates.
      const x = Math.floor(x0 * view.width / width)
      const y = Math.floor(y0 * view.height / height)
      comparison.bounds = {
        x, y, width: Math.ceil(x1 * view.width / width) - x, height: Math.ceil(y1 * view.height / height) - y
      }
      comparison.changedPercent = Number((100 * changed / (width * height)).toFixed(3))
    }
    return comparison
  }
}

/** One model-visible view, its predecessor and one unconfirmed change. */
export function createVisualChangeDetector() {
  let reference: Sample | undefined
  let previous: Sample | undefined
  let reversed = false
  let pending: { sample: Sample; count: number; signal?: AbortSignal } | undefined

  function clearPending() {
    pending = undefined
    // Invalidate any outstanding comparison without losing the model's view.
    if (reference) reference = { ...reference }
  }

  function reset(frame?: Frame) {
    const next = frame && sample(frame, reference, pending?.sample)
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
    const unchanged = await similar(baseline, current)
    const stable = !unchanged && candidate && await similar(candidate.sample, current, true)
    const returning = !!(stable && previous && await similar(previous, current))
    if (baseline !== reference || signal?.aborted) return false
    if (unchanged) {
      pending = undefined
      return false
    }
    // Let A → B → A through promptly. Repeated oscillation between the same
    // two views must settle longer before it can invalidate more decisions.
    const count = stable ? candidate.count + 1 : 1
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

  return { reset, changed, clearPending }
}
