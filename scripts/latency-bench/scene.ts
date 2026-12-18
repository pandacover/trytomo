// A synthetic window. No screen access, fonts, native input or external assets.
import { deflateSync, crc32 } from 'node:zlib'

const u32 = (x: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(x)
  return b
}
const chunk = (tag: string, body = Buffer.alloc(0) as Buffer) => {
  const data = Buffer.concat([Buffer.from(tag), body])
  return Buffer.concat([u32(body.length), data, u32(crc32(data))])
}

export function scene(block: number, step: number) {
  const width = 960,
    height = 600,
    pitch = width * 3 + 1
  const raw = Buffer.alloc(pitch * height)
  function rect(x: number, y: number, w: number, h: number, rgb: number) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        raw.writeUIntBE(rgb, j * pitch + 1 + 3 * i, 3)
      }
  }
  rect(0, 0, width, height, 0xeff2f8)
  rect(0, 0, width, 46, 0x24324c)
  for (let i = 0; i < 3; i++) rect(407 + i * 52, 20, 42, 6, i <= step ? 0x50e4c2 : 0x677590)
  const colors = [0x2067e4, 0x0c9964, 0xe53744]
  function icon(x: number, y: number, id: number) {
    for (let j = -32; j <= 32; j++) {
      const half = Math.floor([Math.sqrt(32 * 32 - j * j), 30, 32 - Math.abs(j)][id % 3]!)
      rect(x - half, y + j, 2 * half + 1, 1, colors[Math.floor(id / 3)]!)
    }
  }
  const target = (block * 5 + step * 4) % 9
  const index = [
    [0, 5, 1],
    [4, 2, 3],
    [1, 4, 0],
    [5, 3, 2],
  ][block]![step]!
  rect(421, 75, 118, 114, 0x24324c)
  rect(425, 79, 110, 106, 0xffffff)
  icon(480, 132, target)
  const positions = Array.from({ length: 6 }, (_, i) => ({
    x: 235 + 245 * (i % 3),
    y: 302 + 165 * Math.floor(i / 3),
  }))
  positions.forEach(({ x, y }, i) => {
    rect(x - 95, y - 62, 190, 128, 0xc2ccda)
    rect(x - 93, y - 60, 186, 122, 0xffffff)
    icon(x, y, (target + ((i - index + 6) % 6)) % 9)
  })
  const header = Buffer.concat([u32(width), u32(height), Buffer.from([8, 2, 0, 0, 0])])
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND'),
  ])
  return { url: 'data:image/png;base64,' + png.toString('base64'), center: positions[index]! }
}
