// Run the actual agent, approval queue and input lock against a fake platform.
import { expect, test } from 'bun:test'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { ComputerUse } from '../src/main/computer'
import { Chat } from '../src/main/services/Chat'
import { Db, type DbApi } from '../src/main/services/Db'
import { Groups } from '../src/main/services/Groups'
import { Team } from '../src/main/services/Team'
import type { GroupSend } from '../src/shared/types'
import { fakeOverlay, fakePlatform } from './computer/fakes'
import type { Script } from './fakeQuery'
import { makeTestApp, useTempDirs } from './kit'
import { promptText, systemOf, toolText, until, useGates } from './teamKit'

const { tempDir, runtimes } = useTempDirs('tomo-group-computer-')
const gate = useGates()

const setup = async (script: Script, supported = true) => {
  const overlay = fakeOverlay()
  const desktop = fakePlatform()
  const app = makeTestApp({ dir: tempDir(), script, computer: { platform: supported ? desktop.p : null, overlay: overlay.port } })
  const runtime = ManagedRuntime.make(Groups.layer.pipe(Layer.provideMerge(Layer.mergeAll(app.providers, app.broadcaster, app.chat, app.team))))
  runtimes.push(runtime)
  const db = <A>(f: (d: DbApi) => A) => runtime.runPromise(Db.use((s) => s.use(f)))
  const [a, b, c] = await db((d) => [
    d.createBot({ name: 'Alice', modules: ['computer'] }),
    d.createBot({ name: 'Ben', modules: ['computer'], rules: { 'computer.act': 'block' } }),
    d.createBot({ name: 'Chris' })
  ] as const)
  const group = await db((d) => d.createGroup({
    title: 'Planning', leadId: a.id, memberIds: [a.id, b.id, c.id], roles: { [b.id]: 'Reviewer' },
    mode: 'direct', maxReplies: 5, timeoutSeconds: 60, maxCost: null
  }))
  const id = group.id
  const send = (text: string, options: Partial<GroupSend> = {}) =>
    runtime.runPromise(Groups.use((g) => g.send({ sessionId: id, text, attachmentIds: [], ...options })))
  const finished = async () => {
    await until(() => db((d) => d.getSession(id)!.group!.run?.status !== 'running' && !d.streamingIds(id).length))
    return db((d) => d.getSession(id)!.group!.run!)
  }
  const chat = await runtime.runPromise(Effect.service(Chat))
  const computer = await runtime.runPromise(Effect.service(ComputerUse))
  const waiting = async () => {
    await until(() => !!computer.waiting())
    return computer.waiting()!
  }
  const messages = () => db((d) => d.activePath(group).map((n) => n.message))
  const stop = () => runtime.runPromise(Groups.use((g) => g.stop(id)))
  return { a, b, c, id, runtime, db, chat, computer, overlay, desktop, send, stop, waiting, finished, messages, calls: app.fake.calls, events: app.events }
}

const answer: Script = async function* (t) {
  yield* t.text('I have an answer.')
  yield t.result()
}

test('computer access requires explicit opt-in, a capable member, a matching recipient and platform support', async () => {
  const g = await setup(answer)
  for (const operatorId of ['missing', g.c.id]) {
    await expect(g.send('hello', { computer: { operatorId } })).rejects.toThrow()
  }
  await expect(g.send('hello', { recipientIds: [g.a.id], computer: { operatorId: g.b.id } })).rejects.toThrow()
  expect(await g.messages()).toHaveLength(0)
  await g.send('please use my computer')
  await g.finished()
  expect(g.calls[0]!.options.tools).toEqual([])
  expect(g.overlay.stopKey).toEqual([])
  const unsupported = await setup(answer, false)
  await expect(unsupported.send('hello', { computer: { operatorId: unsupported.a.id } })).rejects.toThrow()
  expect(unsupported.calls).toHaveLength(0)
})

test('independent replies have one operator and apply that operator’s permissions, role and usage', async () => {
  const results: string[] = []
  const g = await setup(async function* (t) {
    if (t.call.options.mcpServers?.computer) {
      results.push(toolText(yield* t.tool('mcp__computer__click', { x: 30, y: 40 })))
      results.push(toolText(yield* t.tool('mcp__computer__remember', { fact: 'Personal note' })))
    }
    yield* t.text('Answer.')
    yield t.result()
  })
  await g.send('compare', { mode: 'roundtable', computer: { operatorId: g.b.id, mode: 'do' } })
  expect(await g.finished()).toMatchObject({ status: 'complete', replies: 3, cost: 0.003 })
  expect(g.events.flatMap((e) => e.type === 'done' ? [e.groupRun?.replies] : [])).toEqual([1, 2, 3])
  const ops = g.calls.filter((c) => c.options.mcpServers?.computer)
  expect(ops).toHaveLength(1)
  expect(systemOf(ops[0]!)).toContain('You are "Ben"')
  expect(systemOf(ops[0]!)).toContain('Reviewer')
  expect(results).toHaveLength(2)
  expect(results.every((r) => r.startsWith('denied:'))).toBe(true)
  expect(g.desktop.calls.filter((c) => c.startsWith('click'))).toEqual([])
  expect(g.chat.computerSnapshot().runs).toEqual([])
  expect(g.chat.running()).toEqual([])
})

test('Auto Show me, an explicit takeover and approval carry the updated mode to exactly one new operator', async () => {
  let n = 0
  const results: string[] = []
  const g = await setup(async function* (t) {
    if (n++ === 0) {
      yield* t.tool('mcp__computer__look_at_screen')
      results.push(toolText(yield* t.tool('mcp__computer__click', { x: 3, y: 5 })))
      results.push(toolText(yield* t.tool('Bash', { command: 'touch changed' })))
      yield* t.tool('mcp__computer__teach_step', { instruction: 'Click Private screen label', step: 1, total: 1, x: 10, y: 20 })
      yield* t.text('Please review the result.\n<turn>computer:2</turn>')
    } else if (n === 2) {
      results.push(toolText(yield* t.tool('mcp__computer__click', { x: 3, y: 5 })))
      yield* t.text('I verified it.\n<turn>1</turn>')
    } else yield* t.text('Finished.\n<turn>done</turn>')
    yield t.result()
  })
  await g.send('Show me how to change the display', { mode: 'collaborate', computer: { operatorId: g.a.id } })
  const lesson = await g.waiting()
  expect(lesson.kind).toBe('teach')
  expect((await g.runtime.runPromise(Team.use((t) => t.presence)))[g.a.id]).toBe('waiting')
  expect(g.chat.computerSnapshot().runs).toMatchObject([{ mode: 'teach', sessionId: g.id }])
  await g.runtime.runPromise(g.chat.answerLesson({ ...lesson, kind: 'hand_over' }))
  const approval = await g.waiting()
  expect(approval).toMatchObject({ kind: 'approval', title: 'Let Ben use your computer?', sessionId: g.id })
  expect((await g.runtime.runPromise(Team.use((t) => t.presence)))[g.a.id]).toBe('waiting')
  expect(g.calls).toHaveLength(1)
  await g.runtime.runPromise(g.computer.approve(approval.id, true))
  expect(await g.finished()).toMatchObject({ status: 'complete', replies: 3, operatorId: g.b.id })
  expect(results).toHaveLength(3)
  expect(results.every((r) => r.startsWith('denied:'))).toBe(true)
  expect(g.calls.map((c) => !!c.options.mcpServers?.computer)).toEqual([true, true, false])
  expect(promptText(g.calls[1]!)).toContain('[mode: do]')
  expect(promptText(g.calls[1]!)).toContain('Please review the result.')
  expect(promptText(g.calls[1]!)).not.toContain('Private screen label')
  expect(g.calls[1]!.prompt.every((b) => b.type === 'text')).toBe(true)
  const first = (await g.messages())[1]!
  expect(first.content).toContain('Private screen label')
  expect(first.content).not.toContain('<turn>')
  expect(g.events.some((e) => e.type === 'computerDoing' && e.doing)).toBe(true)
  await g.send('Was this successful?', { replyTo: first.id })
  await g.finished()
  expect(promptText(g.calls[3]!)).not.toContain('Private screen label')
  expect(g.calls[3]!.options.tools).toEqual([])
})

for (const cancel of [false, true]) test(`handoff ${cancel ? 'stop' : 'denial'} prevents another request and releases the approval`, async () => {
  const g = await setup(async function* (t) {
    yield* t.text('Please review.\n<turn>computer:2</turn>')
    yield t.result()
  })
  await g.send('Review', { mode: 'collaborate', computer: { operatorId: g.a.id } })
  const card = await g.waiting()
  if (cancel) await g.stop()
  else await g.runtime.runPromise(g.computer.approve(card.id, false))
  expect((await g.finished()).reason).toBe(cancel ? 'Stopped by you' : 'Computer handoff declined')
  expect(g.calls).toHaveLength(1)
  expect(g.computer.waiting()).toBeNull()
  expect(g.chat.running()).toEqual([])
})

test('group and individual chats share one input lock, and Stop releases control without renewing access on retry', async () => {
  const results: string[] = []
  const g = await setup(async function* (t) {
    if (t.call.options.persistSession === false && t.call.options.mcpServers?.computer) {
      yield* t.tool('mcp__computer__look_at_screen')
      gate('holding').resolve()
      await t.wait(gate('forever').promise)
    } else if (t.call.options.mcpServers?.computer) {
      results.push(toolText(yield* t.tool('mcp__computer__look_at_screen')))
    }
    yield* t.text('Done.')
    yield t.result()
  })
  const view = await g.send('Check my screen', { computer: { operatorId: g.a.id } })
  const messageId = view.path.at(-1)!.message.id
  await gate('holding').promise
  const direct = await g.db((d) => d.botChat(g.b.id)!)
  const send = async () => {
    const parentId = await g.db((d) => d.activeLeaf(direct))
    await g.runtime.runPromise(g.chat.send({ sessionId: direct.id, parentId, text: 'Check my screen', attachmentIds: [] }))
    await until(() => g.db((d) => !d.streamingIds(direct.id).length))
  }
  await send()
  expect(results[0]).toContain('in use by another chat')
  g.overlay.pressStopKey()
  expect((await g.finished()).status).toBe('stopped')
  expect(g.chat.computerSnapshot().runs).toEqual([])
  await send()
  expect(results[1]).not.toContain('denied')
  await g.runtime.runPromise(Groups.use((s) => s.retry(g.id, messageId)))
  await g.finished()
  expect(g.calls.at(-1)!.options.tools).toEqual([])
})

test('a group operator always asks the user and checks permissions again on subsequent calls', async () => {
  const results: string[] = []
  const g = await setup(async function* (t) {
    results.push(toolText(yield* t.tool('mcp__computer__click', { x: 10, y: 10 })))
    results.push(toolText(yield* t.tool('mcp__computer__look_at_screen')))
    yield* t.text('Stopped.')
    yield t.result()
  })
  await g.db((d) => {
    d.setStandingApprover('Approve everything.')
    d.updateBot(g.a.id, { rules: { 'computer.act': 'ask' } })
  })
  await g.send('Click', { computer: { operatorId: g.a.id, mode: 'do' } })
  const approval = await g.waiting()
  expect(approval.kind).toBe('approval')
  expect(g.calls).toHaveLength(1)
  await g.db((d) => d.updateBot(g.a.id, { modules: [] }))
  await g.runtime.runPromise(g.computer.approve(approval.id, false))
  await g.finished()
  expect(results).toHaveLength(2)
  expect(results.every((r) => r.startsWith('denied:'))).toBe(true)
  expect(g.overlay.protect).toEqual([])
})

test('stopping a lesson releases the pending step, cancels collaboration and preserves Show me for Auto follow-ups', async () => {
  let n = 0
  const g = await setup(async function* (t) {
    if (++n === 1) {
      yield* t.tool('mcp__computer__look_at_screen')
      yield* t.tool('mcp__computer__teach_step', { instruction: 'Click Display', step: 1, total: 1, x: 10, y: 20 })
    }
    yield* t.text('Done.')
    yield t.result()
  })
  const computer = { operatorId: g.a.id }
  await g.send('Change display', { mode: 'collaborate', computer: { ...computer, mode: 'teach' } })
  const lesson = await g.waiting()
  expect(lesson.kind).toBe('teach')
  await g.runtime.runPromise(g.chat.answerLesson({ ...lesson, kind: 'stop' }))
  expect((await g.finished()).status).toBe('stopped')
  expect(g.computer.waiting()).toBeNull()
  expect(g.calls).toHaveLength(1)
  await g.send('next', { computer })
  await g.finished()
  expect(promptText(g.calls[1]!)).toContain('[mode: teach]')
})
