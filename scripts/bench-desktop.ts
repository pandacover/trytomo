// bun scripts/bench-desktop.ts --native search|form [--separate]
// bun scripts/bench-desktop.ts --native editor BUILT_EDITOR_DIR [--path]
// Run on a dedicated desktop. Sends real input to a fresh standalone window.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makePlatform } from '../src/main/computer/platform'
import { disposeAll, harness, textOf } from '../test/computer/fakes'
import { calls, fakeApi, opts, run, text, toolResults } from '../test/fakeResponses'

const [, , flag, scenario, assets] = process.argv
if (flag !== '--native' || !['win32', 'darwin'].includes(process.platform) ||
    (scenario !== 'search' && scenario !== 'form' && !(scenario === 'editor' && assets)))
  throw Error('Use --native search, --native form or --native editor BUILT_EDITOR_DIR on a dedicated Windows or macOS desktop')

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const root = mkdtempSync(join(tmpdir(), 'tomo-desktop-'))
const title = 'Desktop validation ' + randomUUID()
const platform = makePlatform()
const start = performance.now()
let stage = 'window setup'
try {
  for (const file of ['host.cjs', scenario + '.html']) copyFileSync(join('test/desktop', file), join(root, file))
  if (scenario === 'editor') for (const file of ['editor.css', 'editor.js']) copyFileSync(join(assets!, file), join(root, file))
  const electron = process.env.TOMO_STUDY_ELECTRON ?? require('electron')
  const child = spawn(electron, [join(root, 'host.cjs'), root, title, scenario], { stdio: 'ignore' })
  const closed = new Promise<void>(resolve => {
    child.once('error', () => resolve())
    child.once('close', () => resolve())
  })
  try {
    const ready = join(root, 'ready')
    while (!existsSync(ready) && child.exitCode === null && performance.now() - start < 20000) await sleep(100)
    if (!existsSync(ready)) throw Error()
    stage = 'foreground'
    const check = async () => {
      const w = await platform.actualForeground!()
      if (w.title !== title || !w.id || w.blocked || w.modal) throw Error('Fixture lost focus')
      return w
    }
    const w = await check()
    stage = 'native controls'
    const tree = await platform.uiTree(400)
    if (tree.window.id !== w.id) throw Error()
    let frame: { width: number; height: number } | undefined
    const h = await harness({
      ...platform,
      screenshot: async (width, options) => {
        await check()
        const shot = await platform.screenshot(width, options)
        if (shot.window.id !== w.id) throw Error()
        frame = { width: shot.imageWidth, height: shot.imageHeight }
        return shot
      }
    }, { productionTiming: true })
    if (scenario === 'editor') {
      const r = await h.reply()
      const action = async (name: string, args: Record<string, unknown>) => {
        await check()
        const start = performance.now()
        const result = await r.tool(name, args)
        const failed = 'denied' in result || !!result.isError
        console.log(stage, Math.round(performance.now() - start), failed ? 'failed' : 'ok')
        if (failed) {
          console.log(textOf(result).match(/Cannot rule out activating a control|window or display changed|requires approval|permission|Cannot verify|not available|partial strokes|interrupted|blocked|stopped/i)?.[0] ?? 'Unclassified')
          throw Error()
        }
      }
      try {
        stage = 'select rectangle'
        const tool = tree.elements.find(e => e.name === 'Rectangle' && /radio/i.test(e.type))
        if (!tool) throw Error()
        await action('click', { element: tool.id, screenshot: false })
        await sleep(350)
        stage = 'select stroke'
        await check()
        const palette = await platform.uiTree(400)
        if (palette.window.id !== w.id) throw Error()
        const color = palette.elements.find(e => e.name.toLowerCase() === '#1971c2')
        if (!color) throw Error()
        await action('click', { element: color.id, screenshot: false })
        stage = 'capture'
        await action('look_at_screen', {})
        if (!frame || !w.bounds || !w.screen) throw Error()
        const { bounds, screen } = w
        const x = (bounds.x + bounds.width / 2 - screen.x) * frame.width / screen.width
        const y = (bounds.y + bounds.height / 2 - screen.y) * frame.height / screen.height
        stage = 'draw rectangle'
        if (process.argv.includes('--path')) await action('pointer_path', { paths: [{ duration_ms: 350, points: [
          { x: Math.round(x - 52), y: Math.round(y - 34) }, { x: Math.round(x + 52), y: Math.round(y + 34) }
        ] }] })
        else await action('drag', { from_x: Math.round(x - 52), from_y: Math.round(y - 34),
          to_x: Math.round(x + 52), to_y: Math.round(y + 34), screenshot: false })
      } finally { await r.mod.end?.(); await r.client.close() }
    }
    if (scenario === 'search' || scenario === 'form') {
      stage = 'keyboard sequence'
      const mod = h.cu.module({
        sessionId: 'search', messageId: 'trial', signal: AbortSignal.timeout(10000),
        step: async () => {}, attach: async () => {}
      }, { mode: h.mode })
      const key = (combo: string, focus: string) => ({ name: 'mcp__computer__press_keys', id: 'navigate',
        args: { combo, expect: { focus }, screenshot: false } })
      const fill = (label: string, value: string) => ({ name: 'mcp__computer__type_text', id: 'fill' + label,
        args: { target: { process: w.process, window: title, role: process.platform === 'win32' ? 'Edit' : 'TextField', label },
          text: value, expect: { value }, screenshot: false } })
      const actions = scenario === 'form'
        ? [fill('Subject', 'Spring'), key('tab', 'City'), fill('City', 'Paris')]
        : [key(process.platform === 'win32' ? 'ctrl+f' : 'cmd+f', 'Find'), fill('Find', 'paragraph')]
      const plans = process.argv.includes('--separate') ? actions.map(action => calls([action])) : [calls(actions)]
      const api = fakeApi(...plans, text('Done'))
      const before = performance.now()
      try {
        const results = toolResults(await run(scenario === 'search' ? 'Find paragraph' : 'Fill the draft', opts(api.fetch, {
          mcpServers: { computer: mod.server },
          canUseTool: async (name, input, o) => {
            await check()
            return (await mod.canUseTool!(name, input, o.signal))!
          }
        })))
        console.log('Sequence ms', Math.round(performance.now() - before))
        if (results.length !== (scenario === 'form' ? 3 : 2) || results.some(r => r.is_error || r.skipped || !textOf(r).includes('Local check: verified')))
          process.exitCode = 1
      } finally { await mod.end?.() }
    }
    await sleep(250)
    stage = 'independent readback'
    writeFileSync(join(root, 'finish'), '1')
    await closed
    const result = JSON.parse(readFileSync(join(root, 'result'), 'utf8'))
    console.log(scenario, result)
    if (!result.success) process.exitCode = 1
  } finally {
    if (child.exitCode === null) child.kill()
    await closed
  }
} catch {
  console.error('Desktop validation stopped at ' + stage)
  process.exitCode = 1
} finally {
  await disposeAll()
  platform.dispose()
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
