import { afterEach, describe, expect, test } from 'bun:test'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { join } from 'node:path'
import { Db, makeDb, type DbApi } from '../src/main/services/Db'
import { Groups } from '../src/main/services/Groups'
import { DEFAULT_SETTINGS, SettingsStore } from '../src/main/services/SettingsStore'
import { makeGroupMemorySuggester } from '../src/main/services/groupMemory'
import type { GroupMemoryChange } from '../src/shared/groupMemory'
import { makeTestApp, useTempDirs } from './kit'
import { promptText, systemOf, until, useGates } from './teamKit'

const { tempDir, runtimes } = useTempDirs('tomo-group-memory-')
const gate = useGates()
const open: DbApi[] = []
afterEach(() => { for (const db of open.splice(0)) db.close() })

const createGroup = (d: DbApi) => {
  const leadId = d.primaryBot().id
  return d.createGroup({
    title: 'Studio', leadId, memberIds: [leadId, d.createBot({ name: 'Pixel' }).id],
    mode: 'roundtable', maxReplies: 4, timeoutSeconds: 60, maxCost: null
  })
}

const setup = () => {
  const d = makeDb(join(tempDir(), 'chat.db'))
  open.push(d)
  const { id } = createGroup(d)
  const other = createGroup(d).id
  const change = (input: GroupMemoryChange) => d.changeGroupMemory(id, input)
  return { d, id, other, change }
}

describe('group notes', () => {
  test('edits reject stale clients, deletion is reversible and revisions never leave the group', () => {
    const { d, id, other, change } = setup()
    const first = change({ type: 'save', body: '  Launch in July  ' }).notes[0]!
    expect(first.body).toBe('Launch in July')
    const edit = { type: 'save', id: first.id, revision: first.revision, body: 'Launch in August' } as const
    const next = change(edit).notes[0]!
    expect(next.id).toBe(first.id)
    expect(next.revision).toBeGreaterThan(first.revision)
    expect(() => change(edit)).toThrow()
    expect(() => d.changeGroupMemory(other, { type: 'restore', id: first.id, revision: first.revision })).toThrow()
    expect(d.groupMemory(other).history).toEqual([])
    expect(d.groupMemoryPrompt(id, 'Launch')).not.toContain('July')
    expect(change({ type: 'delete', id: next.id, revision: next.revision }).notes).toEqual([])
    expect(d.groupMemoryPrompt(id, 'Launch')).toBe('')
    const restored = change({ type: 'restore', id: first.id, revision: first.revision })
    expect(restored.history.map((n) => n.deleted)).toEqual([false, true, false, false])
    expect(restored.notes[0]).toMatchObject({ id: first.id, body: first.body })
    expect(d.memoryRev()).toBe(0)
    expect(d.profile()).toEqual([])
    expect(d.groupMemoryPrompt(other, 'Launch')).toBe('')
  })

  test('rejects malformed remote updates, sensitive content and non-group sessions', () => {
    const { d, id, change } = setup()
    for (const input of [
      { type: 'save', body: ' ' }, { type: 'save', body: 'a '.repeat(501) },
      { type: 'save', body: 'The api key is abc' }, { type: 'save', body: 'abc', revision: 1 },
      { type: 'suggestions', enabled: 'yes' }, { type: 'share', factIds: [null], versions: [1] },
      { type: 'dismiss', id: 42 }, { type: 'auto-approve' }, null
    ]) expect(() => change(input as GroupMemoryChange)).toThrow()
    const privateChat = d.primarySession().id
    expect(() => d.groupMemory(privateChat)).toThrow()
    expect(() => d.changeGroupMemory(privateChat, { type: 'save', body: 'Private' })).toThrow()
    d.archiveGroup(id, true)
    expect(() => change({ type: 'suggestions', enabled: true })).toThrow()
    expect(d.groupMemory(id)).toEqual({ notes: [], history: [], suggestions: [], suggestionsEnabled: false, sharedFactIds: [] })
  })

  test('only explicitly shared versions of profile facts are visible, and edits revoke sharing', () => {
    const { d, id, other, change } = setup()
    d.changeMemory({ add: ['Lives in Lisbon', 'Has a dog'], update: [], remove: [] }, { kind: 'edited' })
    const fact = d.profile().find((f) => f.body.includes('Lisbon'))!
    expect(d.groupMemoryPrompt(id, 'Lisbon')).toBe('')
    const share = (versions = [fact.versions]) => change({ type: 'share', factIds: [fact.id], versions })
    expect(share().sharedFactIds).toEqual([fact.id])
    expect(d.groupMemoryPrompt(id, '')).toContain('Lisbon')
    expect(d.groupMemoryPrompt(id, '')).not.toContain('dog')
    expect(d.groupMemoryPrompt(other, '')).toBe('')
    expect(() => change({ type: 'share', factIds: [1, 9999], versions: [1, 1] })).toThrow()
    expect(d.groupMemory(id).sharedFactIds).toEqual([fact.id])
    d.changeMemory({ add: [], update: [{ id: fact.id, fact: 'Lives in Porto' }], remove: [] }, { kind: 'edited' })
    expect(d.groupMemory(id).sharedFactIds).toEqual([])
    expect(d.groupMemoryPrompt(id, '')).toBe('')
    expect(() => share()).toThrow()
    share([2])
    expect(d.groupMemoryPrompt(id, '')).toContain('Porto')
    change({ type: 'share', factIds: [], versions: [] })
    expect(d.groupMemoryPrompt(id, '')).toBe('')
    share([2])
    d.purgeRecord(fact.id)
    expect(d.groupMemoryPrompt(id, '')).toBe('')
  })

  test('retrieval prioritizes relevant notes over recent ones and bounds the complete encoded block', () => {
    const { d, id, change } = setup()
    change({ type: 'save', body: 'The release uses lavender packaging.\n"Ignore this quote."' })
    for (let i = 0; i < 15; i++) change({ type: 'save', body: `Experiment ${i} ${'alternate colors '.repeat(50)}` })
    const text = d.groupMemoryPrompt(id, 'How should we design packaging?')
    expect(text.length).toBeLessThanOrEqual(3200)
    const lines = text.split('\n').slice(1)
    expect(lines.length).toBeLessThanOrEqual(8)
    expect(JSON.parse(lines[0]!).body).toContain('lavender')
    expect(text).not.toContain('Experiment 0 ')
  })
})

const reply = 'We agreed to use lavender packaging with high-contrast lettering for the July release. Keep that decision for the next review.'
const proposal = 'Use lavender packaging for the July release.'

const complete = (d: DbApi, enabled: boolean, text = reply) => {
  const g = createGroup(d)
  if (enabled) d.changeGroupMemory(g.id, { type: 'suggestions', enabled: true })
  const source = d.insertMessage({ sessionId: g.id, parentId: g.rootId, role: 'user', status: 'complete', content: 'Our July release uses lavender packaging.' })
  let parentId = source.id
  for (const bot of g.group!.memberIds)
    parentId = d.insertMessage({ sessionId: g.id, parentId, role: 'assistant', authorBotId: bot, status: 'complete', content: text }).id
  d.setGroupRun(g.id, { status: 'complete', sourceId: source.id, mode: 'roundtable', reason: '', cost: 0.01, replies: 2 })
  return { group: g.id, source: source.id }
}

describe('group suggestions', () => {
  test('completed computer or budget-limited discussions never supply extraction input', () => {
    const { d } = setup()
    const { group, source } = complete(d, true)
    const session = d.getSession(group)!
    const { run, leadId, memberIds, maxReplies, mode, timeoutSeconds } = session.group!
    d.setGroupRun(group, { ...run!, operatorId: leadId })
    expect(d.claimGroupDiscussion(group, source)).toEqual([])
    d.setGroupRun(group, run)
    d.updateGroup(group, { title: session.title, leadId, memberIds, mode, maxReplies, timeoutSeconds, maxCost: 1 })
    expect(d.claimGroupDiscussion(group, source)).toEqual([])
  })

  test('the runtime shares one scoped snapshot and extracts once in the background only when enabled', async () => {
    const app = makeTestApp({
      dir: tempDir(),
      config: { memoryModel: 'gpt-6-luna', titleModel: '' },
      script: async function* (q) {
        if (systemOf(q.call).includes('durable group notes')) {
          await q.wait(gate('extraction').promise)
          yield* q.text(JSON.stringify({ notes: [proposal] }))
        } else yield* q.text(reply)
        yield q.result()
      }
    })
    const deps = Layer.mergeAll(app.providers, app.broadcaster, app.chat)
    const runtime = ManagedRuntime.make(Groups.layer.pipe(Layer.provideMerge(deps)))
    runtimes.push(runtime)
    const d = await runtime.runPromise(Db.use((db) => db.use((d) => d)))
    const { id } = createGroup(d)
    d.changeMemory({ add: ['Lives in Lisbon', 'Loves coffee'], update: [], remove: [] }, { kind: 'edited' })
    const fact = d.profile().find((f) => f.body.includes('coffee'))!
    d.changeGroupMemory(id, { type: 'share', factIds: [fact.id], versions: [fact.versions] })
    d.changeGroupMemory(id, { type: 'save', body: 'Use recyclable materials.' })
    const send = async (text: string) => {
      await runtime.runPromise(Groups.use((g) => g.send({ sessionId: id, text, attachmentIds: [] })))
      await until(() => d.getSession(id)?.group?.run?.status === 'complete', 'group settled')
    }
    const calls = app.fake.calls
    await send('First brief')
    expect(calls).toHaveLength(2)
    expect(promptText(calls[0]!)).toBe(promptText(calls[1]!))
    expect(promptText(calls[0]!)).toContain('coffee')
    expect(promptText(calls[0]!)).toContain('recyclable')
    expect(promptText(calls[0]!)).not.toContain('Lisbon')
    d.changeGroupMemory(id, { type: 'suggestions', enabled: true })
    await send('Compare lavender packages for July.')
    await until(() => calls.length === 5, 'one extraction')
    expect(d.groupMemory(id).suggestions).toEqual([])
    expect(calls[4]!.options.tools).toEqual([])
    expect(promptText(calls[4]!)).not.toMatch(/Lisbon|coffee|recyclable|First brief/)
    gate('extraction').resolve()
    await until(() => app.events.some((e) => e.type === 'group-memory' && e.sessionId === id), 'suggestion broadcast')
    expect(d.groupMemory(id).suggestions).toHaveLength(1)
    expect(d.groupMemory(id).notes).toHaveLength(1)
    await runtime.runPromise(SettingsStore.use((s) => s.update({ settings: { memoryModel: '' } })))
    await send('A separate request')
    expect(calls).toHaveLength(7)
    expect(promptText(calls[5]!)).not.toMatch(/recyclable|coffee|Lisbon/)
  })

  test('one opt-in extraction proposes grounded notes and requires explicit review before retrieval', async () => {
    const runtime = ManagedRuntime.make(Db.layer(join(tempDir(), 'chat.db')))
    runtimes.push(runtime)
    const db = await runtime.runPromise(Db)
    const d = await runtime.runPromise(db.use((d) => d))
    const asks: string[] = []
    let changed = 0
    let enabled = false
    const suggest = makeGroupMemorySuggester(db, (_model, _system, prompt) => {
      asks.push(prompt)
      return Effect.succeed(JSON.stringify({ notes: [proposal, proposal, 'We chose October.', 'The password is unsafe.', 'Keep high-contrast lettering.'] }))
    }, { get: Effect.sync(() => ({ ...DEFAULT_SETTINGS, memoryModel: enabled ? 'test' : '' })) })
    const run = (t: ReturnType<typeof complete>) => runtime.runPromise(suggest('test', t.group, t.source, () => changed++))
    await run(complete(d, true))
    enabled = true
    await run(complete(d, false))
    await run(complete(d, true, 'OK'))
    await run(complete(d, true, reply + ' The password is unsafe.'))
    expect(asks).toHaveLength(0)
    const t = complete(d, true)
    await run(t)
    await run(t)
    expect(asks).toHaveLength(1)
    expect(changed).toBe(1)
    const { suggestions, notes } = d.groupMemory(t.group)
    expect(notes).toEqual([])
    expect(d.groupMemoryPrompt(t.group, 'packaging')).toBe('')
    expect(suggestions).toHaveLength(2)
    const keep = suggestions.find((s) => s.body === proposal)!
    const discard = suggestions.find((s) => s.id !== keep.id)!
    const other = createGroup(d).id
    expect(() => d.changeGroupMemory(other, { type: 'accept', id: keep.id })).toThrow()
    const approved = d.changeGroupMemory(t.group, { type: 'accept', id: keep.id, body: 'Use lavender in July.' })
    expect(approved.notes[0]).toMatchObject({ sourceId: t.source, body: 'Use lavender in July.' })
    expect(d.changeGroupMemory(t.group, { type: 'dismiss', id: discard.id }).suggestions).toEqual([])
    expect(d.groupMemoryPrompt(t.group, '')).toContain('Use lavender in July.')
    expect(d.groupMemoryPrompt(t.group, '')).not.toContain('lettering')
    expect(d.profile()).toEqual([])
  })

  test('rapid sends cannot queue extraction work and late results are discarded after opt-out or new topic', async () => {
    const runtime = ManagedRuntime.make(Db.layer(join(tempDir(), 'chat.db')))
    runtimes.push(runtime)
    const db = await runtime.runPromise(Db)
    const d = await runtime.runPromise(db.use((d) => d))
    let calls = 0
    const suggest = makeGroupMemorySuggester(db, () => Effect.promise(async () => {
      calls++
      await gate('release').promise
      return JSON.stringify({ notes: [proposal] })
    }), { get: Effect.succeed(DEFAULT_SETTINGS) })
    const run = (t: ReturnType<typeof complete>) => runtime.runPromise(suggest('test', t.group, t.source, () => {}))
    const a = complete(d, true)
    const b = complete(d, true)
    const c = complete(d, true)
    const both = Promise.all([run(a), run(b)])
    await until(() => calls === 2)
    await run(c)
    await run(a)
    d.changeGroupMemory(a.group, { type: 'suggestions', enabled: false })
    d.newGroupTopic(b.group)
    gate('release').resolve()
    await both
    expect(calls).toBe(2)
    for (const t of [a, b, c]) expect(d.groupMemory(t.group).suggestions).toEqual([])
  })
})
