import { promisify } from 'node:util'
import { inflate } from 'node:zlib'
import type { Frame } from './desktop'

const decompress = promisify(inflate)

// Bun.Image decodes off the JS thread but has no raw pixel output. Read only
// our own level-zero PNG's unfiltered RGBA rows, including each filter byte.
export async function framePixels(frame: Frame, resize?: Pick<Frame, 'width' | 'height'>): Promise<Buffer | undefined> {
  try {
    const { width, height } = resize ?? frame
    const image = new Bun.Image(Buffer.from(frame.data, 'base64'))
    if (resize) image.resize(width, height, { filter: 'box' })
    const png = await image.png({ compressionLevel: 0 }).buffer()
    if (png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height || png[24] !== 8 || png[25] !== 6) return
    const chunks: Buffer[] = []
    for (let offset = 8; offset < png.length;) {
      const length = png.readUInt32BE(offset)
      if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT')
        chunks.push(png.subarray(offset + 8, offset + 8 + length))
      offset += 12 + length
    }
    const stride = 1 + width * 4
    // The exact output size is known. Avoid hundreds of small async zlib
    // reads per desktop frame, leaving one spare byte for end-of-stream.
    const length = stride * height
    const pixels = await decompress(Buffer.concat(chunks), { maxOutputLength: length, chunkSize: Math.max(64, length + 1) })
    if (pixels.length !== length) return
    for (let i = 0; i < pixels.length; i += stride) if (pixels[i] !== 0) return
    return pixels
  } catch {
    return undefined
  }
}

export function deltaAt(left: Buffer, right: Buffer, i: number) {
  return Math.max(
    Math.abs(left[i]! - right[i]!),
    Math.abs(left[i + 1]! - right[i + 1]!),
    Math.abs(left[i + 2]! - right[i + 2]!)
  )
}
