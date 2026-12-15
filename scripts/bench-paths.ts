// bun scripts/bench-paths.ts
// Scripted responses through the real query and MCP loop. The fake adapter
// records trajectories in native pixels, without moving the user's pointer.
import { disposeAll, fakeShot, harness } from '../test/computer/fakes'
import { calls, fakeApi, opts, run, text, toolResults } from '../test/fakeResponses'

const strokes = [100, 150, 200].map(y => ({
  duration_ms: 250,
  points: [{ x: 40, y }, { x: 70, y: y + 22 }, { x: 100, y: y + 30 }, { x: 130, y: y + 22 }, { x: 160, y }]
}))
type Point = { x: number; y: number }

async function measure(group: boolean) {
  const trajectories: Point[][] = []
  const bounds = fakeShot.screen
  const win = { ...fakeShot.window, id: 'drawing', bounds, screen: bounds }
  const controls = [
    { ...bounds, id: 1, type: 'Document', name: 'Canvas' },
    { x: 4, y: 4, width: 24, height: 24, id: 2, type: 'Button', name: 'Pen', selected: true }
  ]
  const h = await harness({
    foreground: async () => win, restoreFocus: async () => win,
    screenshot: async () => ({ ...fakeShot, window: win }),
    uiTree: async () => ({ window: win, elements: controls }),
    elementState: async id => controls[id - 1] ?? null,
    checksPathSurface: true,
    pointerPath: async samples => {
      trajectories.push([...samples])
      const last = samples.at(-1)!
      h.moveMouse(last.x, last.y)
    },
    drag: async (x, y, toX, toY) => {
      // An ideal straight line is the most accurate endpoint-only baseline.
      trajectories.push(Array.from({ length: 241 }, (_, i) => ({
        x: x + (toX - x) * i / 240, y: y + (toY - y) * i / 240
      })))
      h.moveMouse(toX, toY)
    }
  })
  const mod = h.cu.module({
    sessionId: 'sim', messageId: 'sim', signal: new AbortController().signal,
    step: async () => {}, attach: async () => {}
  }, { mode: h.mode })
  const tool = 'mcp__computer__' + (group ? 'pointer_path' : 'drag')
  const api = fakeApi(
    calls([
      { name: 'mcp__computer__look_at_screen', id: 'look' },
      { name: 'mcp__computer__ui_elements', id: 'controls' },
      { name: 'ToolSearch', args: { query: 'select:' + tool }, id: 'load' }
    ]),
    ...(group ? [calls([{ name: tool, id: 'group', args: { paths: strokes, surface: 1, tool: 2 } }])] :
      strokes.map(({ points }, i) => calls([{ name: tool, id: 'drag' + i, args: {
        from_x: points[0]!.x, from_y: points[0]!.y, to_x: points.at(-1)!.x, to_y: points.at(-1)!.y, screenshot: true
      } }]))),
    text('Done')
  )
  try {
    const results = toolResults(await run('Draw three arcs', opts(api.fetch, {
      tools: ['ToolSearch'], mcpServers: { computer: mod.server },
      canUseTool: async (n, i, o) => (await mod.canUseTool!(n, i, o.signal))!
    })))
    if (trajectories.length !== strokes.length || results.some(r => r.is_error))
      throw Error('Simulated drawing did not complete: ' + JSON.stringify(results.filter(r => r.is_error)))
    const maxError = Math.max(...strokes.flatMap(({ points }, i) => points.map(p =>
      Math.min(...trajectories[i]!.map(q => Math.hypot(q.x - p.x * 2, q.y - p.y * 2))))))
    console.log(group ? 'Continuous paths' : 'Endpoint drags', { requests: api.requests.length, maximumVertexErrorPx: maxError })
    if (group && maxError !== 0) process.exitCode = 1
  } finally {
    await mod.end?.()
    await disposeAll()
  }
}
console.log('Simulated three-stroke task. Request counts include observation, discovery and final answer.')
await measure(false)
await measure(true)
