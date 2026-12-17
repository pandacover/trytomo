import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Effect, ManagedRuntime } from 'effect'
import { Agent } from '../src/main/agent/driver'
import { ComputerUse } from '../src/main/computer'
import { pointMarks } from '../src/main/core/admission'
import type { CoreAttempt } from '../src/main/core/contracts'
import { createCoreController } from '../src/main/core/controller'
import { makeCoreExecutor } from '../src/main/core/executor'
import { Attachments } from '../src/main/services/Attachments'
import { Db, type DbApi } from '../src/main/services/Db'
import { SettingsStore } from '../src/main/services/SettingsStore'
import { fakeOverlay, fakePlatform } from './computer/fakes'
import type { Script } from './fakeQuery'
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

async function setup(script: Script, desktop = fakePlatform()) {
  const overlay = fakeOverlay()
  const app = makeTestApp({ dir: tempDir(), script, computer: { platform: desktop.p, overlay: overlay.port } })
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
    expect(call.options.hooks).toBeUndefined()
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
  await corrected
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
    await until(() => controller.snapshot().runs[0]?.status === 'complete')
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
