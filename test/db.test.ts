import { describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { AppPaths } from '../src/main/services/AppPaths'
import { Attachments } from '../src/main/services/Attachments'
import { DatabaseSync } from 'node:sqlite'
import { Db, MIGRATIONS, makeDb } from '../src/main/services/Db'
import { unread } from '../src/renderer/src/lib/sections'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('chat-v2-db-')

const open = () => {
  const dir = tempDir()
  const file = join(dir, 'chat.db')
  return { db: makeDb(file), file }
}

const reply = (db: ReturnType<typeof makeDb>) => {
  const session = db.createSession({ title: 'Lines', model: null, systemPrompt: null, forkedFromSessionId: null })
  const user = db.insertMessage({ sessionId: session.id, parentId: session.rootId, role: 'user', content: 'Hi', status: 'complete' })
  return db.insertMessage({ sessionId: session.id, parentId: user.id, role: 'assistant', content: '', status: 'streaming' })
}

describe('streamed lines', () => {
  test('read back whole while streaming, and folded into the message when it stops', () => {
    const { db } = open()
    const m = reply(db)
    expect(db.appendLine(m.id, 'one')).toBe(0)
    expect(db.appendLine(m.id, 'two')).toBe(1)
    expect(db.getMessage(m.id)).toMatchObject({ content: 'one\ntwo', lineCount: 2 })
    db.setStatus(m.id, 'complete')
    expect(db.getMessage(m.id)).toMatchObject({ content: 'one\ntwo', lineCount: 2, status: 'complete' })
  })

  test('a reply continued after a partial line joins it', () => {
    const { db } = open()
    const m = reply(db)
    db.appendLine(m.id, 'whole line')
    db.appendLine(m.id, 'half a li')
    db.setStatus(m.id, 'interrupted', null, true)
    expect(db.reopenTail(m.id)).toBe('half a li')
    db.setStatus(m.id, 'streaming')
    db.appendLine(m.id, 'half a line, finished')
    expect(db.getMessage(m.id)).toMatchObject({ content: 'whole line\nhalf a line, finished', lineCount: 2 })
  })

  test('a reply cut off by a crash keeps its lines', () => {
    const { db, file } = open()
    const m = reply(db)
    db.appendLine(m.id, 'kept')
    db.close()
    const again = makeDb(file)
    expect(again.markInterrupted()).toBe(1)
    expect(again.getMessage(m.id)).toMatchObject({ content: 'kept', status: 'interrupted' })
    again.close()
  })

  test('lines since an index: while streaming, once folded, and when part is folded', () => {
    const { db } = open()
    const m = reply(db)
    for (const l of ['a', 'b', 'c']) db.appendLine(m.id, l)
    expect(db.linesSince(m.id, 0)).toEqual({ lines: ['a', 'b', 'c'], status: 'streaming' })
    expect(db.linesSince(m.id, 2)).toEqual({ lines: ['c'], status: 'streaming' })
    expect(db.linesSince(m.id, 3)).toEqual({ lines: [], status: 'streaming' })
    expect(db.linesSince(m.id, 9)).toEqual({ lines: [], status: 'streaming' })
    // Stopped, then continued: the first lines are in content, the new one still streamed.
    db.setStatus(m.id, 'stopped')
    expect(db.linesSince(m.id, 1)).toEqual({ lines: ['b', 'c'], status: 'stopped' })
    db.setStatus(m.id, 'streaming')
    expect(db.appendLine(m.id, 'd')).toBe(3)
    expect(db.linesSince(m.id, 1)).toEqual({ lines: ['b', 'c', 'd'], status: 'streaming' })
    expect(db.linesSince(m.id, 3)).toEqual({ lines: ['d'], status: 'streaming' })
    db.setStatus(m.id, 'complete')
    expect(db.getMessage(m.id)!.content).toBe('a\nb\nc\nd')
    expect(db.linesSince('missing', 0)).toBeUndefined()
  })
})

describe('active path', () => {
  test('a cached branch follows commits from another connection and rejects parents from another chat', () => {
    const { db, file } = open()
    const first = reply(db)
    const session = db.getSession(first.sessionId)!
    expect(db.activeLeaf(session)).toBe(first.id)
    const other = makeDb(file)
    const edit = { sessionId: session.id, parentId: session.rootId, role: 'user', content: 'edited', status: 'complete' } as const
    const next = other.insertMessage(edit)
    expect(db.activeLeaf(session)).toBe(next.id)
    other.activate(first.id)
    expect(db.activeTail(session, 1)[0]!.message.id).toBe(first.id)
    expect(db.activeTail(session, 0)).toEqual([])
    expect(db.recentLineage(first.id, 0)).toEqual([])
    expect(() => db.insertMessage({ ...edit, parentId: db.primarySession().rootId })).toThrow()
    expect(db.threadLog(session.id)).toHaveLength(3)
    other.close()
    db.close()
  })

  test('follows the active branch, with each message among its siblings', () => {
    const { db } = open()
    const s = db.createSession({ title: 'Branches', model: null, systemPrompt: null, forkedFromSessionId: null })
    expect(db.activePath(s)).toEqual([])
    const u1 = db.insertMessage({ sessionId: s.id, parentId: s.rootId, role: 'user', content: 'first', status: 'complete' })
    const a1 = db.insertMessage({ sessionId: s.id, parentId: u1.id, role: 'assistant', content: 'one', status: 'complete' })
    const a2 = db.insertMessage({ sessionId: s.id, parentId: u1.id, role: 'assistant', content: 'two', status: 'complete' })
    db.insertMessage({ sessionId: s.id, parentId: a2.id, role: 'user', content: 'next', status: 'complete' })
    const path = () => db.activePath(db.getSession(s.id)!).map((n) => [n.message.content, n.siblingIds.length, n.siblingIndex])
    expect(path()).toEqual([
      ['first', 1, 0],
      ['two', 2, 1],
      ['next', 1, 0]
    ])
    db.activate(a1.id)
    expect(path()).toEqual([
      ['first', 1, 0],
      ['one', 2, 0]
    ])
    expect(db.activePath(db.getSession(s.id)!)[1]!.siblingIds).toEqual([a1.id, a2.id])
  })
})

describe('attachment blocks', () => {
  test('a fork keeps the video transcript after the original chat is deleted', () => {
    const { db } = open()
    const message = reply(db)
    const video = db.insertAttachment({ name: 'v.mp4', mime: 'video/mp4', size: 42, kind: 'video', path: '/v.mp4' })
    db.bindAttachments([video.id], message.id)
    db.setTranscript(video.path, 'already paid for')
    const fork = db.forkSession(message.sessionId, message.id)
    expect(db.deleteSession(message.sessionId).files).toEqual([])
    expect(db.videoNamed(fork.id, 'V.mp4')?.path).toBe(video.path)
    expect(db.transcriptOf(video.path)).toBe('already paid for')
    db.close()
  })

  test('encoded once and kept, until the attachment is discarded', async () => {
    const dir = tempDir()
    let shrunk = 0
    const shrink = (data: Buffer, mime: string) => {
      shrunk++
      return { data: data.subarray(0, 2), mime }
    }
    const paths = AppPaths.layer(dir)
    const runtime = ManagedRuntime.make(Attachments.layerWith(shrink).pipe(Layer.provideMerge(Layer.mergeAll(Db.layer(join(dir, 'chat.db')), paths))))
    const run = <A, E>(effect: Effect.Effect<A, E, Attachments | Db>) => runtime.runPromise(effect)
    try {
      const added = await run(Attachments.use((a) => a.add({ name: 'shot.png', mime: 'image/png', data: new Uint8Array([137, 80, 78, 71]).buffer })))
      const stored = (await run(Db.use((db) => db.use((d) => d.getAttachment(added.id)))))!
      const first = await run(Attachments.use((a) => a.toBlocks([stored])))
      expect(first).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVA=' } }])
      // The file is gone, but the block was kept: nothing is read or encoded again.
      rmSync(stored.path)
      expect(await run(Attachments.use((a) => a.toBlocks([stored])))).toEqual(first)
      expect(shrunk).toBe(1)
      await run(Attachments.use((a) => a.discard(added.id)))
      expect(await run(Effect.flip(Attachments.use((a) => a.toBlocks([stored]))))).toMatchObject({ _tag: 'FileError' })
    } finally {
      await runtime.dispose()
    }
  })
})

describe('unread threads', () => {
  const stateOf = (db: ReturnType<typeof makeDb>, id: string) => db.listSessions().find((s) => s.id === id)!.state
  const turn = (db: ReturnType<typeof makeDb>, threadId: string) => {
    const s = db.getSession(threadId)!
    const leaf = db.activePath(s).at(-1)?.message.id ?? s.rootId
    const user = db.insertMessage({ sessionId: s.id, parentId: leaf, role: 'user', content: 'Hi', status: 'complete' })
    return db.insertMessage({ sessionId: s.id, parentId: user.id, role: 'assistant', content: '', status: 'streaming' })
  }

  test('the migration adds read and activity times, with every thread there already read', () => {
    const dir = tempDir()
    const file = join(dir, 'chat.db')
    // Create the actual old schema so adding a migration never requires undoing it here.
    const at = MIGRATIONS.findIndex((m) => m.includes('add column read_at'))
    expect(at).toBeGreaterThan(0)
    const raw = new DatabaseSync(file)
    for (const migration of MIGRATIONS.slice(0, at)) raw.exec(migration)
    raw.exec(`pragma user_version = ${at};
      insert into jobs (id, title, owner_bot_id, created_at, updated_at) values ('old', 'Old job', 'tomo', 1, 1);
      insert into sessions (id, title, root_id, job_id, bot_id, created_at, updated_at)
        values ('old-thread', 'Old job', 'root', 'old', 'tomo', 1, 1);
      insert into messages (id, session_id, parent_id, active_child_id, role, content, status, created_at) values
        ('root', 'old-thread', null, 'user', 'root', '', 'complete', 1),
        ('user', 'old-thread', 'root', 'reply', 'user', 'Hi', 'complete', 2),
        ('reply', 'old-thread', 'user', null, 'assistant', 'Hello', 'complete', 3)`)
    raw.close()
    const t0 = Date.now() - 1000
    const db = makeDb(file)
    const state = stateOf(db, 'old-thread')
    expect(db.activePath(db.getSession('old-thread')!).map((n) => n.message.content)).toEqual(['Hi', 'Hello'])
    expect(db.getSession('old-thread')?.effort).toBeNull()
    expect(state.readAt).toBeGreaterThan(t0)
    expect(state.activityAt).toBeNull()
    expect(unread(db.listSessions().find((s) => s.id === 'old-thread')!)).toBe(false)
    expect((new DatabaseSync(file).prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.length)
    db.close()
  })

  test('a reply that ends makes its thread unread until it is opened; the user’s own messages never do', () => {
    const { db } = open()
    const { thread } = db.createJob({ title: 'Job', botId: 'tomo' })
    const r = turn(db, thread.id)
    expect(stateOf(db, thread.id)).toMatchObject({ activityAt: null, streaming: true, lastReply: 'streaming' })
    expect(unread(db.listSessions().find((s) => s.id === thread.id)!)).toBe(false)
    db.setStatus(r.id, 'complete')
    const ended = stateOf(db, thread.id)
    expect(ended).toMatchObject({ streaming: false, lastReply: 'complete' })
    expect(ended.activityAt).not.toBeNull()
    expect(unread(db.listSessions().find((s) => s.id === thread.id)!)).toBe(true)
    db.markRead(thread.id)
    expect(unread(db.listSessions().find((s) => s.id === thread.id)!)).toBe(false)
    const user = db.insertMessage({ sessionId: thread.id, parentId: r.id, role: 'user', content: 'Thanks', status: 'complete' })
    expect(unread(db.listSessions().find((s) => s.id === thread.id)!)).toBe(false)
    const cut = db.insertMessage({ sessionId: thread.id, parentId: user.id, role: 'assistant', content: '', status: 'streaming' })
    db.setStatus(cut.id, 'interrupted')
    expect(unread(db.listSessions().find((s) => s.id === thread.id)!)).toBe(false)
    expect(stateOf(db, thread.id).lastReply).toBe('interrupted')
  })

  test('a bot reporting back makes the thread unread; a task handed out does not', () => {
    const { db } = open()
    const { thread } = db.createJob({ title: 'Job', botId: 'tomo' })
    db.markRead(thread.id)
    db.appendPost({ threadId: thread.id, authorBotId: 'tomo', text: 'Do it', post: { kind: 'task', to: null, state: null } })
    expect(unread(db.listSessions().find((s) => s.id === thread.id)!)).toBe(false)
    expect(stateOf(db, thread.id).lastReply).toBeNull()
    db.appendPost({ threadId: thread.id, authorBotId: 'tomo', text: 'Done it', post: { kind: 'report', to: null, state: null } })
    expect(unread(db.listSessions().find((s) => s.id === thread.id)!)).toBe(true)
  })

  test('a reply paused at a usage limit shows on its thread', () => {
    const { db } = open()
    const { thread } = db.createJob({ title: 'Job', botId: 'tomo' })
    const r = turn(db, thread.id)
    db.setStatus(r.id, 'stopped')
    expect(stateOf(db, thread.id).limitPaused).toBe(false)
    db.setUsagePause({ messageId: r.id, sessionId: thread.id, window: 'five_hour', resetsAt: Date.now() + 1000, resumeAt: Date.now() + 1000, createdAt: Date.now() })
    expect(stateOf(db, thread.id)).toMatchObject({ limitPaused: true, lastReply: 'stopped' })
  })
})

describe('the visible conversation, read again after changes', () => {
  test('follows a message added under an earlier one, and a switch back', () => {
    const { db } = open()
    const s = db.createSession({ title: 'Path', model: null, systemPrompt: null, forkedFromSessionId: null })
    const ids = () => db.activePath(db.getSession(s.id)!).map((n) => n.message.content)
    const u1 = db.insertMessage({ sessionId: s.id, parentId: s.rootId, role: 'user', content: 'u1', status: 'complete' })
    const a1 = db.insertMessage({ sessionId: s.id, parentId: u1.id, role: 'assistant', content: 'a1', status: 'complete' })
    db.insertMessage({ sessionId: s.id, parentId: a1.id, role: 'user', content: 'u2', status: 'complete' })
    expect(ids()).toEqual(['u1', 'a1', 'u2'])
    expect(db.activeLeaf(db.getSession(s.id)!)).toBe(db.activePath(db.getSession(s.id)!).at(-1)!.message.id)
    const u1b = db.insertMessage({ sessionId: s.id, parentId: s.rootId, role: 'user', content: 'u1b', status: 'complete' })
    expect(ids()).toEqual(['u1b'])
    db.activate(u1.id)
    expect(ids()).toEqual(['u1', 'a1', 'u2'])
    // A reply added to a message off the visible conversation leaves it as it is.
    const b = db.insertMessage({ sessionId: s.id, parentId: u1b.id, role: 'assistant', content: 'b', status: 'complete' })
    expect(ids()).toEqual(['u1', 'a1', 'u2'])
    db.activate(b.id)
    expect(ids()).toEqual(['u1b', 'b'])
    expect(db.getMessage(u1.id)!.activeChildId).toBe(a1.id)
  })
})

describe('found without reading every row', () => {
  test("replies still streaming, files by path, and the latest activity use what's indexed", () => {
    const { db, file } = open()
    const r = reply(db)
    expect(db.anyStreaming()).toBe(true)
    expect(db.streamingIds(r.sessionId)).toEqual([r.id])
    expect(db.lastActivityAt()).toBe(r.createdAt)
    const raw = new DatabaseSync(file)
    const plan = (sql: string) => (raw.prepare(`explain query plan ${sql}`).all('x') as Array<{ detail: string }>).map((p) => p.detail).join('; ')
    expect(plan(`select id from messages where session_id = ? and status = 'streaming'`)).toContain('messages_streaming')
    expect(plan('select 1 from attachments where path = ?')).toContain('attachments_path')
    raw.close()
    db.setStatus(r.id, 'complete')
    expect(db.anyStreaming()).toBe(false)
    db.close()
  })

  test("a message's files, for more messages than a statement takes values", () => {
    const { db } = open()
    const r = reply(db)
    const a = db.insertAttachment({ name: 'a.png', mime: 'image/png', size: 1, kind: 'image', path: '/x/a.png' })
    db.bindAttachments([a.id], r.id)
    const ids = [...Array.from({ length: 40_000 }, (_, i) => `none-${i}`), r.id]
    expect([...db.storedAttachmentsFor(ids).keys()]).toEqual([r.id])
    db.close()
  })
})
