import { crc32, deflateSync } from 'node:zlib'
import type { Frame } from '../src/main/computer/desktop'

function chunk(type: string, data: Buffer) {
  const result = Buffer.alloc(12 + data.length)
  result.writeUInt32BE(data.length)
  result.write(type, 4)
  result.set(data, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}

// Paint one RGB row at a time, leaving the PNG filter byte untouched.
export function rgbScreen(width: number, height: number, paint: (row: Buffer, y: number) => void): Frame {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8)
  const stride = 1 + width * 3
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    paint(pixels.subarray(y * stride + 1, (y + 1) * stride), y)
  }
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))
  ])
  return { width, height, mimeType: 'image/png', data: png.toString('base64') }
}

// In-memory RGB fixture. A moving blue control and a one-pixel caret.
export function screen(left: number, caret = false, background = 245): Frame {
  return rgbScreen(640, 384, (row, y) => {
    row.fill(background)
    if (caret && y >= 40 && y < 60) row.fill(0, 30, 33)
    if (y >= 160 && y < 184) row.fill(Buffer.from([20, 40, 220]), left * 3, (left + 44) * 3)
  })
}
