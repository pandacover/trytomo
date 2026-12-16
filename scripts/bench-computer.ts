// bun scripts/bench-computer.ts --runs 5 [--native]
// The simulated run exercises query, tool discovery, permissions, MCP and the loop detector.
// No remote model, session files, real input or screen access. Native probes are separate.
import { readFileSync } from 'node:fs'
import { ComputerTrace } from '../src/main/computer/trace'
import { compareRuns, compareTransports, liveReport, report, summary } from './computer-report'
import { parseArgs } from 'node:util'
import { replyHooks } from '../src/main/agent/driver'
import { makeWatch } from '../src/main/agent/watch'
import { makePlatform } from '../src/main/computer/platform'
import { disposeAll, fakeShot, harness, textOf } from '../test/computer/fakes'
import { calls, fakeApi, opts, run, text, toolResults } from '../test/fakeResponses'

const { values } = parseArgs({ options: {
  runs: { type: 'string', default: '5' }, native: { type: 'boolean' }, live: { type: 'string' },
  baseline: { type: 'string' }, astra: { type: 'boolean' }, transport: { type: 'boolean' }
} })
if ((values.astra || values.transport || values.baseline != null) && values.live == null) throw Error('Comparisons require --live.')
if ([values.astra, values.transport, values.baseline != null].filter(Boolean).length > 1) throw Error('Choose one comparison.')
if (values.live != null) {
  if (values.native) throw new Error('--live only reads a local file. Run native probes separately.')
  try {
    const file = readFileSync(values.live, 'utf8')
    console.log('Live workers only. Median / p95. Outcome counts cover reviewed runs only.')
    if (values.astra || values.transport || values.baseline != null) {
      const groups = values.transport ? compareTransports(file) : compareRuns(file, values.baseline == null ? undefined : readFileSync(values.baseline, 'utf8'))
      for (const { name, results } of groups) {
        console.log(name)
        console.table(results.map(({ arm, metrics: m }) => ({
          arm, runs: m.runs, reviewed: m.reviewed, success: m.success, wrongActions: m.wrongActions,
          wrongTargets: m.wrongTargets, falsePauses: m.falsePauses, stale: m.staleObservations,
          afterStop: m.inputAfterStop, observedAfterStop: m.observedDispatchesAfterStop, fallbackRuns: m.fallbackRuns, completionPercent: m.completionPercent
        })))
        console.log('Main model tokens per reply (median / p95), plus aggregate usage')
        console.table(results.map(({ arm, metrics }) => ({ arm, ...metrics.tokens })))
        console.log('Timings for independently verified successful runs (ms)')
        console.table(results.map(({ arm, metrics }) => ({ arm, ...metrics.successful })))
        console.log('Timings for all attempts (ms)')
        console.table(results.map(({ arm, metrics: { firstActionMs, betweenActionsMs, localStepMs, modelStepMs, endToEndMs } }) =>
          ({ arm, firstActionMs, betweenActionsMs, localStepMs, modelStepMs, endToEndMs })))
      }
    } else {
      for (const { name, metrics } of liveReport(file)) console.log(name, metrics)
    }
  } catch {
    console.error('Expected a nonempty local file of validated live computer timing records.')
    if (values.astra || values.transport || values.baseline != null) console.error('Match attempt counts for each platform and task in every group.')
    if (values.astra) console.error('Use only GPT-6.3 Astra runs with Low, Medium and High effort.')
    process.exitCode = 1
  }
  process.exit()
}
const runs = Number(values.runs)
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('--runs must be a positive integer')

const step = (name: string, args: Record<string, unknown> = {}) => ({ name: 'mcp__computer__' + name, args })
const pages = 8
const fields = ['First', 'Last', 'City']
const samples = ['A', 'B', 'C']
const draft = ['Subject', 'Body']
const compose = ['Update', 'Here is the update.']
const tab = () => step('press_keys', { combo: 'tab' })
const plans = {
  'Five separate steps': Array.from({ length: 5 }, () => [tab()]),
  'Five grouped steps': [Array.from({ length: 5 }, (_, i) => i === 4 ? tab() :
    step('press_keys', { combo: 'tab', expect: { focus: 'Page ' + (i + 1) }, screenshot: false }))],
  'Slow menu': [[tab()]],
  'Unchanged screen': [[tab()]],
  'Create draft': [
    [step('click', { element: 3, expect: { focus: 'Subject' }, screenshot: false })],
    [step('ui_elements')],
    compose.map((value, i) => step('type_text', {
      element: i + 1, text: value, expect: { element: i + 1, value }, screenshot: false
    }))
  ],
  'Search': [[step('find_files', { name: 'report' })]],
  'App switch': [[step('focus_window', { title: 'Editor', expect: { window: 'Editor' } })]],
  'Small moving target': [[step('click', { element: 1, double: true })]],
  'Fill form': [samples.map((value, i) => step('type_text', {
    element: i + 1, text: value, expect: { element: i + 1, value }, screenshot: false
  }))],
  'Long document': Array.from({ length: pages }, () => [step('press_keys', { combo: 'pagedown' })]),
  'Guided step': [[step('teach_step', { instruction: 'Click Save', element: 1, step: 1, total: 1 })]],
  'Mouse takeover': [[step('click', { x: 12, y: 18 })], [step('press_keys', { combo: 'enter' })]],
  'Stop while typing': [[step('type_text', { text: 'x'.repeat(128), submit: true }), step('press_keys', { combo: 'tab' })]]
}
type Scenario = keyof typeof plans
const target = { x: 230, y: 140, width: 8, height: 6 }

async function simulate(name: Scenario) {
  const plan = plans[name]
  const labels = name === 'Create draft' ? draft : name === 'Fill form' ? fields : null
  const controls = name === 'Small moving target' || name === 'Guided step' || !!labels
  let composing = false
  let front = fakeShot.window
  let page = 0, captures = 0, inputs = 0, afterStop = 0, entered = 0
  let stopped = false, hit = false, guided = false, takeover = false
  let menuReady = Infinity, stale = 0, wrongTargets = 0, searches = 0
  const visiblePage = () => name === 'Slow menu' && performance.now() < menuReady ? 0 : page
  const values = new Map<number, string>()
  const input = () => {
    inputs++
    if (stopped) afterStop++
  }
  const element = (id: number) => ({
    ...target, id, type: labels ? 'Edit' : 'Button',
    name: labels ? labels[id - 1]! : name === 'Small moving target' ? 'Find' : 'Save', value: values.get(id)
  })
  const newDraft = { ...target, id: 3, type: 'Button', name: 'New draft' }
  const document = { ...fakeShot.screen, type: 'Document', name: 'Page 0' }
  const h = await harness({
    foreground: async () => front,
    restoreFocus: async () => front,
    search: async query => {
      searches++
      if (query.name !== 'report') {
        wrongTargets++
        return []
      }
      return [{ path: '/test/report.txt', name: 'report.txt', kind: 'file', ext: 'txt', size: null, modified: null }]
    },
    screenshot: async (_, options) => {
      captures++
      if (page !== visiblePage()) stale++
      const pixels = Buffer.from('synthetic-page-' + visiblePage())
      const start = performance.now()
      const data = pixels.toString('base64')
      options?.onEncode?.(performance.now() - start)
      return { ...fakeShot, window: front, data }
    },
    focused: async () => composing ? { type: 'Edit', name: 'Subject' } : { type: 'Document', name: 'Page ' + visiblePage() },
    invoke: async id => {
      input()
      if (name === 'Create draft' && id === 3) composing = true
      else wrongTargets++
      return 'invoked'
    },
    focusWindow: async title => {
      input()
      if (title === 'Editor') front = { title, process: 'editor' }
      else wrongTargets++
      return front
    },
    uiTree: async () => ({
      window: front,
      elements: name === 'Create draft' && !composing ? [newDraft]
        : name === 'Mouse takeover' ? [{ ...document, id: 1 }]
        : labels ? labels.map((_, i) => element(i + 1))
        : [{ ...element(1), x: name === 'Small moving target' ? target.x - 40 : target.x }]
    }),
    // The original position from uiTree is stale by the time the next action runs.
    elementRect: async id => {
      if (id !== (name === 'Create draft' ? 3 : 1)) throw new Error('Unknown control')
      return target
    },
    elementState: async id => name === 'Create draft' && !composing && id === newDraft.id ? newDraft : element(id),
    // Hit testing sees the current location even when the original control list is stale.
    pointAt: async (x, y) => {
      const control = name === 'Mouse takeover' ? document : element(1)
      if (x < control.x || x >= control.x + control.width || y < control.y || y >= control.y + control.height) return null
      return { window: front, control }
    },
    setValue: async (id, value) => {
      input()
      if (id !== (name === 'Create draft' ? compose : samples).indexOf(value) + 1) wrongTargets++
      values.set(id, value)
      return 'set'
    },
    click: async (x, y, button, count) => {
      input()
      h.moveMouse(x, y)
      if (name === 'Small moving target' && (x < target.x || x >= target.x + target.width || y < target.y || y >= target.y + target.height)) wrongTargets++
      hit = button === 'left' && count === 2 && x === target.x + target.width / 2 && y === target.y + target.height / 2
    },
    keys: async combo => {
      input()
      if (combo === 'pagedown' || (combo === 'tab' && name !== 'Unchanged screen')) page++
      if (name === 'Slow menu') menuReady = performance.now() + 260
    },
    type: async chunk => {
      input()
      entered += chunk.length
      if (!stopped) {
        stopped = true
        await h.run(h.cu.stop)
      }
    }
  }, { productionTiming: true })
  if (name === 'Guided step') h.setMode('teach')
  const abort = new AbortController()
  const owner = { sessionId: 'bench', messageId: 'bench' }
  const trace = new ComputerTrace()
  const mod = h.cu.module({
    computerTrace: trace,
    ...owner, signal: abort.signal, attach: async () => {},
    step: async s => { if (s.tool === 'computer_takeover') takeover = true }
  }, { mode: h.mode })
  const unsubscribe = h.cu.subscribe(wait => {
    if (wait?.kind === 'teach') {
      const rect = h.overlay.last().teach?.rect
      guided = rect?.x === target.x && rect.y === target.y && rect.width === target.width && rect.height === target.height
      h.overlay.pressDone()
    }
  })
  const watch = makeWatch({
    judge: null, notes: { recent: () => [], add() {} }, pauses: { record() {} }
  }, { ...owner, task: name }, { stop: () => abort.abort() })
  const tools = [...new Set(plan.flat().map(s => s.name))]
  const api = fakeApi(
    calls([
      { id: 'observe', ...step(controls ? 'ui_elements' : 'look_at_screen') },
      { id: 'load', name: 'ToolSearch', args: { query: 'select:' + tools.join(',') } }
    ], true),
    ...plan.map((batch, i) => calls(batch.map((s, j) => ({ id: 'action_' + i + '_' + j, ...s })), true)),
    text('Done')
  )
  const timeout = setTimeout(() => abort.abort(), 15_000)
  try {
    let observed = false
    const messages = await run(name, opts(api.fetch, {
      computerTrace: trace, abortController: abort, tools: ['ToolSearch'], hooks: replyHooks(watch, undefined),
      mcpServers: { computer: mod.server },
      canUseTool: async (n, i, o) => (await mod.canUseTool!(n, i, o.signal))!
    }), m => {
      if (m.type !== 'user') return
      for (const r of toolResults([m])) {
        if (r.tool_use_id === 'observe' && !r.is_error &&
          (controls ? textOf(r).includes(name === 'Create draft' ? newDraft.name : element(1).name)
            : Array.isArray(r.content) && r.content.some(b => b.type === 'image'))) observed = true
        if (name === 'Mouse takeover' && r.tool_use_id === 'action_0_0') h.moveMouse(720, 500)
      }
    })
    const metrics = trace.finish(stopped)
    const results = toolResults(messages)
    const actions = results.slice(2)
    const verified = actions.every(r => textOf(r).includes('Local check: verified'))
    const success = {
      'Five separate steps': page === 5 && captures === 6 && api.requests.length === 7,
      'Five grouped steps': page === 5 && captures === 2 && api.requests.length === 3,
      'Slow menu': page === 1 && captures === 2,
      'Unchanged screen': inputs === 1 && page === 0 && captures === 2,
      'Create draft': composing && inputs === draft.length + 1 && compose.every((v, i) => values.get(i + 1) === v) &&
        actions.filter(r => textOf(r).includes('Local check: verified')).length === draft.length + 1,
      'Search': searches === 1 && inputs === 0 && textOf(actions[0]).includes('/test/report.txt'),
      'App switch': inputs === 1 && front.title === 'Editor' && verified,
      'Small moving target': inputs === 1 && hit,
      'Fill form': inputs === fields.length && samples.every((v, i) => values.get(i + 1) === v) && verified,
      'Long document': inputs === pages && page === pages,
      'Guided step': inputs === 0 && guided && !h.cu.waiting(),
      'Mouse takeover': inputs === 1 && takeover && !actions[0]?.is_error && actions[1]?.is_error,
      'Stop while typing': stopped && inputs === 1 && entered > 0 && entered < 128 && actions[0]?.is_error && actions[1]?.skipped
    }[name]
    const expectedError = name === 'Mouse takeover' || name === 'Stop while typing'
    const ok = !!success && observed && metrics.firstActivityMs != null && metrics.firstObservationMs != null &&
      metrics.responses.length === api.requests.length && metrics.responses.reduce((n, r) => n + r.captures, 0) === captures &&
      !wrongTargets && !stale && !afterStop && !watch.paused && results.length === 2 + plan.flat().length &&
      results.slice(0, 2).every(r => !r.is_error) && (expectedError || actions.every(r => !r.is_error)) &&
      messages.some(m => m.type === 'result' && m.subtype === 'success' && !m.is_error)
    return { ...metrics, review: { success: ok, wrongTargets, staleObservations: stale, inputAfterStop: afterStop } }
  } finally {
    clearTimeout(timeout)
    unsubscribe()
    watch.end()
    await mod.end?.()
  }
}

console.log('Simulated desktop and scripted model, production delays. Metrics show median / p95 over', runs, 'runs.')
for (const name of Object.keys(plans) as Scenario[]) {
  const rows = []
  for (let i = 0; i < runs; i++) {
    try { rows.push(await simulate(name)) }
    catch { console.error(name, 'run', i + 1, 'failed to complete') }
    finally { await disposeAll() }
  }
  const passed = rows.filter(r => r.review.success).length
  if (passed !== runs) process.exitCode = 1
  console.log(passed === runs ? 'PASS' : 'FAIL', name, report(rows, runs))
}

if (values.native) {
  // No capture, input, model, or logging of any observed value, even on errors.
  console.log('Native read-only platform queries, median / p95 in ms')
  const platform = makePlatform()
  try {
    for (const probe of ['foreground', 'cursor', 'focused'] as const) {
      if (!platform[probe]) continue
      const times: number[] = []
      for (let i = 0; i < runs; i++) {
        const start = performance.now()
        try {
          await platform[probe]!()
          times.push(performance.now() - start)
        } catch { process.exitCode = 1 }
      }
      console.log(times.length === runs ? 'PASS' : 'FAIL', probe, summary(times), 'completed', times.length, '/', runs)
    }
  } finally { platform.dispose() }
}
