// Run group discussions through the production database, service and agent with a scripted model.
import { describe, expect, test } from 'bun:test'
import { Layer, ManagedRuntime } from 'effect'
import { TestClock } from 'effect/testing'
import { join } from 'node:path'
import { Attachments } from '../src/main/services/Attachments'
import { Chat } from '../src/main/services/Chat'
import { Db, makeDb, type DbApi } from '../src/main/services/Db'
import { Groups } from '../src/main/services/Groups'
import { Usage } from '../src/main/usage/Usage'
import { mentionOffsets, mentionPattern, mentions } from '../src/renderer/src/lib/mentions'
import type { GroupSend, GroupSettings } from '../src/shared/types'
import type { Script } from './fakeQuery'
import { makeTestApp, useTempDirs } from './kit'
import { promptText, systemOf, until, useGates } from './teamKit'

const { tempDir, runtimes } = useTempDirs('tomo-groups-')
const gate = useGates()
const settings = (memberIds: string[], changes: Partial<GroupSettings> = {}): GroupSettings => ({
  title: 'Design review',
  memberIds,
  leadId: memberIds[0]!,
  mode: 'direct',
  maxReplies: 6,
  timeoutSeconds: 60,
  maxCost: null,
  ...changes
})

const normal: Script = async function* (t) {
  yield* t.text('A draft.\n', 'Please review, @Copy Desk.')
  yield t.result()
}

const setup = async (script: Script = normal, changes: Partial<GroupSettings> = {}, count = 2) => {
  const app = makeTestApp({ dir: tempDir(), script })
  const usage = Usage.layer(() => {}).pipe(Layer.provide(app.providers))
  const deps = Layer.mergeAll(app.providers, app.broadcaster, app.chat, usage, TestClock.layer())
  const runtime = ManagedRuntime.make(Groups.layer.pipe(Layer.provideMerge(deps)))
  runtimes.push(runtime)
  const db = <A>(f: (d: DbApi) => A) => runtime.runPromise(Db.use((s) => s.use(f)))
  const members = await db((d) => ['Pixel', 'Copy Desk', 'Patch', 'Data Lab'].slice(0, count).map((name, i) =>
    d.createBot({ name, instructions: `Persona ${i}`, model: i === 0 ? 'gpt-6-luna' : 'gpt-6.2-sol' })
  ))
  const ids = members.map((b) => b.id)
  const group = await db((d) => d.createGroup(settings(ids, changes)))
  const id = group.id
  const send = (text: string, opts: Partial<GroupSend> = {}) =>
    runtime.runPromise(Groups.use((s) => s.send({ sessionId: id, text, attachmentIds: [], ...opts })))
  const finished = async () => {
    await until(() => db((d) => d.getSession(id)!.group!.run?.status !== 'running' && d.streamingIds(id).length === 0), 'discussion finished')
    return db((d) => d.getSession(id)!.group!.run!)
  }
  const messages = () => db((d) => d.activePath(group).map((n) => n.message))
  const upload = (name: string, text = name) => runtime.runPromise(Attachments.use((a) => a.add({
    name, mime: 'text/plain', data: new TextEncoder().encode(text).buffer
  })))
  return { runtime, db, ids, id, group, send, finished, messages, upload, members, calls: app.fake.calls, events: app.events }
}

describe('saved groups', () => {
  test('validate the roster and limits atomically, preserving authorship when a bot is deleted', () => {
    const d = makeDb(join(tempDir(), 'chat.db'))
    try {
      const a = d.createBot({ name: 'Scout' })
      const b = d.createBot({ name: 'Scout' })
      const opts = settings([a.id, b.id])
      for (const invalid of [
        { memberIds: [a.id, a.id] }, { memberIds: [a.id, 'missing'] }, { leadId: 'missing' },
        { maxReplies: 0 }, { timeoutSeconds: Infinity }, { maxCost: NaN }
      ]) expect(() => d.createGroup({ ...opts, ...invalid })).toThrow()
      expect(d.listSessions()).toHaveLength(0)
      const g = d.createGroup(opts)
      const reply = d.insertMessage({ sessionId: g.id, parentId: g.rootId, role: 'assistant', authorBotId: a.id, content: 'A thought', status: 'complete' })
      d.deleteBot(a.id)
      expect(d.getSession(g.id)?.group).toMatchObject({ memberIds: [b.id], leadId: b.id })
      expect(d.getMessage(reply.id)).toMatchObject({ formerAuthor: 'Scout', authorBotId: null })
    } finally {
      d.close()
    }
  })

  test('empty groups survive cleanup and reopening without replacing direct chats or jobs', () => {
    const path = join(tempDir(), 'chat.db')
    const d = makeDb(path)
    const a = d.createBot({ name: 'Pixel' })
    const b = d.createBot({ name: 'Patch' })
    const opts = settings([a.id, b.id])
    const group = d.createGroup(opts)
    const direct = d.botChat(a.id)!
    expect(group.id).not.toBe(direct.id)
    d.updateGroup(group.id, { ...opts, title: 'Release team', leadId: b.id })
    d.archiveGroup(group.id, true)
    d.pruneEmptySessions()
    d.close()
    const reopened = makeDb(path)
    try {
      expect(reopened.listSessions().find((s) => s.id === group.id)).toMatchObject({
        title: 'Release team', kind: 'group', group: { memberIds: opts.memberIds, leadId: b.id, archived: true }
      })
      expect(reopened.archiveGroup(group.id, false).group?.archived).toBe(false)
      expect(reopened.botChat(a.id)?.id).toBe(direct.id)
      expect(reopened.listJobs()).toHaveLength(0)
      expect(reopened.primaryPath(reopened.primarySession().id)).toEqual([])
    } finally {
      reopened.close()
    }
  })

  test('a crash leaves an interrupted discussion, with no automatic resend through the primary', () => {
    const d = makeDb(join(tempDir(), 'chat.db'))
    try {
      const g = d.createGroup(settings([d.primaryBot().id, d.createBot({ name: 'Scout' }).id]))
      d.setGroupRun(g.id, { mode: 'collaborate', status: 'running', reason: '', replies: 0, cost: 0 })
      d.insertMessage({ sessionId: g.id, parentId: g.rootId, role: 'user', content: 'Review', status: 'complete' })
      d.markInterrupted()
      expect(d.getSession(g.id)?.group?.run?.status).toBe('interrupted')
      expect(d.heldThreads()).not.toContain(g.id)
    } finally {
      d.close()
    }
  })
})

describe('group routing and context', () => {
  test('display mentions match full member names throughout prose without treating emails or paths as mentions', () => {
    const pattern = mentionPattern(['Copy', 'Copy Desk', 'Copy Desk', 'C++', '星', 'M. Lee'].map((name) => ({ name })))
    const marked = (text: string) => mentionOffsets(text, pattern).map(({ start, end }) => text.slice(start, end))
    expect(marked('@Copy Desk, check with @CoPy and (@C++).\n@星! @M. Lee')).toEqual(['@Copy Desk', '@CoPy', '@C++', '@星', '@M. Lee'])
    expect(marked('a@Copy.test x@Copy https://site/@Copy @Copycat @Copy.io @Co @Missing @MZ Lee')).toEqual([])
    expect(mentionOffsets('@Copy', mentionPattern([]))).toEqual([])
  })

  test('only leading mentions address bots and the longest matching name wins', async () => {
    const { members } = await setup()
    const copy = { ...members[0]!, name: 'Copy' }
    const desk = members[1]!
    const roster = [copy, desk]
    expect(mentions('@Copy Desk @Copy hi', roster, []).recipients).toEqual([desk, copy])
    expect(mentions('name@copy.example @Copy Desk please review', roster, []).recipients).toEqual([])
    expect(mentions('Have you asked @Copy yet?', roster, []).recipients).toEqual([])
  })

  test('duplicate names require an explicit selection by ID', async () => {
    const { members } = await setup()
    const roster = members.map((m) => ({ ...m, name: 'Scout' }))
    expect(mentions('@Scout hi', roster, [])).toMatchObject({ recipients: [], choices: roster })
    expect(mentions('@Scout hi', roster, [roster[1]!.id]).recipients).toEqual([roster[1]!])
  })

  test('direct uses one member’s instructions and model, with no automatic handoff or private context', async () => {
    const t = await setup()
    const privateTurn = await t.db((d) => {
      const chat = d.botChat(t.ids[0]!)!
      return d.insertMessage({ sessionId: chat.id, parentId: chat.rootId, role: 'user', content: 'Private canary', status: 'complete' })
    })
    await t.send('Draft a welcome message.')
    await t.finished()
    const draft = (await t.messages()).at(-1)!
    expect(draft).toMatchObject({ status: 'complete', authorBotId: t.ids[0], model: 'gpt-6-luna' })
    expect(t.calls).toHaveLength(1)
    expect(systemOf(t.calls[0]!)).toContain('Persona 0')
    expect(t.calls[0]!.options.persistSession).toBe(false)
    expect(t.calls[0]!.options.tools).toEqual([])
    expect(t.events.some((e) => e.type === 'done' && e.messageId === draft.id)).toBe(true)
    await expect(t.send('Bad reply', { replyTo: privateTurn.id })).rejects.toThrow()
    await t.send('Review that draft.', { recipientIds: [t.ids[1]!], replyTo: draft.id })
    await t.finished()
    expect(t.calls).toHaveLength(2)
    expect(systemOf(t.calls[1]!)).toContain('Persona 1')
    expect(promptText(t.calls[1]!)).toContain('A draft.')
    expect(t.calls.some((c) => promptText(c).includes('Private canary'))).toBe(false)
    expect((await t.messages()).map((m) => m.authorBotId)).toEqual([null, t.ids[0]!, null, t.ids[1]!])
  })

  test('rejects non-members, removed members and archived threads before writing a turn', async () => {
    const t = await setup()
    const outsider = await t.db((d) => d.primaryBot().id)
    await expect(t.send('Private', { recipientIds: [outsider] })).rejects.toThrow()
    await t.db((d) => d.updateGroup(t.id, settings([t.ids[0]!, outsider])))
    await expect(t.send('Removed', { recipientIds: [t.ids[1]!] })).rejects.toThrow()
    await t.db((d) => d.archiveGroup(t.id, true))
    await expect(t.send('Archived')).rejects.toThrow()
    expect(await t.messages()).toHaveLength(0)
    expect(t.calls).toHaveLength(0)
  })

  test('the single-bot send path cannot bypass group routing, even for a new chat', async () => {
    const t = await setup()
    await expect(t.runtime.runPromise(Chat.use((c) => c.send({
      sessionId: t.id, parentId: t.group.rootId, text: 'Bypass', attachmentIds: []
    })))).rejects.toThrow()
    expect(await t.messages()).toEqual([])
    expect(t.calls).toHaveLength(0)
  })

  test('a failed upload batch leaves drafts intact and cannot reuse a private attachment ID', async () => {
    const t = await setup()
    const draft = await t.upload('draft.txt')
    const secret = await t.upload('private.txt')
    await t.db((d) => {
      const direct = d.botChat(t.ids[0]!)!
      const m = d.insertMessage({ sessionId: direct.id, parentId: direct.rootId, role: 'user', content: 'Private', status: 'complete' })
      d.bindAttachments([secret.id], m.id)
    })
    await expect(t.send('Files', { attachmentIds: [draft.id, secret.id] })).rejects.toThrow()
    expect(await t.db((d) => d.getAttachment(draft.id)?.messageId)).toBeNull()
    expect(await t.messages()).toEqual([])
    expect(t.calls).toHaveLength(0)
  })

  test('shared files reach the model and a new topic resets history without losing the roster', async () => {
    const t = await setup()
    const file = await t.upload('brief.txt', 'A lavender phone case')
    await t.send('First topic', { attachmentIds: [file.id] })
    await t.finished()
    expect(promptText(t.calls[0]!)).toContain('A lavender phone case')
    const previous = (await t.messages()).at(-1)!
    await t.db((d) => d.newGroupTopic(t.id))
    await expect(t.send('Stale handoff', { replyTo: previous.id })).rejects.toThrow()
    await t.send('Fresh topic')
    await t.finished()
    expect(promptText(t.calls[1]!)).toContain('Fresh topic')
    expect(promptText(t.calls[1]!)).not.toMatch(/First topic|lavender|A draft/)
  })

  test('history cost is bounded even for long threads and the latest request is preserved', async () => {
    const t = await setup()
    await t.db((d) => d.transaction(() => {
      let parentId = t.group.rootId
      for (let i = 0; i < 80; i++) {
        const m = d.insertMessage({
          sessionId: t.id, parentId, role: i % 2 ? 'assistant' : 'user',
          authorBotId: i % 2 ? t.ids[0] : null, status: 'complete', content: `history-${i} ${'x'.repeat(2500)}`
        })
        parentId = m.id
      }
    }))
    await t.send('Final question')
    await t.finished()
    const prompt = promptText(t.calls[0]!)
    expect(prompt).toContain('Final question')
    expect(prompt).toContain('history-79')
    expect(prompt).not.toContain('history-0 ')
    expect(prompt.length).toBeLessThan(28_000)
    expect(t.calls).toHaveLength(1)
  })
})

describe('discussion rounds', () => {
  test('bot activity shows its group question and answer once, leaving other answers in the group', async () => {
    const t = await setup(normal, { mode: 'roundtable' })
    await t.send('Compare them')
    await t.finished()
    const rows = await t.db((d) => d.botActivity(d.botChat(t.ids[1]!)!))
    expect(rows.map((n) => n.message.authorBotId)).toEqual([null, t.ids[1]!])
    expect(rows[0]?.message.content).toBe('Compare them')
    expect(rows[1]?.source).toEqual({ kind: 'group', title: t.group.title })
  })

  test('roundtable bounds parallelism, answers once each and shares a single input snapshot', async () => {
    let active = 0
    let peak = 0
    const t = await setup(async function* (q) {
      peak = Math.max(peak, ++active)
      await q.wait(gate('release').promise)
      active--
      yield* q.text(`Independent response from ${q.call.options.model}`)
      yield q.result()
    }, { mode: 'roundtable' }, 4)
    await t.send('Give me independent opinions')
    await until(() => active === 3, 'parallel model requests')
    gate('release').resolve()
    const run = await t.finished()
    expect(peak).toBe(3)
    expect(run).toMatchObject({ status: 'complete', replies: 4 })
    expect(t.calls).toHaveLength(4)
    for (const c of t.calls) {
      expect(promptText(c)).toContain('Give me independent opinions')
      expect(promptText(c)).not.toContain('Independent response')
    }
    const replies = (await t.messages()).filter((m) => m.role === 'assistant')
    expect(replies.map((m) => m.authorBotId).sort()).toEqual([...t.ids].sort())
    expect(replies.every((m) => m.status === 'complete' && m.usage?.totalTokens === 135)).toBe(true)
    expect(await t.db((d) => d.usageCost(0, 'apiKey'))).toBeCloseTo(0.004, 5)
  })

  test('a failed member can retry alone without losing other replies or seeing them as input', async () => {
    let fail = true
    const t = await setup(async function* (q) {
      if (fail && systemOf(q.call).includes('Persona 0')) {
        fail = false
        yield* q.apiError('invalid_request', 'Invalid request.')
        return
      }
      yield* q.text('Successful contribution')
      yield q.result()
    }, { mode: 'roundtable' })
    await t.send('Give me two ideas')
    await t.finished()
    const messages = await t.messages()
    const failed = messages.find((m) => m.status === 'error')!
    expect(failed.authorBotId).toBe(t.ids[0]!)
    const kept = messages.find((m) => m.authorBotId === t.ids[1])!
    expect(kept.status).toBe('complete')
    await t.runtime.runPromise(Groups.use((g) => g.retry(t.id, failed.id)))
    await t.finished()
    expect(t.calls).toHaveLength(3)
    expect(systemOf(t.calls[2]!)).toContain('Persona 0')
    expect(promptText(t.calls[2]!)).not.toContain('Successful contribution')
    await expect(t.runtime.runPromise(Groups.use((g) => g.retry(t.id, failed.id)))).rejects.toThrow()
    expect((await t.messages()).filter((m) => m.authorBotId === kept.authorBotId)).toEqual([expect.objectContaining({ id: kept.id })])
  })

  test('immediate stop releases every reserved reply even while reading a file', async () => {
    const t = await setup(async function* (q) {
      await q.wait(gate('immediate').promise)
      yield q.result()
    }, { mode: 'roundtable' }, 4)
    const file = await t.upload('draft.txt')
    await t.send('Review this draft', { attachmentIds: [file.id] })
    await t.runtime.runPromise(Groups.use((g) => g.stop(t.id)))
    expect((await t.finished()).status).toBe('stopped')
    const replies = (await t.messages()).filter((m) => m.role === 'assistant')
    expect(replies.length).toBeGreaterThan(0)
    expect(replies.every((m) => m.status === 'stopped')).toBe(true)
    expect(t.calls.every((c) => c.options.abortController?.signal.aborted)).toBe(true)
  })

  test('stop cancels in-flight requests and queued work, preserving visible partial text', async () => {
    const t = await setup(async function* (q) {
      yield* q.text('First paragraph.\nSecond paragraph.\n')
      await q.wait(gate('hold').promise)
      yield q.result()
    }, { mode: 'roundtable' }, 4)
    await t.send('Start reviewing')
    await until(() => t.calls.length === 3 && t.events.some((e) => e.type === 'line'), 'partial answers')
    await expect(t.send('Duplicate')).rejects.toThrow()
    await t.runtime.runPromise(Groups.use((g) => g.stop(t.id)))
    expect((await t.finished()).status).toBe('stopped')
    expect(t.calls).toHaveLength(3)
    expect(t.calls.every((c) => c.options.abortController?.signal.aborted)).toBe(true)
    const messages = await t.messages()
    expect(messages.some((m) => m.content.includes('First paragraph.'))).toBe(true)
    expect(messages.filter((m) => m.role === 'user')).toHaveLength(1)
  })

  test('a spending limit serializes requests and checks actual usage before starting another bot', async () => {
    const t = await setup(async function* (q) {
      yield* q.text('Finished')
      yield q.result({ cost: 0.02 })
    }, { mode: 'roundtable', maxCost: 0.01 })
    await t.send('Be frugal')
    const run = await t.finished()
    expect(t.calls).toHaveLength(1)
    expect(run.reason).toMatch(/spend|cost|budget/i)
    expect(run.cost).toBeCloseTo(0.02)
  })

  test('an unpriced reply under a spending cap stops the next request and hides the partial total', async () => {
    let i = 0
    const t = await setup(async function* (q) {
      yield* q.text('Reviewed')
      yield { ...q.result(), unpriced: ++i === 2 }
    }, { mode: 'roundtable', maxCost: 0.01 }, 3)
    await t.send('Watch the budget')
    const run = await t.finished()
    expect(t.calls).toHaveLength(2)
    expect(run.cost).toBeNull()
    expect(run.reason).toMatch(/unavailable|unknown/i)
  })

  test('the deadline cancels a stalled model even before its first response', async () => {
    const t = await setup(async function* (q) {
      await q.wait(gate('timeout').promise)
      yield q.result()
    }, { mode: 'collaborate', timeoutSeconds: 10 })
    await t.send('Wait')
    await until(() => t.calls.length === 1, 'model started')
    await t.runtime.runPromise(TestClock.adjust('11 seconds'))
    const run = await t.finished()
    expect(run.status).toBe('stopped')
    expect(run.reason).toMatch(/time/i)
    expect(t.calls[0]!.options.abortController?.signal.aborted).toBe(true)
    expect(t.calls).toHaveLength(1)
  })
})

describe('collaboration stops', () => {
  test('long contributions within one discussion displace older text without losing the question', async () => {
    let i = 0
    const t = await setup(async function* (q) {
      yield* q.text(`Version ${++i}. ${'x'.repeat(25_000)}\n<turn>next</turn>`)
      yield q.result()
    }, { mode: 'collaborate', maxReplies: 4 })
    await t.send('Review this large draft')
    await t.finished()
    expect(t.calls).toHaveLength(4)
    for (const [index, call] of t.calls.entries()) {
      const prompt = promptText(call)
      expect(prompt.length).toBeLessThan(25_000)
      expect(prompt).toContain('Review this large draft')
      if (index) expect(prompt).toContain(`Version ${index}.`)
    }
  })

  test('members hand off to a named peer and the lead concludes without any coordinator model calls', async () => {
    const replies = ['Initial design.\n<turn>3</turn>', 'Correction.\n<turn>done</turn>', 'Final design.\n<turn>done</turn>']
    const t = await setup(async function* (q) {
      const text = replies.shift()!
      yield* q.text(text.slice(0, -5), text.slice(-5))
      yield q.result()
    }, { mode: 'collaborate' }, 3)
    await t.send('Review this')
    const run = await t.finished()
    expect(run).toMatchObject({ status: 'complete', replies: 3 })
    expect(t.calls).toHaveLength(3)
    expect((await t.messages()).map((m) => m.authorBotId)).toEqual([null, t.ids[0]!, t.ids[2]!, t.ids[0]!])
    expect(promptText(t.calls[2]!)).toContain('Correction.')
    expect((await t.messages()).map((m) => m.content).join(' ')).not.toContain('<turn>')
    expect(t.events.some((e) => e.type === 'line' && e.text.includes('<turn>'))).toBe(false)
  })

  test('a hard reply limit ends a discussion and continuing it does not duplicate the question', async () => {
    let i = 0
    const t = await setup(async function* (q) {
      yield* q.text(`Proposal ${++i}.\n<turn>${i > 3 ? 'ask' : 'next'}</turn>`)
      yield q.result()
    }, { mode: 'collaborate', maxReplies: 3 })
    await t.send('Keep refining')
    const run = await t.finished()
    expect(run.reason).toMatch(/limit/i)
    expect(run.nextId).toBe(t.ids[1]!)
    expect(t.calls).toHaveLength(3)
    await t.runtime.runPromise(Groups.use((g) => g.continue(t.id)))
    expect((await t.finished()).reason).toMatch(/input|user|you/i)
    expect(t.calls).toHaveLength(4)
    expect(systemOf(t.calls[3]!)).toContain('Persona 1')
    expect((await t.messages()).filter((m) => m.role === 'user')).toHaveLength(1)
  })

  for (const [scenario, decision, max] of [
    ['silence', '<turn>pass</turn>', 2],
    ['repetition', 'Keep the original design unchanged.\n<turn>next</turn>', 4],
    ['missing decision', 'Looks reasonable.', 2],
    ['needs input', 'Which font?\n<turn>ask</turn>', 1]
  ] as const) {
    test(`${scenario} ends a round early`, async () => {
      const t = await setup(async function* (q) {
        yield* q.text(decision)
        yield q.result()
      }, { mode: 'collaborate' })
      await t.send('Discuss')
      const run = await t.finished()
      expect(run.status).toBe('complete')
      expect(t.calls.length).toBeGreaterThan(0)
      expect(t.calls.length).toBeLessThanOrEqual(max)
      expect((await t.messages()).every((m) => !m.content.includes('<turn>'))).toBe(true)
    })
  }
})

test('only the final speaker samples a completed round and spending limits disable sampling', async () => {
  for (const maxCost of [null, 10]) {
    let sampled = 0
    const t = await setup(async function* (turn) {
      turn.call.options.onPromptSample?.(async () => {
        sampled++
        return { text: 'Combine the ideas.', cost: 0, model: 'gpt-6-luna' }
      })
      yield* normal(turn)
    }, { maxCost })
    await t.send('Share ideas', { mode: 'roundtable' })
    await t.finished()
    if (maxCost === null) {
      await until(() => t.events.some(e => e.type === 'promptSuggestion'))
      expect(t.events.find(e => e.type === 'promptSuggestion')).toMatchObject({ messageId: (await t.messages()).at(-1)!.id })
    }
    expect(sampled).toBe(maxCost === null ? 1 : 0)
  }
})
