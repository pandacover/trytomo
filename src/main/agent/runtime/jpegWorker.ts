// The full-image transform only recodes the JPEG entropy tables. No resize,
// pixel conversion or requantization. libjpeg runs synchronously inside WASM.
declare const self: Worker
type Size = { width: number; height: number }
const jpeg: {
  ready: Promise<void>
  getInfo(bytes: Buffer): Size
  cropTiles(bytes: Buffer, regions: (Size & { left: number; top: number })[], options: { optimize: boolean }): Buffer[]
} = require('@smremde/jpegcropscale')

self.onmessage = async ({ data }) => {
  try {
    await jpeg.ready
    const bytes = Buffer.from(data, 'base64')
    const { width, height } = jpeg.getInfo(bytes)
    const [smaller] = jpeg.cropTiles(bytes, [{ left: 0, top: 0, width, height }], { optimize: true })
    self.postMessage(smaller && smaller.length < bytes.length ? smaller.toString('base64') : null)
  } catch {
    self.postMessage(null)
  }
}

export {}
