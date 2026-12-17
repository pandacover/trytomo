import { expect, test } from 'bun:test'
import { ManagedRuntime } from 'effect'
import { ComputerUse } from '../src/main/computer'
import { coreCommand, pointMarks } from '../src/main/core/admission'
import { createCoreController } from '../src/main/core/controller'
import { makeCoreExecutor } from '../src/main/core/executor'
import { refusal } from '../src/main/remoteChannels'
import { Attachments } from '../src/main/services/Attachments'
import { Db } from '../src/main/services/Db'
import type { CoreKind } from '../src/shared/core'
import { fakeOverlay, fakePlatform } from './computer/fakes'
import { makeTestApp, useTempDirs } from './kit'
import { promptText, toolText, until } from './teamKit'

const { tempDir, runtimes } = useTempDirs('tomo-phase1-')
const window = { process: 'notepad', title: 'Notepad' }

test('Core IPC rejects malformed or remote commands and keeps Point captures intact and single-use', () => {
  for (const channel of ['core:command', 'core:snapshot', 'core:open', 'core:retry-release', 'core:remove-point', 'core:rearm']) expect(refusal(channel)).toBeString()
  const start = { version: 1, commandId: '1', kind: 'start', mode: 'desktop', text: 'Fill City' } as const
  for (const invalid of [
    { version: 2 }, { commandId: '' }, { mode: 'computer' }, { text: ' ' }, { text: 'x'.repeat(64_001) },
    { kind: 'correct', sessionId: 'id' }, { attachmentIds: Array(9).fill('id') }, { approved: true }
  ]) expect(coreCommand.safeParse({ ...start, ...invalid }).success).toBe(false)

  let now = 0
  const marks = pointMarks(() => now)
  const attachmentIds = ['image', 'note']
  marks.remember(attachmentIds, window)
  for (const ids of [['note'], ['image'], ['image', 'other'], ['image', 'note', 'other']])
    expect(marks.claim({ ...start, attachmentIds: ids })).toBeString()
  expect(marks.claim({ ...start, mode: 'background', attachmentIds })).toBeString()
  expect(marks.claim({ ...start, attachmentIds })).toBeNull()
  expect(marks.claim({ ...start, attachmentIds })).toBeString()
  expect(marks.target('image')).toEqual(window)
  marks.release('image')
  expect(marks.target('image')).toBeUndefined()
  marks.remember(attachmentIds, window)
  now += 300_000
  expect(marks.claim({ ...start, attachmentIds })).toBeString()
})

test('report, pointed form, unrelated question, correction and scoped Stop share a runtime', async () => {
  const fields = ['City', 'Notes', 'Country'].map((name, i) => ({
    id: i + 1, name, type: 'Edit', value: '', x: 40, y: i * 50, width: 200, height: 35
  }))
  const inputs: string[] = []
  const focus: string[] = []
  const { p, calls } = fakePlatform({
    restoreFocus: async () => { focus.push('restore'); return window },
    focusWindow: async () => { focus.push('switch'); return window },
    uiTree: async () => ({ window, elements: structuredClone(fields) }),
    elementState: async id => ({ ...fields[id - 1]! }),
    setValue: async (id, value) => {
      const field = fields[id - 1]!
      inputs.push(field.name + '=' + value)
      field.value = value
      return 'set'
    }
  })
  const paris = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const observations: string[] = []
  const checks: string[] = []
  let reports = 0
  const app = makeTestApp({
    dir: tempDir(), computer: { platform: p, overlay: fakeOverlay().port },
    script: async function* (turn) {
      const prompt = promptText(turn.call)
      if (prompt === 'Report on 3 + 4') {
        yield* turn.text('Reading')
        await turn.wait(paris.promise)
        yield* turn.text('Calculating')
        await turn.wait(finish.promise)
        reports++
        yield* turn.text('Total 7')
      } else if (prompt === 'Capital of Portugal?') {
        yield* turn.text('Lisbon')
      } else {
        const city = prompt.includes('Lyon') ? 'Lyon' : 'Paris'
        observations.push(toolText(yield* turn.tool('mcp__computer__ui_elements')))
        checks.push(toolText(yield* turn.tool('mcp__computer__type_text', {
          element: 1, text: city, expect: { element: 1, value: city }, screenshot: false
        })))
        yield* turn.text(city)
        if (city === 'Paris') paris.resolve()
        // No clock assumptions. Neither revision may reach this write after cancellation.
        await turn.wait(finish.promise)
        yield* turn.tool('mcp__computer__type_text', { element: 2, text: 'late' })
      }
      yield turn.result()
    }
  })
  const rt = ManagedRuntime.make(app.providers)
  runtimes.push(rt)
  await rt.runPromise(Db.use(db => db.use(d => d.updateBot(d.primaryBot().id, { modules: ['computer'] }))))
  const point = await rt.runPromise(Attachments.use(a => a.add({
    name: 'point-121314.md', mime: 'text/markdown', data: new TextEncoder().encode('Selected City in Notepad').buffer
  })))
  const marks = pointMarks()
  marks.remember([point.id], window)
  const execute = await rt.runPromise(makeCoreExecutor)
  const controller = createCoreController({
    priority: await rt.runPromise(ComputerUse),
    execute: attempt => execute({ ...attempt, targetWindow: marks.target(attempt.attachmentIds[0]!) }),
    canStart: marks.claim, publish: () => {}
  })
  const command = (input: unknown) => controller.command(coreCommand.parse(input))
  const start = (mode: CoreKind, text: string, attachmentIds?: string[]) =>
    command({ version: 1, commandId: mode, kind: 'start', mode, text, attachmentIds })
  const run = (kind: CoreKind) => controller.snapshot().runs.find(r => r.kind === kind)!
  try {
    const report = start('background', 'Report on 3 + 4')
    expect(report.status).toBe('accepted')
    await until(() => run('background').answer === 'Reading')
    expect(calls).toEqual([])
    expect(focus).toEqual([])
    const desktop = start('desktop', 'Fill City with Paris, then Notes', [point.id])
    expect(desktop.status).toBe('accepted')
    await until(() => run('background').answer.includes('Calculating'), 'concurrent progress')
    expect(inputs).toEqual(['City=Paris'])
    const focusBeforeChat = [...focus]
    start('chat', 'Capital of Portugal?')
    await until(() => run('chat').status === 'complete')
    expect(run('chat').answer).toBe('Lisbon')
    expect(focus).toEqual(focusBeforeChat)
    expect(run('desktop').status).toBe('running')
    expect(run('background').status).toBe('running')
    const sessionId = desktop.sessionId
    const correction = command({
      version: 1, commandId: 'correct', kind: 'correct', sessionId,
      expectedRevision: desktop.revision, text: 'Change Paris to Lyon'
    })
    expect(correction).toMatchObject({ status: 'accepted', sessionId, revision: 2 })
    await until(() => run('desktop').answer === 'Lyon', 'verified replacement')
    expect(observations).toHaveLength(2)
    expect(observations[1]).toContain('Paris')
    expect(checks).toHaveLength(2)
    for (const check of checks) expect(check).toContain('Local check: verified')
    expect(fields[0]!.value).toBe('Lyon')
    expect(command({ version: 1, commandId: 'stop', kind: 'stop', sessionId }).status).toBe('accepted')
    await until(() => run('desktop').status === 'stopped')
    expect(run('background').status).toBe('running')
    expect(start('background', 'Report on 3 + 4')).toMatchObject({ status: 'duplicate', sessionId: report.sessionId })
    const before = [...calls]
    const focusBeforeReport = [...focus]
    finish.resolve()
    await until(() => run('background').status === 'complete')
    expect(run('background').answer.replace(/\s+/g, ' ')).toBe('Reading Calculating Total 7')
    expect(calls).toEqual(before)
    expect(focus).toEqual(focusBeforeReport)
    expect(focus).not.toContain('switch')
    expect(reports).toBe(1)
    expect(inputs).toEqual(['City=Paris', 'City=Lyon'])
    expect(fields.map(f => f.value)).toEqual(['Lyon', '', ''])
    expect(controller.snapshot().runs).toHaveLength(3)
    expect(app.fake.calls).toHaveLength(4)
    for (const call of app.fake.calls) {
      if (promptText(call).includes('Selected City')) expect(Object.keys(call.options.mcpServers!)).toEqual(['computer'])
      else expect(call.options).toMatchObject({ tools: [], mcpServers: {} })
    }
  } finally {
    controller.dispose()
    finish.resolve()
    paris.resolve()
  }
})

test('Point cleanup is scoped to unclaimed marks on removal, eviction, invalidation and expiry', async () => {
  const removed: string[] = []
  const expired: string[] = []
  const marks = pointMarks(Date.now, id => removed.push(id), id => expired.push(id))
  const attachmentIds = ['active', 'active-note']
  marks.remember(attachmentIds, window)
  expect(marks.claim({ version: 1, commandId: 'start', kind: 'start', mode: 'desktop', text: 'Edit', attachmentIds })).toBeNull()
  marks.remove('active')
  marks.remove('non-point-attachment')
  marks.remember(['image', 'note'], window)
  marks.remove('note')
  expect(removed).toEqual([])
  marks.remove('image')
  marks.remove('image')
  expect(removed).toEqual(['image', 'note'])
  for (let i = 0; i < 33; i++) marks.remember(['mark-' + i, 'note-' + i], window)
  expect(removed.slice(2)).toEqual(['mark-0', 'note-0'])
  expect(expired).toEqual(['mark-0'])
  marks.clear()
  expect(marks.target('active')).toEqual(window)
  expect(new Set(removed).size).toBe(68)
  expect(removed).not.toContain('active')
  expect(removed).not.toContain('active-note')
  expect(expired).toHaveLength(33)
  const short = pointMarks(Date.now, id => removed.push(id), id => expired.push(id), 5)
  short.remember(['unused', 'unused-note'], window)
  await until(() => expired.includes('unused'), 'timer deletes an unsubmitted Point without further user actions')
  expect(removed.slice(-2)).toEqual(['unused', 'unused-note'])
})
