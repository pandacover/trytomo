/** BGRA pixels at the actual capture size. Never cache or persist these comparisons. */
export interface Bitmap {
  width: number
  height: number
  pixels: Buffer
}

export const decodeFrame = (data: string): Bitmap | null => {
  if (!process.versions.electron || !data) return null
  try {
    const { nativeImage } = require('electron') as typeof import('electron')
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
    if (!image.isEmpty()) return { ...image.getSize(), pixels: image.toBitmap() }
  } catch { /* A decode failure is unknown, never proof of success. */ }
  return null
}

/** Require a patch of changed pixels. Ignore JPEG noise and thin blinking carets. */
export function visualChange(a: Bitmap, b: Bitmap): boolean {
  if (a.width !== b.width || a.height !== b.height) return true
  let previous = 0
  const above = new Uint8Array(a.width)
  for (let y = 0; y < a.height; y++) {
    let run = 0
    previous = 0
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4
      const changed = Math.abs(a.pixels[i]! - b.pixels[i]!) + Math.abs(a.pixels[i+1]! - b.pixels[i+1]!) + Math.abs(a.pixels[i+2]! - b.pixels[i+2]!) > 96
      run = changed ? run + 1 : 0
      previous = changed && above[x] ? previous + 1 : 0
      above[x] = changed ? 1 : 0
      if (run >= 4 && previous >= 4) return true
    }
  }
  return false
}

/** A stable pair is safe to show as a crop. Ambiguity requires the full context. */
export function compareCrops(before: string, after: string, settled: string, decode = decodeFrame): 'changed' | 'unchanged' | 'unknown' {
  const a = decode(before)
  const b = decode(after)
  const c = decode(settled)
  if (!a || !b || !c || a.width !== c.width || a.height !== c.height || visualChange(b, c)) return 'unknown'
  return visualChange(a, c) ? 'changed' : 'unchanged'
}
