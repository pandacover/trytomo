// bun scripts/bench-observations.ts [runs]
// Paired, simulated MCP actions with production delays. No OS or model access.
import { crc32, deflateSync } from 'node:zlib'
import { disposeAll, fakeShot, harness, textOf } from '../test/computer/fakes'
import type { Bitmap } from '../src/main/computer/visual'
import type { ScreenRect } from '../src/main/computer/platform/types'

const runs = Number(process.argv[2] ?? 3)
if (!Number.isSafeInteger(runs) || runs < 1) throw Error('Expected a positive run count')

// Encode the same synthetic pixels used by the local comparator. Real PNG
// payloads let us count transmitted bytes independently of capture count.
const uint = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const chunk = (name: string, bytes: Buffer) => {
  const data = Buffer.concat([Buffer.from(name), bytes])
  return Buffer.concat([uint(bytes.length), data, uint(crc32(data))])
}
function png({ width, height, pixels }: Bitmap) {
  const rows = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([uint(width), uint(height), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))
  ]).toString('base64')
}

const cases = {
  'Known field': ['type_text', { text: 'Paris', element: 1, expect: { element: 1, value: 'Paris' } }],
  'Form toggle': ['click', { element: 1 }],
  'Dense text': ['click', { x: 300, y: 200, double: true }],
  'Visual editor': ['drag', { from_x: 300, from_y: 200, to_x: 370, to_y: 224 }],
  'Outside modal': ['click', { x: 300, y: 200, double: true }]
} as const
type Scene = keyof typeof cases

async function measure(scene: Scene, full: boolean) {
  const [name, args] = cases[scene]
  const modal = scene === 'Outside modal'
  const active = () => modal && changed ? { title: 'Confirm', process: 'notepad', id: 'dialog' } : fakeShot.window
  const bitmaps = new Map<string, Bitmap>()
  const evidence = new Set<string>()
  let changed = false, captures = 0
  const act = async () => { changed = true }
  const draw = (region?: ScreenRect) => {
    const screen = region ?? fakeShot.screen
    const scale = region ? 1 : 2
    const width = screen.width / scale, height = screen.height / scale
    const pixels = Buffer.alloc(width * height * 4, 255)
    let visible = false
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const u = screen.x + x * scale, v = screen.y + y * scale
      // Dense glyphs or a canvas with a grid. The modal is far from the selection.
      const ink = scene === 'Visual editor' ? u % 50 < 2 || v % 50 < 2 :
        v % 24 < 14 && u % 12 < 8 && (u * 7 + v * 11 + (u ^ v)) % 29 < 15
      const mark = changed && (modal ? u >= 1400 && u < 1620 && v >= 800 && v < 960 :
        scene === 'Visual editor' ? u >= 600 && u <= 740 && Math.abs(v - 400 - (u - 600) * 24 / 70) < 6 :
          u >= 600 && u < 656 && v >= 400 && v < 418)
      if (mark) visible = true
      const i = (y * width + x) * 4
      pixels[i] = pixels[i + 1] = pixels[i + 2] = mark ? 112 : ink ? 24 : 255
    }
    const frame = { width, height, pixels }
    const data = png(frame)
    bitmaps.set(data, frame)
    if (visible) evidence.add(data)
    return { data, mime: 'image/png' as const, imageWidth: width, imageHeight: height, window: active(), screen }
  }
  const h = await harness({
    foreground: async () => active(), restoreFocus: async () => active(),
    screenshot: async (_, opts) => { captures++; return draw(opts?.region) },
    elementState: async id => ({
      id, type: scene === 'Known field' ? 'Edit' : 'CheckBox', name: 'City', x: 600, y: 400, width: 56, height: 18,
      ...(scene === 'Known field' ? { value: changed ? 'Paris' : '' } : { checked: changed })
    }),
    invoke: async () => { await act(); return 'invoked' },
    setValue: async () => { await act(); return 'set' }, click: act, drag: act
  }, { productionTiming: true, decodeFrame: data => bitmaps.get(data) ?? null })
  const r = await h.reply()
  try {
    await r.tool('look_at_screen')
    captures = 0
    const start = performance.now()
    const result = await r.rawTool(name, { ...args, ...(full ? { screenshot: true } : {}) })
    const ms = performance.now() - start
    const images = (result.content as { type: string; data: string }[]).filter(b => b.type === 'image')
    const bytes = images.reduce((sum, b) => sum + Buffer.byteLength(b.data, 'base64'), 0)
    const local = scene === 'Known field' && result._meta?.['tomo/verified'] === true
    const delta = scene === 'Form toggle' && textOf(result).includes('checked: false → true')
    const shown = images.some(b => evidence.has(b.data))
    const missed = !changed || result.isError || !(shown || (!full && (local || delta)))
    if (missed || (scene !== 'Known field' && result._meta?.['tomo/verified'])) process.exitCode = 1
    return { bytes, captures, ms, missed: Number(missed) }
  } finally {
    await r.mod.end?.()
    await disposeAll()
  }
}

console.log('Synthetic PNGs, per action after initial look. Mean bytes, captures and latency. Total misses over', runs, 'runs.')
for (const scene of Object.keys(cases) as Scene[]) for (const full of [true, false]) {
  const rows: Awaited<ReturnType<typeof measure>>[] = []
  for (let i = 0; i < runs; i++) rows.push(await measure(scene, full))
  const total = (k: keyof typeof rows[number]) => rows.reduce((n, row) => n + row[k], 0)
  console.log(scene, full ? 'full' : 'auto', { bytes: total('bytes') / runs, captures: total('captures') / runs,
    ms: Math.round(total('ms') / runs), missed: total('missed') })
}
