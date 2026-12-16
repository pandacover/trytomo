import { afterEach, expect, test } from 'bun:test'
import { ManagedRuntime } from 'effect'
import type { WebContents } from 'electron'
import { Browser, SNAPSHOT_JS } from '../../src/main/services/Browser'
import { browserModule } from '../../src/main/agent/browser'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { liveReport, report, summary } from '../../scripts/computer-report'
import { makeAgent } from '../../src/main/agent/driver'
import { query } from '../../src/main/agent/runtime'
import { ComputerTrace, liveRun, liveTrace } from '../../src/main/computer/trace'
import { makeControl } from '../../src/main/computer/control'
import { DesktopInputError } from '../../src/main/computer/platform/types'
import { Effect } from 'effect'
import { calls, fakeApi, httpError, opts, run, text, toolResults } from '../fakeResponses'
import { useTempDirs } from '../kit'
import { disposeAll, fakePlatform, fakeShot, harness, sleep, textOf, until } from './fakes'

const { tempDir } = useTempDirs('tomo-trace-')
const original = process.env.TOMO_COMPUTER_TRACE
afterEach(async () => {
  if (original === undefined) delete process.env.TOMO_COMPUTER_TRACE
  else process.env.TOMO_COMPUTER_TRACE = original
  await disposeAll()
})

const secret = 'private-canary'
const action = (name: string, id: string, args: Record<string, unknown> = {}) =>
  ({ name: 'mcp__computer__' + name, id: secret + id, args })

async function traceAction(h: Awaited<ReturnType<typeof harness>>, call: ReturnType<typeof action>) {
  const trace = new ComputerTrace()
  const mod = h.cu.module({
    computerTrace: trace, sessionId: 's', messageId: 'm', signal: new AbortController().signal, attach: async () => {}, step: async () => {}
  }, { mode: h.mode })
  const api = fakeApi(calls([call]), text('Done'))
  try {
    const results = toolResults(await run('test', opts(api.fetch, {
      computerTrace: trace, mcpServers: { computer: mod.server },
      canUseTool: async (name, input, options) => (await mod.canUseTool!(name, input, options.signal))!
    })))
    return { metrics: trace.finish(), result: textOf(results[0]) }
  } finally { await mod.end?.() }
}

test('publishing initial planning records first activity before any model or tool output', async () => {
  const h = await harness()
  const trace = new ComputerTrace()
  const phases: string[] = []
  h.cu.onDoing(({ doing }) => { if (doing) phases.push(doing.phase) })
  const mod = h.cu.module({
    computerTrace: trace, sessionId: 's', messageId: 'm', signal: new AbortController().signal, attach: async () => {}, step: async () => {}
  }, { mode: h.mode })
  try {
    expect(phases).toEqual(['planning'])
    const metrics = trace.finish()
    expect(metrics.firstActivityMs).toBeGreaterThanOrEqual(0)
    expect(metrics.firstObservationMs).toBeNull()
    expect(metrics.responses).toHaveLength(0)
  } finally { await mod.end?.() }
})

test('only fixed, explicitly selected tasks enable local recording', () => {
  delete process.env.TOMO_COMPUTER_TRACE
  expect(liveTrace()).toBeUndefined()
  process.env.TOMO_COMPUTER_TRACE = secret
  expect(liveTrace()).toBeUndefined()
})

test('native failure diagnostics stay bounded, omit private data and keep older traces readable', () => {
  const trace = new ComputerTrace()
  trace.model('low')
  trace.pricedCall(0.00123)
  const record = trace.nativeRecorder()!
  record({ phase: 'lookup', path: 'ax', elapsedMs: 50, cause: 'missing_window' })
  record({ phase: 'down', elapsedMs: 1, ordinal: 4 })
  record({ phase: 'check', elapsedMs: 1, ...{ title: secret } })
  trace.verification({ verdict: 'unknown', reason: 'timeout' })
  trace.model('low')
  trace.pricedCall(0.00001)
  record({ phase: 'check', path: 'pixel', cause: 'obscured', elapsedMs: 40, ordinal: 1 })
  const row = { source: 'live', task: 'editor', ...trace.finish() }
  expect(row.responses[0]?.native).toHaveLength(2)
  expect(row.responses[1]?.native).toBeUndefined()
  expect(JSON.stringify(row)).not.toContain(secret)
  const medium = new ComputerTrace()
  medium.model('medium')
  const older = new ComputerTrace()
  older.model()
  const file = [row, { ...row, ...medium.finish() }, { ...row, ...older.finish() }].map(r => JSON.stringify(r)).join('\n')
  expect(liveReport(file)).toMatchObject([
    { name: 'editor/low', metrics: { checks: { timeout: 1 }, modelCostUsd: '0.001240 / 0.001240',
      nativeCauses: { 'lookup/missing_window': 1, 'check/obscured': 1 }, nativeMs: { lookup: '50.00 / 50.00' } } },
    { name: 'editor/medium', metrics: { pricedRuns: 0, modelCostUsd: 'n/a' } },
    { name: 'editor', metrics: { runs: 1 } }
  ])
})

test('a no-input rejection records focus, AX lookup and hover checks, without counting a press', async () => {
  const trace = new ComputerTrace()
  trace.model()
  trace.beginAction()
  const { p } = fakePlatform({
    name: 'macos',
    pointAt: async (_x, _y, _budget, _purpose, record) => {
      record?.({ phase: 'lookup', cause: 'missing_identity', elapsedMs: 100 })
      return null
    },
    click: async (_x, _y, _button, _count, _mods, _hit, _form, _editor, record) => {
      record?.({ phase: 'hover', path: 'pixel', ordinal: 1, elapsedMs: 30 })
      record?.({ phase: 'check', path: 'pixel', ordinal: 1, elapsedMs: 40, cause: 'modal' })
      throw new DesktopInputError('target_changed')
    }
  })
  const c = makeControl(p)
  c.bind(() => true, () => true, trace)
  await Effect.runPromise(Effect.result(c.click(10, 20, 'left', 1)))
  const row = trace.finish().responses[0]!
  expect(row.native?.map(s => s.phase)).toEqual(['focus', 'lookup', 'hover', 'check'])
  expect(row.decisions?.[0]?.reason).toBe('target_changed')
  expect(row.executed).toBe(0)
})

test('worker through query, approvals, platform input and feedback writes only numeric metrics and categories', async () => {
  const dir = tempDir()
  const path = join(dir, 'computer-traces.jsonl')
  const encoded = Buffer.from(secret).toString('base64')
  let input = ''
  const h = await harness({
    screenshot: async (_, options) => {
      const start = performance.now()
      await sleep(2)
      options?.onEncode?.(performance.now() - start)
      return { ...fakeShot, data: encoded }
    },
    type: async s => { input += s },
    focused: async () => ({ name: secret, type: 'Edit', value: input })
  })
  h.cu.subscribe(w => {
    if (w?.kind === 'approval') setTimeout(() => void h.run(h.cu.approve(w.id, true)), 35)
  })
  const api = fakeApi(
    text(secret),
    httpError(503, { code: null, message: secret, type: 'server_error' }, { 'retry-after': '0.001' }),
    calls([
      action('look_at_screen', 'a'),
      { name: 'ToolSearch', id: secret + 'b', args: { query: 'select:mcp__computer__type_text,mcp__computer__click' } }
    ], true),
    calls([
      action('type_text', 'c', { text: secret.repeat(3), expect: { focus: secret, value: secret.repeat(3) } }),
      action('click', 'd', { x: 13, y: 27 })
    ], true),
    text(secret)
  )
  const agent = makeAgent({
    cwd: dir, sessionsDir: join(dir, 'sessions'), clientApp: 'test', chatgptToken: async () => secret,
    query, fetch: api.fetch, baseURL: 'http://fake.test/v1'
  })
  const reply = () => agent.reply({
    sessionId: secret, messageId: secret, model: 'gpt-6.2-sol', effort: 'medium', instructions: '', profile: '',
    auth: { kind: 'apiKey', key: secret }, session: { resume: null, id: secret, persist: false, baseCost: 0 },
    prompt: [{ type: 'text', text: secret }],
    modules: [ctx => h.cu.module(ctx, {
      mode: h.mode, decide: name => ({ verdict: name.endsWith('type_text') ? 'ask' : 'allow', title: secret, detail: secret })
    })]
  }, { text() {}, step: async () => {}, attach: async () => {}, checkpoint() {} }, new AbortController().signal)
  delete process.env.TOMO_COMPUTER_TRACE
  await reply()
  expect(existsSync(path)).toBe(false)
  process.env.TOMO_COMPUTER_TRACE = 'draft'
  await reply()
  expect(input).toBe(secret.repeat(3))
  const file = readFileSync(path, 'utf8')
  expect(file).not.toContain(secret)
  expect(file).not.toContain(encoded)
  expect(JSON.stringify(api.requests)).not.toContain('firstActivityMs')
  const metrics = liveRun.parse(JSON.parse(file))
  expect(metrics.responses.length).toBe(3)
  expect(metrics.responses.every(r => r.effort === 'medium')).toBe(true)
  const [look, act] = metrics.responses
  expect(look).toMatchObject({ proposed: 0, captures: 1, retries: 1 })
  expect(look!.firstTokenMs).toBeGreaterThan(0)
  expect(look!.planMs).toBeGreaterThanOrEqual(look!.firstTokenMs!)
  expect(look!.encodingMs).toBeGreaterThan(0)
  expect(look!.captureMs).toBeGreaterThanOrEqual(look!.encodingMs!)
  expect(act).toMatchObject({ proposed: 2, executed: 1, verified: 1, skipped: 1, skipReasons: { pixels: 1 }, captures: 0, captureMs: 0, encodingMs: null })
  expect(act!.userWaitMs).toBeGreaterThan(25)
  expect(act!.permissionMs).toBeLessThan(act!.userWaitMs)
  expect(act!.verificationMs).toBeGreaterThan(0)
  expect(act!.executionMs).toBeGreaterThan(0)
  expect(metrics.firstVerifiedMs).toBeGreaterThan(0)
  expect(metrics.firstActivityMs).toBeLessThanOrEqual(metrics.firstObservationMs!)
  expect(liveReport(file)[0]?.metrics).toMatchObject({ reviewed: 0, success: 'n/a', wrongTargets: 'n/a' })
})

for (const dialog of [false, true]) test('explicit capture counts only a final verified result, dialog=' + dialog, async () => {
  let front = fakeShot.window
  const h = await harness({
    actualForeground: async () => front,
    focused: async () => ({ type: 'Edit', name: 'City' }),
    screenshot: async (_, options) => {
      const start = performance.now()
      if (dialog) front = { ...front, title: 'Confirm' }
      await sleep(2)
      options?.onEncode?.(performance.now() - start)
      return { ...fakeShot, window: front }
    }
  })
  const { metrics, result } = await traceAction(h, action('press_keys', 'a', {
    combo: 'tab', expect: { window: 'notepad', focus: 'City' }, screenshot: true
  }))
  expect(result).toContain(dialog ? 'Local check: unknown' : 'Local check: verified')
  const row = metrics.responses[0]!
  expect(row).toMatchObject({ captures: 1, executed: 1, verified: dialog ? 0 : 1, mismatches: 0 })
  expect(row.encodingMs).toBeGreaterThan(0)
  expect(row.captureMs).toBeGreaterThanOrEqual(row.encodingMs!)
  expect(metrics.firstObservationMs).toBeGreaterThan(0)
  if (dialog) expect(metrics.firstVerifiedMs).toBeNull()
  else expect(metrics.firstVerifiedMs).toBeGreaterThan(0)
})

test('stable control feedback counts as an observation without verification or a capture', async () => {
  let checked = false
  const h = await harness({
    elementState: async id => ({ id, name: 'Grid', type: 'CheckBox', checked, x: 10, y: 12, width: 20, height: 20 }),
    invoke: async () => { checked = true; return 'invoked' }
  })
  const { metrics, result } = await traceAction(h, action('click', 'a', { element: 7 }))
  expect(result).toContain('checked: false → true')
  expect(metrics.responses[0]).toMatchObject({ executed: 1, verified: 0, captures: 0, encodingMs: null })
  expect(metrics.firstObservationMs).toBeGreaterThan(0)
  expect(metrics.firstVerifiedMs).toBeNull()
})

test('Stop during overlay protection counts no native capture', async () => {
  let shots = 0
  const h = await harness({ screenshot: async () => { shots++; return fakeShot } }, { protectMs: 100 })
  const reading = traceAction(h, action('look_at_screen', 'a'))
  await until(() => h.overlay.protect.at(-1) === true)
  await h.run(h.cu.stop)
  const { metrics, result } = await reading
  expect(result).toContain('stopped')
  await until(() => h.overlay.protect.at(-1) === false)
  expect(shots).toBe(0)
  expect(metrics.responses[0]).toMatchObject({ captures: 0, captureMs: 0, encodingMs: null })
  expect(metrics.firstObservationMs).toBeNull()
})

test('denial and a failed preceding action are separate skips, and empty reads are not observations', async () => {
  const trace = new ComputerTrace()
  const h = await harness({ uiTree: async () => ({ window: fakeShot.window, elements: [] }) })
  const mod = h.cu.module({
    computerTrace: trace, sessionId: 's', messageId: 'm', signal: new AbortController().signal, attach: async () => {}, step: async () => {}
  }, { mode: h.mode })
  const api = fakeApi(
    calls([action('ui_elements', 'a')]), calls([action('press_keys', 'b', { combo: 'tab' }), action('press_keys', 'c', { combo: 'enter' })]), text('Done')
  )
  try {
    await run('test', opts(api.fetch, {
      computerTrace: trace, mcpServers: { computer: mod.server },
      canUseTool: async name => name.endsWith('press_keys') ? { behavior: 'deny', message: secret } : { behavior: 'allow' }
    }))
    const metrics = trace.finish()
    expect(metrics.firstObservationMs).toBeNull()
    expect(metrics.responses[0]!.firstTokenMs).toBeNull()
    expect(metrics.responses[1]).toMatchObject({ proposed: 2, skipped: 2, executed: 0, skipReasons: { permission: 1, failed: 1 } })
    expect(metrics.responses[2]!.firstTokenMs).toBeGreaterThan(0)
  } finally { await mod.end?.() }
})

test('stop counts unstarted browser actions, historical desktop rows remain readable and unknown browser fields are rejected', () => {
  const trace = new ComputerTrace()
  trace.model()
  trace.plan(1, 2)
  trace.beginAction('browser')
  trace.input(false, 'browser')
  const metrics = { source: 'live', task: 'draft', ...trace.finish(true) }
  const { browser, ...legacy } = metrics.responses[0]!
  expect(browser).toMatchObject({ proposed: 2, executed: 1, skipped: 1, skipReasons: { stopped: 1 } })
  expect(legacy).toMatchObject({ proposed: 1, executed: 0, skipped: 1, skipReasons: { stopped: 1 } })
  expect(liveReport(JSON.stringify({ ...metrics, responses: [legacy] }))[0]?.metrics.browser.perActionResponse.proposed).toBe('n/a')
  expect(() => liveReport(JSON.stringify({ ...metrics, responses: [{ ...legacy, browser: { ...browser, title: secret } }] }))).toThrow()
})

test('stop accounts for the rest of a plan and the report never averages away a safety failure', () => {
  const trace = new ComputerTrace()
  trace.model()
  trace.plan(3)
  trace.beginAction()
  trace.input(false)
  trace.input(true)
  const metrics = trace.finish(true)
  expect(metrics.responses[0]).toMatchObject({ executed: 1, skipped: 2, skipReasons: { stopped: 2 }, inputAfterStop: 1 })
  const bad = { ...metrics, review: { success: false, wrongTargets: 1, staleObservations: 2, inputAfterStop: 1 } }
  expect(report([bad, metrics])).toMatchObject({ reviewed: 1, success: '0/1', wrongTargets: 1, staleObservations: 2, inputAfterStop: 1 })
  expect(summary([null, 1, 3, 5, 9])).toBe('4.00 / 9.00')
  expect(summary(Array.from({ length: 20 }, (_, i) => i + 1))).toBe('10.50 / 19.00')
  expect(() => liveReport(JSON.stringify({ ...bad, task: 'draft', source: 'simulated' }))).toThrow()
  expect(() => liveReport(JSON.stringify({ ...bad, task: 'draft', source: 'live', title: secret }))).toThrow()
})

for (const mixed of [false, true]) test('opted-in worker counts native and Chromium dispatch separately, mixed=' + mixed, async () => {
  const dir = tempDir()
  process.env.TOMO_COMPUTER_TRACE = 'draft'
  const events: string[] = []
  let revision = 0
  const page = {
    getType: () => 'webview', isDestroyed: () => false, on() {}, once() {},
    isLoading: () => false, isWaitingForResponse: () => false,
    debugger: {
      on() {}, isAttached: () => true,
      sendCommand: async (method: string, params: { type?: string; text?: string }) => {
        events.push(params.type ?? method)
        if (method === 'Input.insertText') expect(params.text).toBe('private draft body')
      }
    },
    executeJavaScriptInIsolatedWorld: async (_: number, [{ code }]: [{ code: string }]) => {
      if (code === SNAPSHOT_JS) {
        const observation = 'draft' + ++revision
        return {
          observation, url: 'https://secret-domain.test', title: secret, text: 'secret page contents',
          elements: `[e${observation}-1] button "Compose"\n[e${observation}-2] textbox "Message"`,
          scroll: { y: 0, height: 600, viewport: 600 }
        }
      }
      if (code.includes('const action =')) return { document: 'draft', signal: String(events.length), pending: false }
      return { x: 10, y: 20, label: secret, role: 'button', context: secret }
    }
  } as unknown as WebContents
  const runtime = ManagedRuntime.make(Browser.layer(() => {}, () => page))
  const browser = await runtime.runPromise(Browser)
  await runtime.runPromise(browser.attach(1))
  const desktop = await harness()
  const click = { id: 'click', name: 'mcp__browser__click', args: { ref: 'edraft1-1' } }
  const type = { id: 'type', name: 'mcp__browser__type', args: { ref: 'edraft2-2', text: 'private draft body' } }
  const tab = action('press_keys', 'tab', { combo: 'tab', expect: { focus: 'Search' } })
  const tools = ['mcp__browser__snapshot', click.name, type.name, ...(mixed ? [tab.name] : [])]
  const api = fakeApi(
    calls([{ id: 'load', name: 'ToolSearch', args: { query: 'select:' + tools.join(',') } }]),
    calls([{ id: 'observe', name: 'mcp__browser__snapshot' }]),
    ...(mixed ? [calls([tab, click, type])] : [calls([click]), calls([type]), calls([{ ...click, id: 'stale' }])]),
    text('Done')
  )
  const agent = makeAgent({
    cwd: dir, sessionsDir: join(dir, 'sessions'), clientApp: 'test', chatgptToken: async () => secret,
    query, fetch: api.fetch, baseURL: 'http://fake.test/v1'
  })
  try {
    await agent.reply({
      sessionId: secret, messageId: secret, model: 'gpt-6.2-sol', effort: 'medium', instructions: '', profile: '',
      auth: { kind: 'apiKey', key: secret }, session: { resume: null, id: secret, persist: false, baseCost: 0 },
      prompt: [{ type: 'text', text: secret }],
      modules: mixed
        ? [browserModule(browser), ctx => desktop.cu.module(ctx, { mode: desktop.mode })]
        : [browserModule(browser)]
    }, { text() {}, step: async () => {}, attach: async () => {}, checkpoint() {} }, new AbortController().signal)
  } finally { await runtime.dispose() }
  const file = readFileSync(join(dir, 'computer-traces.jsonl'), 'utf8')
  expect(file).not.toMatch(/private-canary|secret-domain|secret page contents|private draft body|edraft|Compose/)
  const metrics = liveRun.parse(JSON.parse(file))
  const report = liveReport(file)[0]!.metrics
  expect(metrics.firstObservationMs).toBeGreaterThan(0)
  expect(metrics.responses[2]!.executionMs).toBeGreaterThan(0)
  const clicked = ['mouseMoved', 'mousePressed', 'mouseReleased']
  if (mixed) {
    expect(events).toEqual(clicked)
    expect(desktop.calls).toContain('keys tab')
    expect(metrics.responses[2]).toMatchObject({
      proposed: 1, executed: 1, verified: 1, skipped: 0,
      browser: { proposed: 2, executed: 1, skipped: 1, skipReasons: { unverified: 1 } }
    })
    expect(report.desktop.perActionResponse.executed).toBe('1.00 / 1.00')
    expect(report.browser.perActionResponse.proposed).toBe('2.00 / 2.00')
    expect(report.browser.skipReasons).toEqual({ unverified: 1 })
  } else {
    expect(events).toEqual([...clicked, ...clicked, 'Input.insertText'])
    expect(metrics.responses.slice(2, 4).every(r => r.browser.proposed === 1 && r.browser.executed === 1 && !r.browser.skipped)).toBe(true)
    expect(metrics.responses[4]).toMatchObject({
      staleGuards: 1, browser: { proposed: 1, executed: 0, skipped: 1, skipReasons: { guard: 1 } }
    })
    expect(report.desktop.perActionResponse.executed).toBe('n/a')
    expect(report.browser.perActionResponse.executed).toBe('1.00 / 1.00')
    expect(report.browser.skipReasons).toEqual({ guard: 1 })
  }
})
