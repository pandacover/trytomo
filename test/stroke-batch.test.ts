import { expect, test } from 'bun:test'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask, runComputer } from '../src/main/computer/run'
import { unknownVerification, type Desktop, type Verification } from '../src/main/computer/desktop'
import { call, fakeApi, text, type Responder } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-stroke-batch-')
const plan = 'mcp__plan__update_plan'
const computer = 'mcp__computer__computer'
const steps = [{ id: 'bars', goal: 'Draw parallel bars', status: 'pending' }]
const revision = { version: 0, steps }
const final = { version: 1, steps: [{ ...steps[0], status: 'done' }], reply: 'premature' }
const bar = (y: number) => ({ kind: 'pointer_path', mode: 'drag', paths: [{ points: [[10, y], [30, y]] }] })
const same = { mode: 'same', focused: true }
const checked = { ...bar(5), expect: same }
const batch = (...actions: object[]) => ({ independent_strokes: true, actions })
const two = batch(checked, bar(10))
const confirmed: Verification = { outcome: 'confirmed', reason: 'matched', verified: true,
  sameWindow: true, password: false, hasKeyboardFocus: true, enabled: true }

function fixture(...responses: Responder[]) {
  const api = fakeApi(...responses, text('Inspecting'))
  const events: string[] = []
  const task = createComputerTask('Draw bars', { planning: true, strokeBatch: true, planAction: true, planReply: true })
  const permissions = { input: true, screenshots: true }
  const desktop: Desktop = {
    platform: 'windows',
    async preflightStrokes(strokes) { events.push('preflight ' + strokes.length) },
    async perform(action, _signal, _baseline, position) {
      events.push(position ?? action.kind)
      if (action.kind === 'look_at_screen')
        return { width: 300, height: 200, data: Buffer.from(events.join(',')).toString('base64'), mimeType: 'image/png' }
    },
    async verify() { events.push('verify'); return confirmed },
    async close() {}
  }
  async function run() {
    const diagnostics = await createDiagnostics('windows', tempDir())
    const snapshot = await task.start({
      auth: { kind: 'apiKey', key: 'fake' }, sessionsDir: tempDir(), diagnostics, fetch: api.fetch,
      permissions, signal: new AbortController().signal, open: async () => desktop, checkTarget: () => true
    })
    const path = diagnostics.directory + '/events.jsonl'
    const log = await Bun.file(path).text()
    const rows = log.trim().split('\n').map(line => JSON.parse(line))
    const history = JSON.stringify(api.requests.map(r => r.body.input))
    expect(log + history).not.toContain('private-value')
    return { snapshot, rows, history, requests: api.requests }
  }
  return { run, events, desktop, permissions, task }
}

test('batching defaults off, an explicit override wins, and unplanned CLI grouping stays available', async () => {
  const previous = process.env.TOMO_STROKE_BATCH
  try {
    for (const override of [false, true]) {
      if (override) process.env.TOMO_STROKE_BATCH = '1'
      else delete process.env.TOMO_STROKE_BATCH
      const api = fakeApi(call(plan, { ...revision, computer: two }), call(computer, two), text('Inspecting'))
      const f = fixture()
      const request = {
        auth: { kind: 'apiKey' as const, key: 'fake' }, sessionsDir: tempDir(), fetch: api.fetch,
        signal: new AbortController().signal, open: async () => f.desktop, permissions: f.permissions, checkTarget: () => true
      }
      const task = createComputerTask('Draw bars', { planning: true, planAction: true, ...(override && { strokeBatch: false }) })
      await task.start(request)
      expect(f.events).toEqual(['look_at_screen'])
      expect(JSON.stringify(api.requests[0]!.body.tools)).not.toContain('independent_strokes')
      if (override) {
        const grouped = { ...bar(5), paths: [...bar(5).paths, ...bar(10).paths] }
        const cli = fakeApi(call('mcp__computer__look_at_screen', {}), call(computer, { actions: [grouped] }), text('Inspecting'))
        await runComputer({ ...request, fetch: cli.fetch, instruction: 'Draw bars' })
        expect(f.events.slice(1)).toEqual(['look_at_screen', 'pointer_path', 'look_at_screen'])
        expect(JSON.stringify(cli.requests[0]!.body.tools)).not.toContain('independent_strokes')
      }
    }
  } finally {
    if (previous === undefined) delete process.env.TOMO_STROKE_BATCH
    else process.env.TOMO_STROKE_BATCH = previous
  }
})

test('the batch example executes as printed with a current plan and a separate release boundary per drag', async () => {
  const f = fixture(call(plan, revision), ({ body }) => call(computer, JSON.parse(
    body.instructions.match(/^\{"independent_strokes":true,.*\}$/m)?.[0] ?? '{}')))
  const { snapshot } = await f.run()
  expect(f.events).toEqual(['look_at_screen', 'preflight 2', 'first', 'verify', 'last', 'look_at_screen'])
  expect(snapshot.progress.map(e => e.outcome)).toEqual(['confirmed', 'sent'])
})

test('invalid later strokes, dependencies on observation, mixed actions and grouped drags reject the whole proposal', async () => {
  const invalid = [
    batch(checked), batch(checked, checked, checked, checked, bar(10)),
    batch(checked, bar(200)), batch(checked, checked, { ...bar(15), paths: [{ points: [[9, 9], [9, 9]] }] }),
    batch(checked, { ...bar(10), paths: [...bar(10).paths, ...bar(15).paths] }),
    batch(checked, { ...bar(10), mode: 'move' }), batch(checked, { kind: 'click', x: 1, y: 2 }),
    batch(checked, { kind: 'type_text', text: 'private-value' }),
    batch(checked, bar(10), bar(15)),
    ...[{ mode: 'transition', application: 'private-value' }, { mode: 'observe' },
      { window: 'private-value' }, { focused: true }, { mode: 'same' }, { mode: 'same', focused: false }]
      .map(expect => batch(checked, { ...bar(10), expect }, bar(15))),
    { ...two, independent_strokes: 'private-value' }, { actions: two.actions }
  ]
  const f = fixture(call(plan, { ...revision, computer: invalid[0] }), ...invalid.slice(1).map(args => call(computer, args)))
  const { rows, snapshot } = await f.run()
  expect(rows.filter(r => r.event === 'computer.validation' && r.status === 'rejected')).toHaveLength(invalid.length)
  expect(rows.some(r => r.event === 'computer.strokes' && r.status === 'accepted')).toBeFalse()
  expect(snapshot.plan?.version).toBe(1)
  expect(snapshot.progress).toEqual([])
  expect(f.events).toEqual(['look_at_screen'])
})

test('a missing or stale plan and a completed step cannot send a stroke', async () => {
  const f = fixture(call(computer, two), call(plan, revision), call(plan, { ...revision, computer: two }),
    call(plan, { version: 1, steps: final.steps, computer: two }))
  const { snapshot } = await f.run()
  expect(snapshot.plan?.version).toBe(2)
  expect(snapshot.progress).toEqual([])
  expect(f.events).toEqual(['look_at_screen'])
})

test('no dispatch when verification or native preflight is unavailable, changes scope or loses the original frame', async () => {
  for (const fault of ['unsupported', 'unverifiable', 'revoked', 'changed', 'revised']) {
    const f = fixture(call(plan, { ...revision, computer: two }), ...(fault === 'changed' ? [call(computer, two)] : []))
    if (fault === 'unsupported') delete f.desktop.preflightStrokes
    else if (fault === 'unverifiable') delete f.desktop.verify
    else f.desktop.preflightStrokes = async () => {
      f.events.push('checking')
      if (fault === 'revoked') f.permissions.input = false
      if (fault === 'changed') throw new Error('private-value')
      if (fault === 'revised') f.task.enqueue('Change direction')
    }
    const { snapshot, rows } = await f.run()
    expect(snapshot.progress).toEqual([])
    expect(rows.some(r => r.event === 'computer.strokes' && r.status === 'accepted')).toBeFalse()
    expect(f.events).toEqual(fault === 'unsupported' || fault === 'unverifiable' ? ['look_at_screen'] :
      fault === 'revised' ? ['look_at_screen', 'checking', 'look_at_screen'] : ['look_at_screen', 'checking'])
  }
})

test('unknown, inconsistent or contradictory proof stops before the next drag and blocks a combined reply', async () => {
  for (const proof of [unknownVerification(), { ...confirmed, sameWindow: undefined }, { ...confirmed, sameWindow: false },
    { ...confirmed, password: true }, { verified: false, outcome: 'contradicted', reason: 'window_changed' } as const]) {
    const f = fixture(call(plan, { ...revision, computer: two }), call(plan, final))
    f.desktop.verify = async () => proof
    const { rows, snapshot, history } = await f.run()
    expect(f.events).toEqual(['look_at_screen', 'preflight 2', 'first', 'look_at_screen'])
    expect(history).toContain('Skipped 1 input')
    expect(history).toContain(Buffer.from(f.events.join(',')).toString('base64'))
    expect(snapshot.progress.map(e => e.outcome)).toEqual([proof.outcome === 'contradicted' ? 'contradicted' : 'unknown'])
    expect(rows.filter(r => r.event === 'plan.reply')).toMatchObject([{ status: 'rejected' }])
  }
})

test('a failed second dispatch leaves uncertain evidence, skips the tail and never retries automatically', async () => {
  const f = fixture(call(plan, { ...revision, computer: batch(checked, { ...bar(10), expect: same }, bar(15)) }), call(plan, final))
  const perform = f.desktop.perform
  f.desktop.perform = async (...args) => {
    const frame = await perform(...args)
    if (args[3] === 'next') throw new Error('private-value')
    return frame
  }
  const { snapshot, rows, history } = await f.run()
  expect(f.events).toEqual(['look_at_screen', 'preflight 3', 'first', 'verify', 'next', 'look_at_screen'])
  expect(snapshot.progress.map(e => e.outcome)).toEqual(['confirmed', 'dispatched'])
  expect(history).toContain('partial stroke')
  expect(history).toContain('Skipped 1 input')
  expect(rows.filter(r => r.event === 'plan.reply')).toMatchObject([{ status: 'rejected' }])
})

test('the next decision sees the completed pixels of both strokes and no obsolete input', async () => {
  const f = fixture(
    () => {
      f.task.enqueue('Draw two bars at rows 5 and 10 instead.')
      return call(plan, { ...revision, computer: { actions: [bar(15)] } })
    },
    call(plan, { ...revision, computer: two }), call(plan, { ...final, reply: 'I see two bars.' })
  )
  const pixels = Buffer.alloc(40 * 20)
  f.desktop.perform = async action => {
    if (action.kind === 'look_at_screen')
      return { width: 40, height: 20, mimeType: 'image/png', data: pixels.toString('base64') }
    if (action.kind !== 'pointer_path' || action.mode !== 'drag') throw new Error('Expected a drag.')
    for (const path of action.paths) {
      const start = path.points[0]!
      const end = path.points.at(-1)!
      pixels.fill(1, start.y * 40 + start.x, end.y * 40 + end.x + 1)
    }
  }
  const { rows, requests, snapshot } = await f.run()
  const expected = Buffer.alloc(40 * 20)
  for (const y of [5, 10]) expected.fill(1, y * 40 + 10, y * 40 + 31)
  expect(pixels).toEqual(expected)
  expect(JSON.stringify(requests.at(-1)!.body.input)).toContain(expected.toString('base64'))
  expect(snapshot.progress.map(p => p.outcome)).toEqual(['confirmed', 'sent'])
  expect(rows.filter(r => r.event === 'model.discard')).toHaveLength(1)
  expect(rows.filter(r => r.event === 'plan.reply')).toMatchObject([{ status: 'accepted' }])
})
