import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Effect, ManagedRuntime } from 'effect'
import { Agent, type AgentDeps } from '../src/main/agent/driver'
import { query } from '../src/main/agent/runtime'
import { ComputerUse } from '../src/main/computer'
import { pointMarks } from '../src/main/core/admission'
import type { CoreAttempt } from '../src/main/core/contracts'
import { createCoreController } from '../src/main/core/controller'
import { makeCoreExecutor } from '../src/main/core/executor'
import { desktopMemory } from '../src/main/core/recovery'
import { Attachments } from '../src/main/services/Attachments'
import { Db, type DbApi } from '../src/main/services/Db'
import { SettingsStore } from '../src/main/services/SettingsStore'
import { fakeOverlay, fakePlatform } from './computer/fakes'
import type { Script } from './fakeQuery'
import { call, fakeApi, text as responseText } from './fakeResponses'
import { makeTestApp, useTempDirs } from './kit'
import { promptText, systemOf, toolText, until } from './teamKit'

const { tempDir, runtimes } = useTempDirs('tomo-executor-')

function attempt(kind: CoreAttempt['kind'], text: string, over: Partial<CoreAttempt> = {}) {
  const abort = new AbortController()
  const deltas: string[] = []
  const activity: (string | null)[] = []
  const input: CoreAttempt = {
    sessionId: kind + '-session', turnId: kind + '-turn', revision: 1, kind, text,
    signal: abort.signal, corrections: [], attachmentIds: [],
    bindOwner: () => true, textDelta: delta => deltas.push(delta), activity: label => activity.push(label),
    stop: () => abort.abort(), ...over
  }
  return { input, abort, deltas, activity }
}

async function setup(script: Script, desktop = fakePlatform(), agent?: Partial<AgentDeps>) {
  const overlay = fakeOverlay()
  const app = makeTestApp({ dir: tempDir(), script, agent, computer: { platform: desktop.p, overlay: overlay.port } })
  const runtime = ManagedRuntime.make(app.providers)
  runtimes.push(runtime)
  const db = <A>(f: (d: DbApi) => A) => runtime.runPromise(Db.use(s => s.use(f)))
  const add = (name: string, value: string, mime = 'text/markdown') => runtime.runPromise(
    Attachments.use(s => s.add({ name, mime, data: new TextEncoder().encode(value).buffer }))
  )
  await db(d => d.updateBot(d.primaryBot().id, {
    modules: ['computer'], model: 'fixture-model', effort: 'high', instructions: 'Primary instructions'
  }))
  const execute = await runtime.runPromise(makeCoreExecutor)
  const computer = await runtime.runPromise(Effect.service(ComputerUse))
  return { runtime, db, add, execute, computer, overlay, desktop, calls: app.fake.calls, dir: app.dir }
}

test('concurrent model calls isolate context and streams, and a report survives desktop Stop', async () => {
  const finishReport = Promise.withResolvers<void>()
  const t = await setup(async function* (turn) {
    const prompt = promptText(turn.call)
    if (prompt === 'Write the report') {
      yield* turn.text('Draft ')
      await turn.wait(finishReport.promise)
      yield* turn.text('ready')
    } else if (prompt === 'Quick question') {
      yield* turn.text('Quick ', 'answer')
    } else {
      yield* turn.text('Editing')
      await turn.wait(finishReport.promise)
    }
    yield turn.result()
  })
  await t.runtime.runPromise(SettingsStore.use(s => s.update({ settings: { auth: 'apiKey' }, openaiKey: 'fixture-key' })))
  const report = attempt('background', 'Write the report')
  const edit = attempt('desktop', 'Fill the form')
  const chat = attempt('chat', 'Quick question')
  const background = t.execute(report.input)
  await until(() => !!report.deltas.length)
  expect(t.desktop.calls).toEqual([])
  expect(t.overlay.stopKey).toEqual([])
  const desktop = t.execute(edit.input)
  await until(() => !!edit.deltas.length)
  const beforeChat = t.desktop.calls.slice()
  await t.execute(chat.input)
  expect(t.desktop.calls).toEqual(beforeChat)
  expect(chat.deltas).toEqual(['Quick ', 'answer'])
  expect(report.deltas).toEqual(['Draft '])
  expect(edit.deltas).toEqual(['Editing'])
  expect(t.calls).toHaveLength(3)
  expect(new Set(t.calls.map(c => c.session)).size).toBe(3)
  for (const call of t.calls) {
    expect(call.options).toMatchObject({ persistSession: false, credentials: { kind: 'apiKey', key: 'fixture-key' }, model: 'fixture-model' })
    expect(call.options.resume).toBeUndefined()
    if (call === t.calls[1]) expect(call.options.hooks?.PostToolUse).toHaveLength(1)
    else expect(call.options.hooks).toBeUndefined()
    expect(systemOf(call)).toContain('Primary instructions')
  }
  for (const [index, prompt] of [[0, report.input.text], [2, chat.input.text]] as const) {
    const call = t.calls[index]!
    expect(promptText(call)).toBe(prompt)
    expect(call.options).toMatchObject({ effort: 'high', tools: [], mcpServers: {} })
    expect(systemOf(call)).not.toContain('mcp__computer__')
  }
  const direct = t.calls[1]!
  expect(direct.options.tools).toEqual(['ToolSearch'])
  expect(Object.keys(direct.options.mcpServers!)).toEqual(['computer'])
  expect(direct.options.effort).toBe('medium')
  expect(edit.activity.some(Boolean)).toBe(true)
  t.overlay.pressStopKey()
  expect(edit.input.signal.aborted).toBe(true)
  await expect(desktop).rejects.toThrow()
  expect(t.overlay.stopKey).toEqual([true, false])
  expect(report.input.signal.aborted).toBe(false)
  finishReport.resolve()
  await background
  expect(report.deltas.join('')).toBe('Draft \n\nready')
  expect(existsSync(join(t.dir, 'sessions'))).toBe(false)
})

test('a correction rereads the field, verifies the edit, and carries only selected Point context', async () => {
  let city = 'Paris'
  const reads: string[] = []
  const field = () => ({ id: 7, type: 'Edit', name: 'City', value: city, x: 10, y: 10, width: 150, height: 25 })
  const desktop = fakePlatform({
    uiTree: async () => ({ window: { title: 'Notepad', process: 'notepad' }, elements: [field()] }),
    elementState: async () => field(),
    setValue: async (_, text) => { city = text; return 'set' }
  })
  const t = await setup(async function* (turn) {
    reads.push(toolText(yield* turn.tool('mcp__computer__ui_elements')))
    reads.push(toolText(yield* turn.tool('mcp__computer__type_text', {
      element: 7, text: 'Lyon', expect: { element: 7, value: 'Lyon' }, screenshot: false
    })))
    yield* turn.text('Changed the city.')
    yield turn.result()
  }, desktop)
  const image = await t.add('point-120101.png', 'image', 'image/png')
  const point = await t.add('point-120101.md', 'Selected City field')
  await t.add('point-120102.md', 'Private other target')
  const edit = attempt('desktop', 'Enter Paris', {
    revision: 3, corrections: ['Leave notes empty', 'Use Lyon'], attachmentIds: [image.id, point.id]
  })
  await t.execute(edit.input)
  expect(reads[0]).toContain('Paris')
  expect(reads[1]).toContain('Local check: verified')
  expect(city).toBe('Lyon')
  expect(t.calls).toHaveLength(1)
  const call = t.calls[0]!
  expect(call.options.credentials?.kind).toBe('chatgpt')
  expect(call.prompt[0]?.type).toBe('image')
  expect(promptText(call)).toContain('Selected City field')
  expect(promptText(call)).not.toContain('Private other target')
  expect(call.prompt.slice(-3).map(b => b.text)).toEqual(['[mode: do] Enter Paris', 'User correction: Leave notes empty', 'User correction: Use Lyon'])
  expect(systemOf(call)).toContain('Check what has already changed')
  expect(edit.deltas).toEqual(['Changed the city.'])
})

test('a correction keeps the Point window binding when a lookalike takes focus', async () => {
  const targetWindow = { process: 'forms', title: 'City form', id: 'original' }
  const decoy = { ...targetWindow, id: 'other' }
  const desktop = fakePlatform({
    actualForeground: async () => decoy,
    foreground: async () => decoy,
    restoreFocus: async () => decoy,
    uiTree: async () => ({ window: decoy, elements: [] })
  })
  let response = ''
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    response = toolText(yield* turn.tool('mcp__computer__type_text', { text: 'Lyon' }))
    yield* turn.text('Please bring the original form forward.')
    yield turn.result()
  }, desktop)
  const mark = await t.add('point-120000.md', 'City form')
  await t.execute(attempt('desktop', 'Enter Paris', {
    attachmentIds: [mark.id], targetWindow, revision: 2, corrections: ['Use Lyon']
  }).input)
  expect(response).toStartWith('denied:')
  expect(response).toContain('Point')
  expect(desktop.calls).not.toContain('type Lyon')
})

test('a stalled model cannot hold the desktop or emit stale output after a correction', async () => {
  const release = Promise.withResolvers<void>()
  const ended = Promise.withResolvers<void>()
  const t = await setup(async function* (turn) {
    if (!promptText(turn.call).includes('Lyon')) {
      yield* turn.tool('mcp__computer__ui_elements')
      yield* turn.text('Old plan')
      try {
        await release.promise // Deliberately ignore the provider signal.
        yield* turn.text('Stale')
      } finally { ended.resolve() }
    } else {
      yield* turn.tool('mcp__computer__ui_elements')
      yield* turn.text('New plan')
    }
    yield turn.result()
  })
  const owners = new Set<string>()
  const off = t.computer.onDoing(event => {
    if (event.sessionId === 'desktop-session') owners.add(event.messageId)
  })
  const old = attempt('desktop', 'Enter Paris')
  const corrected = attempt('desktop', old.input.text, { revision: 2, corrections: ['Use Lyon'] })
  const first = t.execute(old.input)
  await until(() => !!old.deltas.length)
  old.abort.abort()
  try {
    await expect(first).rejects.toThrow()
    expect(t.overlay.stopKey).toEqual([true, false])
    await t.execute(corrected.input)
    expect(owners.size).toBe(2)
    expect(t.calls[0]!.session).not.toBe(t.calls[1]!.session)
    expect(corrected.deltas).toEqual(['New plan'])
  } finally {
    off()
    release.resolve()
    await ended.promise
  }
  expect(old.deltas).toEqual(['Old plan'])
})

test('permission revocation while planning takes effect before dispatch', async () => {
  const ready = Promise.withResolvers<void>()
  const go = Promise.withResolvers<void>()
  let result = ''
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    ready.resolve()
    await turn.wait(go.promise)
    result = toolText(yield* turn.tool('mcp__computer__type_text', { text: 'Paris' }))
    yield* turn.text('Blocked.')
    yield turn.result()
  })
  const run = t.execute(attempt('desktop', 'Enter Paris').input)
  await ready.promise
  await t.db(d => d.updateBot(d.primaryBot().id, { rules: { 'computer.act': 'block' } }))
  go.resolve()
  await run
  expect(result).toStartWith('denied:')
  expect(t.desktop.calls.some(c => c.startsWith('type '))).toBe(false)
})

test('ending a revision releases its approval and a late response cannot authorize the next edit', async () => {
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    yield* turn.tool('mcp__computer__type_text', { text: 'Paris' })
    yield* turn.text('Finished')
    yield turn.result()
  })
  await t.db(d => d.updateBot(d.primaryBot().id, { rules: { 'computer.act': 'ask' } }))
  const first = attempt('desktop', 'Edit')
  const running = t.execute(first.input)
  await until(() => !!t.computer.waiting())
  const old = t.computer.waiting()!
  expect(old).toMatchObject({ kind: 'approval', sessionId: first.input.sessionId })
  first.abort.abort()
  await expect(running).rejects.toThrow()
  expect(t.computer.waiting()).toBeNull()

  const next = attempt('desktop', 'Edit', { revision: 2, corrections: ['Use Lyon'] })
  const corrected = t.execute(next.input)
  await until(() => !!t.computer.waiting())
  const current = t.computer.waiting()!
  expect(current.messageId).not.toBe(old.messageId)
  expect(current.sessionId).toBe(old.sessionId)
  await t.runtime.runPromise(t.computer.approve(old.id, true))
  expect(t.computer.waiting()).toEqual(current)
  await t.runtime.runPromise(t.computer.approve(current.id, false))
  await expect(corrected).rejects.toThrow('denied')
  expect(t.desktop.calls.some(c => c.startsWith('type '))).toBe(false)
})

test('cancellation fences further input but joins a native operation already in flight', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const sent: string[] = []
  const desktop = fakePlatform({
    type: async text => {
      sent.push(text)
      entered.resolve()
      await release.promise
    }
  })
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    yield* turn.tool('mcp__computer__type_text', { text: 'x'.repeat(100), submit: true })
    yield turn.result()
  }, desktop)
  const edit = attempt('desktop', 'Edit')
  let finished = false
  const running = t.execute(edit.input).finally(() => { finished = true })
  await entered.promise
  edit.abort.abort()
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(finished).toBe(false)
  release.resolve()
  await expect(running).rejects.toThrow()
  expect(sent).toHaveLength(1)
  expect(sent[0]!.length).toBeLessThan(100)
  expect(desktop.calls).not.toContain('keys enter')
})

test('invalid Point selections, pre-cancellation and disabled Computer fail before model or desktop access', async () => {
  const t = await setup(async function* (turn) { yield turn.result() })
  const mark = await t.add('point-123456.md', 'Point')
  const unrelated = await t.add('history.md', 'Unrelated')
  await t.db(d => d.bindAttachments([unrelated.id], d.primarySession().rootId))
  for (const kind of ['chat', 'background'] as const)
    await expect(t.execute(attempt(kind, 'Question', { attachmentIds: [mark.id] }).input)).rejects.toThrow('Point')
  for (const id of ['missing', unrelated.id])
    await expect(t.execute(attempt('desktop', 'Edit', { attachmentIds: [mark.id, id] }).input)).rejects.toThrow('Point')
  await expect(t.execute(attempt('desktop', 'Edit', { signal: AbortSignal.abort() }).input)).rejects.toThrow()
  await t.db(d => d.updateBot(d.primaryBot().id, { modules: [] }))
  await expect(t.execute(attempt('desktop', 'Edit').input)).rejects.toThrow('Computer')
  expect(t.calls).toEqual([])
  expect(t.desktop.calls).toEqual([])
})

test('admission rejects a lookalike upload before the executor can send it to the model', async () => {
  const t = await setup(async function* (turn) {
    yield* turn.text('Read the selected mark.')
    yield turn.result()
  })
  const point = await t.add('point-120000.md', 'Actual target')
  const upload = await t.add(point.name, 'Unrelated file')
  const marks = pointMarks()
  marks.remember([point.id])
  const controller = createCoreController({ execute: t.execute, canStart: marks.claim, publish: () => {} })
  const start = (id: string) => controller.command({
    version: 1, commandId: id, kind: 'start', mode: 'desktop', text: 'Edit this', attachmentIds: [id]
  })
  try {
    expect(start(upload.id).status).toBe('denied')
    expect(t.calls).toEqual([])
    expect(start(point.id).status).toBe('accepted')
    await until(() => controller.snapshot().runs[0]?.status === 'error')
    expect(controller.snapshot().runs[0]?.outcome?.state).toBe('unverified')
    expect(t.calls).toHaveLength(1)
    expect(promptText(t.calls[0]!)).toContain('Actual target')
    expect(promptText(t.calls[0]!)).not.toContain('Unrelated file')
  } finally { controller.dispose() }
})

test('agent failures and pauses reject instead of marking work complete', async () => {
  const t = await setup(async function* (turn) { yield* turn.apiError('authentication_failed', 'sign in again') })
  await expect(t.execute(attempt('chat', 'Question').input)).rejects.toThrow(/sign-in/)
  const agent = await t.runtime.runPromise(Effect.service(Agent))
  const paused = await t.runtime.runPromise(makeCoreExecutor.pipe(Effect.provideService(Agent, {
    ...agent, reply: async () => ({ sessionCost: null, usage: null, paused: { signal: 'no_progress', reason: 'No progress', step: 1 } })
  })))
  await expect(paused(attempt('background', 'Report').input)).rejects.toThrow('No progress')
})

test('screen permission is checked before reading Point, after approval, and before sending the prompt', async () => {
  const t = await setup(async function* (turn) { yield turn.result() })
  const mark = await t.add('point-123456.md', 'Private screen data')
  const point = () => attempt('desktop', 'Edit', { attachmentIds: [mark.id] })
  const access = (value: 'ask' | 'allow' | 'block') =>
    t.db(d => d.updateBot(d.primaryBot().id, { rules: { 'computer.look': value } }))
  const attachments = await t.runtime.runPromise(Effect.service(Attachments))
  let reads = 0
  const execute = await t.runtime.runPromise(makeCoreExecutor.pipe(Effect.provideService(Attachments, {
    ...attachments,
    toBlocks: files => Effect.gen(function* () {
      reads++
      const result = yield* attachments.toBlocks(files)
      yield* Effect.promise(() => access('block'))
      return result
    })
  })))
  await access('block')
  await expect(execute(point().input)).rejects.toThrow('Screen access')
  await access('ask')
  const cancelled = point()
  const pending = execute(cancelled.input)
  await until(() => !!t.computer.waiting())
  cancelled.abort.abort()
  await expect(pending).rejects.toThrow()
  expect(t.computer.waiting()).toBeNull()
  const denied = execute(point().input)
  await until(() => !!t.computer.waiting())
  const card = t.computer.waiting()!
  expect(card).toMatchObject({ sessionId: 'desktop-session', title: 'Share this Point mark?' })
  await t.runtime.runPromise(t.computer.approve(card.id, false))
  await expect(denied).rejects.toThrow('denied')
  const revoked = execute(point().input)
  await until(() => !!t.computer.waiting())
  await access('block')
  await t.runtime.runPromise(t.computer.approve(t.computer.waiting()!.id, true))
  await expect(revoked).rejects.toThrow('Screen access')
  expect(reads).toBe(0)
  await access('allow')
  await expect(execute(point().input)).rejects.toThrow('Screen access')
  expect(reads).toBe(1)
  expect(t.calls).toEqual([])
  expect(t.desktop.calls).toEqual([])
})

test('a correction cannot switch to a newly selected primary with different permissions', async () => {
  const t = await setup(async function* (turn) {
    yield* turn.text('Reading the form')
    await turn.wait(new Promise(() => {}))
  })
  const controller = createCoreController({ execute: t.execute, publish: () => {} })
  try {
    const start = controller.command({ kind: 'start', mode: 'desktop', version: 1, commandId: 'start', text: 'Edit the city' })
    await until(() => !!controller.snapshot().runs[0]?.answer)
    await t.db(d => d.setPrimary(d.createBot({ modules: ['computer'] }).id))
    controller.command({
      version: 1, commandId: 'correct', kind: 'correct', expectedRevision: 1, sessionId: start.sessionId!, text: 'Use Lyon'
    })
    await until(() => controller.snapshot().runs[0]?.status === 'error')
    expect(controller.snapshot().runs[0]?.error).toContain('primary bot changed')
    expect(t.calls).toHaveLength(1)
  } finally { controller.dispose() }
})

async function desktopRun(t: Awaited<ReturnType<typeof setup>>, text: string) {
  const controller = createCoreController({ execute: t.execute, priority: t.computer, publish: () => {} })
  try {
    const started = controller.command({ commandId: 'edit', version: 1, kind: 'start', mode: 'desktop', text })
    expect(started.status).toBe('accepted')
    await until(() => controller.snapshot().runs[0]?.status !== 'running')
    return controller.snapshot().runs[0]!
  } finally {
    controller.dispose()
  }
}

function form() {
  const fields = ['City', 'Country'].map((name, index) => ({
    id: index + 1, type: 'Edit', name, value: '', x: 10, y: 10 + index * 50, width: 150, height: 25
  }))
  const desktop = fakePlatform({
    uiTree: async () => ({ window: { title: 'Notepad', process: 'notepad' }, elements: structuredClone(fields) }),
    elementState: async id => fields.find(f => f.id === id) ?? null,
    setValue: async (id, text) => { fields[id - 1]!.value = text; return 'set' }
  })
  return { fields, desktop }
}

const checkedWrite = (element: number, text: string) => ({ text, element, expect: { element, value: text }, screenshot: false })

test('the production query loop carries verified evidence from streamed tool calls to the controller', async () => {
  const { fields, desktop } = form()
  const api = fakeApi(
    call('mcp__computer__ui_elements', {}),
    call('ToolSearch', { query: 'select:mcp__computer__type_text' }),
    call('mcp__computer__type_text', checkedWrite(1, 'Lyon')),
    responseText('Done.')
  )
  const t = await setup(async function* () { throw new Error('Expected the real query loop') }, desktop, {
    query, fetch: api.fetch, baseURL: 'http://fake.test/v1'
  })
  await t.runtime.runPromise(SettingsStore.use(s => s.update({ settings: { auth: 'apiKey' }, openaiKey: 'fixture-key' })))
  expect(await desktopRun(t, 'Fill City with Lyon.')).toMatchObject({
    status: 'complete', outcome: { state: 'verified', observations: 1, verified: 1 }
  })
  expect(api.requests).toHaveLength(4)
  expect(fields.map(field => field.value)).toEqual(['Lyon', ''])
})

test('a fast policy rejection in the production query loop counts once and stops the third repeat', async () => {
  const { fields, desktop } = form()
  const api = fakeApi(
    call('mcp__computer__ui_elements', {}),
    call('ToolSearch', { query: 'select:mcp__computer__type_text' }),
    ...Array.from({ length: 4 }, () => call('mcp__computer__type_text', checkedWrite(999, 'Lyon'))),
    responseText('Done.')
  )
  const t = await setup(async function* () { throw new Error('Expected the real query loop') }, desktop, {
    query, fetch: api.fetch, baseURL: 'http://fake.test/v1'
  })
  await t.runtime.runPromise(SettingsStore.use(s => s.update({ settings: { auth: 'apiKey' }, openaiKey: 'fixture-key' })))
  expect(await desktopRun(t, 'Fill City with Lyon.')).toMatchObject({
    status: 'error', answer: '', outcome: { state: 'blocked', blocked: 3, failed: 0, verified: 0 }
  })
  expect(api.requests).toHaveLength(5)
  expect(fields.map(field => field.value)).toEqual(['', ''])
})

test('a model claim with no desktop evidence, or only a read, cannot complete an edit', async () => {
  const t = await setup(async function* (turn) {
    if (promptText(turn.call).includes('City')) yield* turn.tool('mcp__computer__ui_elements')
    yield* turn.text('I edited it.')
    yield turn.result()
  })
  for (const [text, observations] of [['Type Lyon', 0], ['Type Lyon into City', 1]] as const) {
    const run = await desktopRun(t, text)
    expect(run).toMatchObject({ status: 'error', answer: '', outcome: { state: 'unverified', observations, verified: 0 } })
    expect(run.error).toContain('verify')
  }
  expect(t.desktop.calls.some(c => c.startsWith('type '))).toBe(false)
})

test('a read-only desktop question can finish after an observation without a mutation', async () => {
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    yield* turn.text('Notepad.')
    yield turn.result()
  })
  expect(await desktopRun(t, 'What window is open?')).toMatchObject({
    status: 'complete', answer: 'Notepad.', outcome: { state: 'read', observations: 1, verified: 0 }
  })
  expect(t.calls).toHaveLength(1)
})

test('verified field checks must match the requested values, fields and full set of edits', async () => {
  for (const [instructions, writes, state] of [
    ['Fill City with Lyon.', [[1, 'Paris']], 'unverified'],
    ['Fill City with Lyon.', [[2, 'Lyon']], 'unverified'],
    ['Fill City with Lyon.', [[2, 'Paris'], [1, 'Lyon']], 'partial'],
    ['Fill City with Lyon and Country with France.', [[1, 'Lyon']], 'partial'],
    ['Fill City with Lyon and Country with France.', [[1, 'Lyon'], [2, 'France']], 'verified']
  ] as const) {
    const { desktop, fields } = form()
    const checks: string[] = []
    const t = await setup(async function* (turn) {
      yield* turn.tool('mcp__computer__ui_elements')
      for (const [element, text] of writes)
        checks.push(toolText(yield* turn.tool('mcp__computer__type_text', checkedWrite(element, text))))
      yield* turn.text('All done.')
      yield turn.result()
    }, desktop)
    const run = await desktopRun(t, instructions)
    for (const [element, value] of writes) expect(fields[element - 1]!.value).toBe(value)
    for (const check of checks) expect(check).toContain('Local check: verified')
    expect(run.outcome?.state).toBe(state)
    expect(run.status).toBe(state === 'verified' ? 'complete' : 'error')
    if (state === 'partial') expect(run.answer).toContain('1 field edit verified')
    if (state !== 'verified') expect(run.answer).not.toContain('All done.')
  }
})

test('repeated stale-ID policy rejections stop early and never reach later input or a false success', async () => {
  const { desktop, fields } = form()
  let loops = 0
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    for (let i = 0; i < 12; i++) {
      loops++
      yield* turn.tool('mcp__computer__type_text', { text: 'Paris', element: 999, screenshot: i % 2 === 0 })
    }
    yield* turn.tool('mcp__computer__type_text', checkedWrite(1, 'Paris'))
    yield* turn.text('Done')
    yield turn.result()
  }, desktop)
  const run = await desktopRun(t, 'Edit City')
  expect(loops).toBe(3)
  expect(run).toMatchObject({ status: 'error', answer: '', outcome: { state: 'blocked', blocked: 3, verified: 0 } })
  expect(run.error).toContain('repeated')
  expect(fields.map(f => f.value)).toEqual(['', ''])
  expect(t.calls).toHaveLength(1)
})

test('a changed strategy can recover from a rejected call and complete without another model invocation', async () => {
  const { desktop, fields } = form()
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    yield* turn.tool('mcp__computer__type_text', checkedWrite(999, 'Lyon'))
    yield* turn.tool('mcp__computer__ui_elements')
    yield* turn.tool('mcp__computer__type_text', checkedWrite(1, 'Lyon'))
    yield* turn.text('City updated.')
    yield turn.result()
  }, desktop)
  const run = await desktopRun(t, 'Type Lyon into City')
  expect(run).toMatchObject({ status: 'complete', outcome: { state: 'verified', blocked: 1, verified: 1 } })
  expect(fields[0]!.value).toBe('Lyon')
  expect(t.calls).toHaveLength(1)
})

test('corrections carry only redacted failed strategies and require new evidence or a changed action', async () => {
  const { desktop, fields } = form()
  const rejections: string[] = []
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    rejections.push(toolText(yield* turn.tool('mcp__computer__type_text', checkedWrite(999, 'Private test value'))))
    if (promptText(turn.call).includes('Use Lyon')) {
      yield* turn.tool('mcp__computer__type_text', checkedWrite(1, 'Lyon'))
      yield* turn.text('Changed.')
      yield turn.result()
    } else {
      yield* turn.text('Checking')
      await turn.wait(new Promise(() => {}))
    }
  }, desktop)
  const controller = createCoreController({ execute: t.execute, priority: t.computer, publish: () => {} })
  try {
    const start = controller.command({ commandId: 'one', version: 1, kind: 'start', mode: 'desktop', text: 'Fill City with Paris.' })
    await until(() => !!controller.snapshot().runs[0]?.answer)
    controller.command({ commandId: 'two', version: 1, kind: 'correct', sessionId: start.sessionId!, expectedRevision: 1, text: 'Use Lyon instead.' })
    await until(() => controller.snapshot().runs[0]?.answer === 'Changed.' || controller.snapshot().runs[0]?.status === 'error')
    await until(() => controller.snapshot().runs[0]?.status !== 'running')
    const run = controller.snapshot().runs[0]!
    expect(run).toMatchObject({ status: 'complete', revision: 2, outcome: { state: 'verified', blocked: 1 } })
    expect(rejections[1]).toContain('different approach')
    expect(fields[0]!.value).toBe('Lyon')
    expect(promptText(t.calls[1]!)).toContain('unsuccessful')
    expect(promptText(t.calls[1]!)).not.toContain('Private test value')
    expect(JSON.stringify(run)).not.toContain('Private test value')
  } finally { controller.dispose() }
})

test('denying the explicit approval is terminal even if the model scripted a later edit', async () => {
  const { desktop, fields } = form()
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    yield* turn.tool('mcp__computer__ask_approval', { action: 'Change City?', detail: 'Change the City field to Lyon.' })
    yield* turn.tool('mcp__computer__type_text', checkedWrite(1, 'Lyon'))
    yield* turn.text('Done.')
    yield turn.result()
  }, desktop)
  const pending = desktopRun(t, 'Fill City with Lyon')
  await until(() => !!t.computer.waiting())
  await t.runtime.runPromise(t.computer.approve(t.computer.waiting()!.id, false))
  expect(await pending).toMatchObject({ status: 'error', outcome: { state: 'denied', verified: 0 } })
  expect(fields[0]!.value).toBe('')
})

test('a failed native cancellation halts pending corrections and remains visible after Stop', async () => {
  for (const command of ['correct', 'stop'] as const) {
    let failing = true
    const desktop = fakePlatform({ cancel: async () => { if (failing) throw new Error('cancel failed') } })
    const t = await setup(async function* (turn) {
      yield* turn.tool('mcp__computer__ui_elements')
      yield* turn.text('Planning')
      await turn.wait(new Promise(() => {}))
    }, desktop)
    const controller = createCoreController({ execute: t.execute, priority: t.computer, publish: () => {} })
    const start = { commandId: 'one', version: 1, kind: 'start', mode: 'desktop', text: 'Fill City with Paris.' } as const
    try {
      const sessionId = controller.command(start).sessionId!
      await until(() => !!controller.snapshot().runs[0]?.answer)
      controller.command({ commandId: 'two', version: 1, sessionId, kind: command, expectedRevision: 1, text: 'Use Lyon' })
      await until(() => controller.snapshot().runs[0]?.status === 'error' || t.calls.length > 1)
      expect(controller.snapshot().runs[0]).toMatchObject({ status: 'error', outcome: { state: 'uncertain' } })
      expect(controller.snapshot().runs[0]?.error).toContain('retry release')
      expect(t.calls).toHaveLength(1)
      expect(controller.command({ ...start, commandId: 'three' })).toMatchObject({ status: 'denied', releaseUncertain: true })
      failing = false
      expect(await t.computer.retryRelease()).toBe(true)
      expect(t.calls).toHaveLength(1)
    } finally { controller.dispose() }
  }
})

test('skipped calls are unresolved and consume the bounded recovery budget', async () => {
  let requested = 0
  const t = await setup(async function* (turn) {
    for (let i = 0; i < 12; i++) {
      requested++
      const base = { session_id: turn.call.session, parent_tool_use_id: null, uuid: 'step-' + i }
      const id = 'tool-' + i
      yield { ...base, type: 'assistant', message: { id, role: 'assistant', content: [
        { type: 'tool_use', name: 'mcp__computer__type_text', input: { element: 1 }, id }
      ] } }
      yield { ...base, uuid: 'skip-' + i, type: 'user', message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: id, skipped: true, is_error: true, content: 'Skipped without running.' }
      ] } }
    }
    yield* turn.text('Done.')
    yield turn.result()
  })
  const run = await desktopRun(t, 'Fill City with Lyon.')
  expect(requested).toBeLessThan(12)
  expect(run).toMatchObject({ status: 'error', answer: '', outcome: { skipped: 3, verified: 0 } })
  expect(t.desktop.calls).toEqual([])
})

test('a deadline interrupts a stalled provider and does not restart the request', async () => {
  const t = await setup(async function* (turn) {
    yield* turn.text('Thinking')
    await turn.wait(new Promise(() => {}))
  })
  const memory = desktopMemory()
  memory.deadline = Date.now() + 150
  const input = attempt('desktop', 'Fill City with Lyon', { memory }).input
  await expect(t.execute(input)).rejects.toThrow('time limit')
  expect(t.calls).toHaveLength(1)
  expect(t.overlay.stopKey).toEqual([true, false])
  await expect(t.execute({ ...input, revision: 2 })).rejects.toThrow('time limit')
  expect(t.calls).toHaveLength(1)
})

test('an unrelated successful local check cannot prove a field edit, even after another read', async () => {
  const { desktop, fields } = form()
  let check = ''
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    check = toolText(yield* turn.tool('mcp__computer__type_text', {
      element: 1, text: 'Paris', expect: { window: 'Notepad' }, screenshot: false
    }))
    yield* turn.tool('mcp__computer__ui_elements')
    yield* turn.text('Done.')
    yield turn.result()
  }, desktop)
  const run = await desktopRun(t, 'Type Lyon into City.')
  expect(check).toContain('Local check: verified')
  expect(fields[0]!.value).toBe('Paris')
  expect(run).toMatchObject({ status: 'error', answer: '', outcome: { state: 'unverified', unverified: 1, observations: 2 } })
})

test('changing stale IDs cannot evade the session-wide budget or affect a second session', async () => {
  const { desktop, fields } = form()
  let requested = 0
  const t = await setup(async function* (turn) {
    yield* turn.tool('mcp__computer__ui_elements')
    if (promptText(turn.call).includes('Paris')) {
      for (let i = 0; i < 12; i++) {
        requested++
        yield* turn.tool('mcp__computer__type_text', checkedWrite(500 + i, 'Paris'))
      }
    } else yield* turn.tool('mcp__computer__type_text', checkedWrite(1, 'Lyon'))
    yield* turn.text('Done.')
    yield turn.result()
  }, desktop)
  expect(await desktopRun(t, 'Set City to Paris.')).toMatchObject({ status: 'error', outcome: { blocked: 6 } })
  expect(requested).toBe(6)
  expect(await desktopRun(t, 'Set City to Lyon.')).toMatchObject({ status: 'complete', outcome: { blocked: 0 } })
  expect(fields[0]!.value).toBe('Lyon')
  expect(promptText(t.calls[1]!)).not.toContain('unsuccessful')
})

test('a correction can verify a replacement using a count-only checkpoint from the previous edit', async () => {
  const { desktop, fields } = form()
  const t = await setup(async function* (turn) {
    const corrected = promptText(turn.call).includes('Use Lyon')
    yield* turn.tool('mcp__computer__ui_elements')
    yield* turn.tool('mcp__computer__type_text', checkedWrite(1, corrected ? 'Lyon' : 'Paris'))
    yield* turn.text(corrected ? 'Changed.' : 'First edit verified.')
    if (!corrected) await turn.wait(new Promise(() => {}))
    yield turn.result()
  }, desktop)
  const controller = createCoreController({ execute: t.execute, publish: () => {}, priority: t.computer })
  try {
    const start = controller.command({ commandId: 'one', version: 1, kind: 'start', mode: 'desktop', text: 'Fill City with Paris.' })
    await until(() => !!controller.snapshot().runs[0]?.answer)
    expect(fields[0]!.value).toBe('Paris')
    controller.command({ commandId: 'two', version: 1, kind: 'correct', sessionId: start.sessionId!, expectedRevision: 1, text: 'Use Lyon' })
    await until(() => ['error', 'complete'].includes(controller.snapshot().runs[0]!.status))
    expect(controller.snapshot().runs[0]).toMatchObject({ status: 'complete', outcome: { state: 'verified', verified: 1 } })
    expect(fields[0]!.value).toBe('Lyon')
    expect(promptText(t.calls[1]!)).toContain('Revision 1 verified 1 field')
    expect(promptText(t.calls[1]!)).not.toContain('First edit verified.')
  } finally { controller.dispose() }
})

test('a named correction blocks the old field before dispatch and verifies only the corrected target', async () => {
  for (const [correction, target, value] of [
    ['Change Country to France', 2, 'France'],
    ['Change Paris to Lyon', 1, 'Lyon']
  ] as const) {
    const { desktop, fields } = form()
    const t = await setup(async function* (turn) {
      const corrected = promptText(turn.call).includes(correction)
      yield* turn.tool('mcp__computer__ui_elements')
      if (corrected) {
        yield* turn.tool('mcp__computer__type_text', checkedWrite(3 - target, value))
        yield* turn.tool('mcp__computer__type_text', checkedWrite(target, value))
      } else {
        yield* turn.tool('mcp__computer__type_text', checkedWrite(1, 'Paris'))
        yield* turn.text('First edit verified.')
        await turn.wait(new Promise(() => {}))
      }
      yield* turn.text('Changed.')
      yield turn.result()
    }, desktop)
    const controller = createCoreController({ execute: t.execute, publish: () => {}, priority: t.computer })
    try {
      const start = controller.command({ commandId: 'one', version: 1, kind: 'start', mode: 'desktop', text: 'Fill City with Paris.' })
      await until(() => !!controller.snapshot().runs[0]?.answer)
      controller.command({ commandId: 'two', version: 1, kind: 'correct', sessionId: start.sessionId!, expectedRevision: 1, text: correction })
      await until(() => ['error', 'complete'].includes(controller.snapshot().runs[0]!.status))
      expect(fields.map(f => f.value)).toEqual(target === 2 ? ['Paris', 'France'] : ['Lyon', ''])
      expect(controller.snapshot().runs[0]).toMatchObject({ status: 'complete', outcome: { state: 'verified', blocked: 1, verified: 1 } })
    } finally { controller.dispose() }
  }
})
