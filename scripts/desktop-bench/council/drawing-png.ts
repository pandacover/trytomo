import { crc32, deflateSync } from 'node:zlib'
import type { Frame } from '../../../src/main/computer/desktop'

function chunk(name: string, data: Buffer) {
  const bytes = Buffer.alloc(data.length + 12)
  bytes.writeUInt32BE(data.length)
  bytes.write(name, 4, 4, 'ascii')
  data.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

// 8-bit grayscale, one unfiltered scanline per row. No external image tools.
export function png(width: number, height: number, pixels: Buffer): Frame {
  if (pixels.length !== width * height) throw new Error('Incorrect pixel count')
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  const rows = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++)
    pixels.copy(rows, y * (width + 1) + 1, y * width, (y + 1) * width)
  const data = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))
  ]).toString('base64')
  return { width, height, data, mimeType: 'image/png' }
}
