// Reading only the end of a chat's lineage (Db.lineageUntil) gives the same turn plan as reading it
// all, and which session a turn resumes: no fork for a reply that left no checkpoint, and a
// session nothing uses any more is handed back to be deleted.
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Message } from '@shared/types'
import { plannable, planTurn, topicStart, type SessionLookup } from '../src/main/agent/history'
import { makeDb } from '../src/main/services/Db'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {}
  }
})

const open = () => {
  const dir = mkdtempSync(join(tmpdir(), 'tomo-lineage-'))
  dirs.push(dir)
  return makeDb(join(dir, 'chat.db'))
}

type Db = ReturnType<typeof makeDb>

/** A chat of `turns` exchanges; `mark` puts a topic divider before exchange `mark`, `resume` checkpoints the reply of exchange `resume`. */
const chat = (db: Db, turns: number, o: { mark?: number; resume?: number } = {}) => {
  const s = db.createSession({ title: 't', model: null, systemPrompt: null, forkedFromSessionId: null })
  let parent = s.rootId
  for (let i = 0; i < turns; i++) {
    if (i === o.mark) parent = db.insertMessage({ sessionId: s.id, parentId: parent, role: 'assistant', content: 'Earlier topics', status: 'complete', post: { kind: 'topic', to: null, state: null } }).id
    parent = db.insertMessage({ sessionId: s.id, parentId: parent, role: 'user', content: `q${i}`, status: 'complete' }).id
    const r = db.insertMessage({ sessionId: s.id, parentId: parent, role: 'assistant', content: `a${i}`, status: 'complete' })
    if (i === o.resume) {
      db.claimAgentSession(r.id, 'sess')
      db.checkpoint(r.id, `uuid-${i}`)
    }
    parent = r.id
  }
  const user = db.insertMessage({ sessionId: s.id, parentId: parent, role: 'user', content: 'now', status: 'complete' })
  const reply = db.insertMessage({ sessionId: s.id, parentId: user.id, role: 'assistant', content: '', status: 'streaming' })
  return { user, reply }
}

const lookup = (db: Db): SessionLookup => ({ point: db.agentPoint, tip: db.agentTip, cost: db.agentCost, exists: () => true })

describe('lineageUntil', () => {
  const N = 300
  const cases: Array<[string, { mark?: number; resume?: number }]> = [
    ['a resumable reply near the end', { resume: N - 3 }],
    ['a resumable reply 16 to 128 back', { resume: N - 30 }],
    ['a topic divider far back', { mark: 40 }],
    ['a divider near the end', { mark: N - 2 }],
    ['neither (the whole chat is carried)', {}]
  ]
  for (const [name, o] of cases)
    test(`plans the same as the whole lineage: ${name}`, () => {
      const db = open()
      const { user, reply } = chat(db, N, o)
      const look = lookup(db)
      const full = db.lineage(user.id)
      const end = db.lineageUntil(user.id, plannable(look))
      expect(full.slice(full.length - end.length).map((m) => m.id)).toEqual(end.map((m) => m.id))
      const a = planTurn(full, reply, false, look)
      const b = planTurn(end, reply, false, look)
      expect(b.resume).toEqual(a.resume)
      expect(b.carried).toEqual(a.carried)
      expect(b.turns.map((m) => m.id)).toEqual(a.turns.map((m) => m.id))
      // Read 16, then 128, then 1024 back: a stretch found within 128 never reads the whole chat.
      if ((o.resume ?? o.mark ?? 0) > N - 60) expect(end.length).toBeLessThanOrEqual(128)
    })

  test('reads back to a boundary for a stretch, and stops at n matches', () => {
    const db = open()
    const { user } = chat(db, 200, { mark: 150 })
    const end = db.lineageUntil(user.id, (e) => topicStart(e) >= 0)
    const full = db.lineage(user.id)
    expect(end.slice(topicStart(end)).map((m) => m.id)).toEqual(full.slice(topicStart(full)).map((m) => m.id))
    const users = (e: readonly Message[]) => e.filter((m) => m.role === 'user')
    expect(users(db.lineageUntil(user.id, (e) => users(e).length >= 6)).slice(-6).map((m) => m.content)).toEqual(['q195', 'q196', 'q197', 'q198', 'q199', 'now'])
  })
})

describe('which session a turn resumes', () => {
  test("a reply that ended before its first checkpoint doesn't make the next turn fork", () => {
    const db = open()
    const s = db.createSession({ title: 't', model: null, systemPrompt: null, forkedFromSessionId: null })
    const u1 = db.insertMessage({ sessionId: s.id, parentId: s.rootId, role: 'user', content: 'one', status: 'complete' })
    const r1 = db.insertMessage({ sessionId: s.id, parentId: u1.id, role: 'assistant', content: 'a', status: 'complete' })
    db.claimAgentSession(r1.id, 'S0')
    db.checkpoint(r1.id, 'c1')
    const u2 = db.insertMessage({ sessionId: s.id, parentId: r1.id, role: 'user', content: 'two', status: 'complete' })
    // Resumed S0 in place, then stopped before writing a checkpoint.
    const r2 = db.insertMessage({ sessionId: s.id, parentId: u2.id, role: 'assistant', content: '', status: 'streaming' })
    db.claimAgentSession(r2.id, 'S0')
    expect(db.agentTip('S0')).toBe(r2.id)
    db.setStatus(r2.id, 'stopped', null)
    expect(db.agentTip('S0')).toBe(r1.id)

    const look = lookup(db)
    const u3 = db.insertMessage({ sessionId: s.id, parentId: r2.id, role: 'user', content: 'three', status: 'complete' })
    const r3 = db.insertMessage({ sessionId: s.id, parentId: u3.id, role: 'assistant', content: '', status: 'streaming' })
    expect(planTurn(db.lineage(u3.id), r3, false, look).resume).toEqual({ session: 'S0', at: 'c1', fork: false })

    // Continue on the stopped reply: it is streaming again and the tip, and goes on in place.
    db.setStatus(r2.id, 'streaming', null)
    expect(db.agentTip('S0')).toBe(r2.id)
    expect(planTurn(db.lineage(u2.id), db.getMessage(r2.id)!, false, look).resume).toEqual({ session: 'S0', at: 'c1', fork: false })
  })

  test('moving a reply off a session nothing else uses hands that session back', () => {
    const db = open()
    const s = db.createSession({ title: 't', model: null, systemPrompt: null, forkedFromSessionId: null })
    const u = db.insertMessage({ sessionId: s.id, parentId: s.rootId, role: 'user', content: 'one', status: 'complete' })
    const r = db.insertMessage({ sessionId: s.id, parentId: u.id, role: 'assistant', content: '', status: 'streaming' })
    const other = db.insertMessage({ sessionId: s.id, parentId: u.id, role: 'assistant', content: '', status: 'complete' })
    expect(db.claimAgentSession(r.id, 'S1')).toBeNull()
    expect(db.claimAgentSession(r.id, 'S1')).toBeNull()
    expect(db.claimAgentSession(r.id, 'S2')).toBe('S1')
    db.claimAgentSession(other.id, 'S2')
    // S2 is still another reply's.
    expect(db.claimAgentSession(r.id, 'S3')).toBeNull()
  })
})
