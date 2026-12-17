// bun scripts/bench-core.ts --runs 5
// Script the provider only. Both routes use the real driver, policies, MCP and
// ComputerUse service, with a fresh SQLite profile and the same simulated form.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Layer, ManagedRuntime } from 'effect'
import { within } from '../src/main/bounded'
import { ComputerUse } from '../src/main/computer'
import { createCoreController } from '../src/main/core/controller'
import type { CoreSnapshot } from '../src/shared/core'
import type { CoreAttempt } from '../src/main/core/contracts'
import { coreFeed } from '../src/main/core/feed'
import { makeCoreExecutorWith } from '../src/main/core/executor'
import { Db } from '../src/main/services/Db'
import { Jobs } from '../src/main/services/Jobs'
import { fakeOverlay, fakePlatform, fakeShot } from '../test/computer/fakes'
import { makeTestApp } from '../test/kit'

const paths = ['legacy', 'direct', 'recovery'] as const
const fixtures = ['form', 'repeated failure'] as const
type Path = typeof paths[number]
type Fixture = typeof fixtures[number]
const now = () => performance.now()

async function trial(path: Path, fixture: Fixture) {
  const form = fixture === 'form'
  const text = form ? 'Fill City with Lyon and Country with France.' : 'Fill City with Lyon.'
  const fields = ['City', 'Country', 'Notes'].map((name, i) => ({
    id: i + 1, type: 'Edit', name, value: '', x: 30, y: 30 + 50 * i, width: 200, height: 36
  }))
  const expected = ['Lyon', 'France', '']
  let wrongTargets = 0, writes = 0, attempts = 0
  const { p, calls } = fakePlatform({
    uiTree: async () => ({ window: fakeShot.window, elements: structuredClone(fields) }),
    elementState: async id => structuredClone(fields[id - 1] ?? null),
    setValue: async (id, value, observed) => {
      writes++
      if (!form || !fields[id - 1] || value !== expected[id - 1]) wrongTargets++
      const field = fields[id - 1]
      if (!field || field.value || (observed && (observed.id !== id || observed.value !== field.value)))
        throw new Error('Stale field')
      field.value = value
      return 'set'
    },
    type: async () => { wrongTargets++ },
    focusWindow: async () => { wrongTargets++; return fakeShot.window }
  })
  const dir = mkdtempSync(join(tmpdir(), 'tomo-core-bench-'))
  let start = 0, route = -1, model = 0, report = false
  const terminal = Promise.withResolvers<boolean>()
  // A small, measured fixture delay per scripted decision. Never charge MCP
  // execution or time between a worker and the primary to the provider.
  const think = async () => {
    const begin = now()
    await Bun.sleep(3)
    model += now() - begin
  }
  const app = makeTestApp({
    dir, computer: { platform: p, overlay: fakeOverlay().port },
    onEvent(e) {
      if (report && e.type === 'done') terminal.resolve(true)
    },
    script: async function* (turn) {
      const last = turn.call.prompt.at(-1)?.text ?? ''
      if (path === 'legacy' && last.includes('kind="report"')) {
        await think()
        yield* turn.text('Report received.')
        report = true
      } else if (path === 'legacy' && !last.includes('kind="task"')) {
        if (turn.call.options.persistSession === false) {
          await think()
          yield* turn.text('{"decision":"pause","reason":"No progress"}')
        } else {
          await think()
          yield* turn.tool('mcp__team__start_job', { bot: 'yourself', title: 'Form', task: text, mode: 'do' })
          yield* turn.text('Working on the form.')
        }
      } else {
        route = now() - start - model
        await think()
        yield* turn.tool('mcp__computer__ui_elements')
        for (let i = 0; i < (form ? 2 : 12); i++) {
          await think()
          const element = form ? i + 1 : 999
          const value = form ? expected[i]! : 'Lyon'
          attempts++
          yield* turn.tool('mcp__computer__type_text', {
            element, text: value, expect: { element, value }, screenshot: false
          })
        }
        await think()
        // Deliberately overclaim when the stale ID never worked.
        yield* turn.text('Done.')
      }
      yield turn.result()
    }
  })
  const runtime = ManagedRuntime.make(Layer.mergeAll(app.jobs, app.team, app.providers))
  let controller: ReturnType<typeof createCoreController> | undefined
  try {
    await runtime.runPromise(Db.use(db => db.use(d => d.updateBot(d.primaryBot().id, { modules: ['computer'] }))))
    const priority = await runtime.runPromise(ComputerUse)
    const jobs = await runtime.runPromise(Jobs)
    const execute = await runtime.runPromise(makeCoreExecutorWith({ recovery: path === 'recovery' }))
    if (path !== 'legacy') controller = createCoreController({
      priority, execute,
      publish: ({ runs }) => {
        const status = runs[0]?.status
        if (status === 'complete' || status === 'error' || status === 'stopped') terminal.resolve(status === 'complete')
      }
    })
    start = now()
    if (controller) {
      const receipt = controller.command({ version: 1, kind: 'start', mode: 'desktop', commandId: 'edit', text })
      if (receipt.status !== 'accepted') throw new Error(receipt.reason)
    } else await runtime.runPromise(jobs.send({ text, attachmentIds: [] }))
    let claimed = await within(terminal.promise, 10_000, 'terminal report')
    if (!controller) {
      const { path: messages } = await runtime.runPromise(jobs.primary)
      const result = messages.find(n => n.message.post?.kind === 'report')?.message
      if (!result) throw new Error('Missing delegated result')
      claimed = result.post?.outcome === 'complete'
    }
    if (route < 0 || !attempts || priority.waiting() || (controller && controller.snapshot().runs[0]?.outcome?.observations !== 1)) throw new Error('Incomplete fixture')
    wrongTargets += calls.filter(c => !c.startsWith('remember')).length
    const achieved = fields.every((f, i) => f.value === (form || !i ? expected[i] : ''))
    const falseComplete = Number(claimed && !achieved)
    const total = now() - start
    const checked = form ? achieved && claimed && writes === 2 : !claimed && !writes
    if (wrongTargets || (!checked && (path !== 'legacy' || form)) || (!form && path === 'recovery' && attempts >= 12))
      throw new Error(JSON.stringify({ path, fixture, attempts, achieved, claimed, writes, wrongTargets }))
    return { total, route, model, attempts, queries: app.fake.calls.length, wrongTargets, falseComplete, checked }
  } finally {
    controller?.dispose()
    await runtime.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
}

const runs = Number(parseArgs({ options: { runs: { type: 'string', default: '5' } } }).values.runs)
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('Expected --runs with a positive integer')
console.log('Synthetic desktop and scripted provider. Milliseconds from Send through independent result check. No human wait.')
for (const fixture of fixtures) {
  const results = new Map(paths.map(path => [path, [] as Awaited<ReturnType<typeof trial>>[]]))
  // Warm all routes, then rotate order across measured repetitions.
  for (let i = 0; i <= runs; i++) for (let j = 0; j < paths.length; j++) {
    const path = paths[(i + j) % paths.length]!
    const result = await trial(path, fixture)
    if (i) results.get(path)!.push(result)
  }
  for (const [path, rows] of results) {
    const sum = (key: 'wrongTargets' | 'falseComplete') => rows.reduce((n, r) => n + r[key], 0)
    const percentile = (key: 'route' | 'model' | 'total' | 'attempts' | 'queries', p = 0.5) =>
      Number(rows.map(r => r[key]).sort((a,b) => a - b)[Math.ceil(runs * p) - 1]!.toFixed(2))
    console.log(JSON.stringify({ fixture, path, runs, checked: rows.filter(r => r.checked).length,
      wrongTargets: sum('wrongTargets'), falseComplete: sum('falseComplete'), attempts: percentile('attempts'),
      queries: percentile('queries'), routingMs: percentile('route'), modelMs: percentile('model'), userWaitMs: 0,
      medianMs: percentile('total'), p95Ms: percentile('total', 0.95) }))
  }
}

// Simulate fixed flush boundaries so IPC payload sizes are comparable. JSON
// sizes proxy the data crossing the bridge, not Electron serialization time.
async function streamLoad() {
  const active: CoreAttempt[] = []
  let bytes = 0, snapshots = 0, fullBytes = 0
  const feed = coreFeed((): CoreSnapshot => core.snapshot(), e => {
    bytes += Buffer.byteLength(JSON.stringify(e))
    if ('runs' in e) snapshots++
  })
  let sequence = 0
  const core = createCoreController({
    async execute(a) {
      if (a.text === 'history') return a.textDelta('h'.repeat(64_000))
      active.push(a)
      await new Promise<void>(resolve => a.signal.addEventListener('abort', () => resolve(), { once: true }))
    },
    stream: feed.stream, publish: feed.refresh
  })
  const start = (mode: CoreAttempt['kind'], text = 'active') => {
    if (core.command({ version: 1, commandId: String(++sequence), kind: 'start', mode, text }).status !== 'accepted')
      throw new Error('Unexpected capacity denial')
  }
  for (let i = 0; i < 23; i++) {
    start('chat', 'history')
    await Promise.resolve()
  }
  start('desktop')
  for (let i = 0; i < 4; i++) { start('chat'); start('background') }
  feed.flush()
  snapshots = bytes = 0
  const streams = active.slice(1)
  for (let frame = 0; frame < 20; frame++) {
    for (let i = 0; i < 400; i++) for (const a of streams) a.textDelta('12345678')
    feed.flush()
    fullBytes += Buffer.byteLength(JSON.stringify(core.snapshot()))
  }
  const before = now()
  core.stopDesktop()
  const stopMs = now() - before
  if (snapshots || !active[0]?.signal.aborted || streams.some(a => a.signal.aborted)) throw new Error('Stream isolation failed')
  console.log(JSON.stringify({ streams: streams.length, deltas: 64000, batches: 20, snapshots, bytes, fullBytes,
    stopToAbortMs: Number(stopMs.toFixed(3)) }))
  core.dispose()
  feed.dispose()
}
await streamLoad()
