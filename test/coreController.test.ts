import { coreFeed } from '../src/main/core/feed'
import type { CoreEvent } from '../src/shared/core'
import { describe, expect, test } from 'bun:test'
import { createCoreController } from '../src/main/core/controller'
import type { CoreAttempt } from '../src/main/core/contracts'
import type { CoreCommand, CoreReceipt, CoreSnapshot } from '../src/shared/core'

type Input<T = CoreCommand> = T extends unknown ? Omit<T, 'version' | 'commandId'> : never
const turn = () => new Promise<void>((resolve) => setImmediate(resolve))

// Each attempt stays alive until the test explicitly releases its cleanup.
function fixture(publish: (snapshot: CoreSnapshot) => void = () => {}) {
  const attempts: CoreAttempt[] = []
  const releases: Array<(error?: Error) => void> = []
  const controller = createCoreController({
    execute: (attempt) => {
      attempts.push(attempt)
      return new Promise<void>((resolve, reject) => releases.push(error => error ? reject(error) : resolve()))
    },
    publish
  })
  let id = 0
  const command = (input: Input) =>
    controller.command({ ...input, version: 1, commandId: `command-${++id}` })
  const settle = async (index: number, error?: Error) => {
    releases[index]!(error)
    await turn()
  }
  const run = (sessionId: string) => controller.snapshot().runs.find((item) => item.sessionId === sessionId)!
  return { controller, command, attempts, settle, run }
}

describe('Core steering and Stop races', () => {
  test('correction fences old callbacks and waits for cleanup before rerunning with all context', async () => {
    const f = fixture()
    const start = f.command({ kind: 'start', mode: 'desktop', text: 'Fill the form', attachmentIds: ['point-1'] })
    expect(start.status).toBe('accepted')
    const sessionId = start.sessionId!
    const first = f.attempts[0]!
    first.textDelta('old answer')
    const correction = f.command({ kind: 'correct', sessionId, expectedRevision: first.revision, text: 'Use Lyon' })
    expect(correction.status).toBe('accepted')
    expect(first.signal.aborted).toBe(true)
    expect(f.command({ kind: 'correct', sessionId, expectedRevision: first.revision, text: 'stale' }).status).toBe('conflict')
    await turn()
    expect(f.attempts).toHaveLength(1)
    expect(f.command({ kind: 'start', mode: 'desktop', text: 'Another task' }).status).toBe('denied')
    const before = f.run(sessionId)
    first.textDelta(' stale')
    first.activity('stale activity')
    first.stop()
    expect(f.run(sessionId)).toEqual(before)
    await f.settle(0, new Error('Old executor rejected on abort'))
    const second = f.attempts[1]!
    expect(second.sessionId).toBe(sessionId)
    expect(second.turnId).toBe(first.turnId)
    expect(second.revision).toBe(correction.revision!)
    expect(second.text).toBe('Fill the form')
    expect(second.attachmentIds).toEqual(['point-1'])
    expect(second.corrections).toEqual(['Use Lyon'])
    expect(second.signal).not.toBe(first.signal)
    expect(second.signal.aborted).toBe(false)
    expect(f.run(sessionId).answer).toBe('')
    expect(f.run(sessionId).error).toBeNull()
    const secondProjection = f.run(sessionId)
    first.stop()
    first.activity('late activity')
    first.textDelta('late text')
    expect(second.signal.aborted).toBe(false)
    expect(f.run(sessionId)).toEqual(secondProjection)
    const correction2 = f.command({ kind: 'correct', sessionId, expectedRevision: second.revision, text: 'Leave notes empty' })
    expect(correction2.status).toBe('accepted')
    expect(second.signal.aborted).toBe(true)
    await f.settle(1)
    const third = f.attempts[2]!
    expect(third.corrections).toEqual(['Use Lyon', 'Leave notes empty'])
    expect(third.text).toBe('Fill the form')
    expect(third.attachmentIds).toEqual(['point-1'])
    expect(third.signal).not.toBe(second.signal)
    await f.settle(2)
    f.controller.dispose()
  })

  test('Stop during correction cancels the rerun and holds the desktop until cleanup', async () => {
    const f = fixture()
    const start = f.command({ kind: 'start', mode: 'desktop', text: 'Edit' })
    const first = f.attempts[0]!
    const sessionId = start.sessionId!
    expect(f.command({ kind: 'correct', sessionId, expectedRevision: first.revision, text: 'Change it' }).status).toBe('accepted')
    expect(f.command({ kind: 'stop', sessionId }).status).toBe('accepted')
    expect(f.run(sessionId).status).toBe('stopping')
    expect(f.command({ kind: 'stop', sessionId }).status).toBe('accepted')
    expect(f.command({ kind: 'correct', sessionId, expectedRevision: 2, text: 'Too late' }).status).toBe('denied')
    expect(first.signal.aborted).toBe(true)
    expect(f.command({ kind: 'start', mode: 'desktop', text: 'Too soon' }).status).toBe('denied')
    await f.settle(0, new Error('Stopped'))
    expect(f.attempts).toHaveLength(1)
    expect(f.run(sessionId).status).toBe('stopped')
    expect(f.command({ kind: 'stop', sessionId }).status).toBe('accepted')
    expect(f.command({ kind: 'correct', sessionId, expectedRevision: 2, text: 'Still too late' }).status).toBe('denied')
    expect(f.command({ kind: 'start', mode: 'desktop', text: 'After cleanup' }).status).toBe('accepted')
    expect(f.attempts[1]).toBeDefined()
    await f.settle(1)
    f.controller.dispose()
  })

  test('stopDesktop leaves chat and background running with isolated streams', async () => {
    const f = fixture()
    const desktop = f.command({ kind: 'start', mode: 'desktop', text: 'Desktop' })
    const chat = f.command({ kind: 'start', mode: 'chat', text: 'Question' })
    const background = f.command({ kind: 'start', mode: 'background', text: 'Report' })
    const d = f.attempts[0]!
    const c = f.attempts[1]!
    const b = f.attempts[2]!
    expect(new Set(f.attempts.flatMap(a => [a.turnId, a.sessionId])).size).toBe(6)
    expect(f.command({ kind: 'correct', sessionId: c.sessionId, expectedRevision: 1, text: 'Wrong mode' }).status).toBe('denied')
    expect(f.command({ kind: 'stop', sessionId: d.turnId }).status).toBe('denied')
    expect(d.signal.aborted).toBe(false)
    c.textDelta('chat ')
    b.textDelta('report ')
    f.controller.stopDesktop()
    expect(d.signal.aborted).toBe(true)
    expect(c.signal.aborted).toBe(false)
    expect(b.signal.aborted).toBe(false)
    d.textDelta('late desktop')
    c.textDelta('answer')
    b.textDelta('result')
    expect(f.run(chat.sessionId!).answer).toBe('chat answer')
    expect(f.run(background.sessionId!).answer).toBe('report result')
    expect(f.run(desktop.sessionId!).answer).not.toContain('late desktop')
    await f.settle(0)
    await f.settle(1)
    await f.settle(2)
    f.controller.dispose()
  })
})

describe('Core admission and lifecycle', () => {
  test('retries preserve the original decision and never consume Point twice', async () => {
    const checked: string[] = []
    const attempts: CoreAttempt[] = []
    const core = createCoreController({
      canStart(input) {
        checked.push(input.commandId)
        return input.attachmentIds?.[0] === 'valid' ? null : 'Expired Point'
      },
      execute: async a => { attempts.push(a) },
      publish: () => {}
    })
    const start = { version: 1, commandId: 'edit', kind: 'start', mode: 'desktop', text: 'Edit', attachmentIds: ['valid'] } satisfies CoreCommand
    const admitted = core.command(start)
    const sessionId = admitted.sessionId!
    admitted.sessionId = 'tampered'
    await turn()
    const snapshot = core.snapshot()
    const { text, ...rest } = start
    expect(core.command({ text, ...rest })).toEqual({ commandId: 'edit', status: 'duplicate', sessionId, revision: 1 })
    expect(core.command({ ...start, attachmentIds: ['other'] }).status).toBe('conflict')
    const invalid = { ...start, commandId: 'invalid', attachmentIds: ['expired'] }
    const denied = core.command(invalid)
    expect(denied).toEqual({ commandId: 'invalid', status: 'denied', reason: 'Expired Point' })
    expect(core.command(invalid)).toEqual(denied)
    expect(core.command({ ...start, commandId: 'invalid' }).status).toBe('conflict')
    expect(core.command({ ...start, mode: 'chat', commandId: 'bad-mode' }).status).toBe('denied')
    expect(checked).toEqual(['edit', 'invalid'])
    expect(attempts).toHaveLength(1)
    expect(core.snapshot()).toEqual(snapshot)
  })

  test('a failed or reentrant admission check cannot grant a second desktop slot', async () => {
    const start = { version: 1, commandId: 'edit', kind: 'start', mode: 'desktop', text: 'Edit' } satisfies CoreCommand
    const attempts: CoreAttempt[] = []
    let nested: CoreReceipt | undefined
    const core = createCoreController({
      canStart(input) {
        if (input.commandId === 'expired') throw new Error('Unavailable')
        if (input.commandId === 'edit') nested = core.command({ ...start, commandId: 'nested' })
        return null
      },
      execute: async attempt => { attempts.push(attempt) },
      publish: () => {}
    })
    expect(core.command({ ...start, commandId: 'expired' }).status).toBe('denied')
    expect(core.command(start).status).toBe('accepted')
    expect(nested?.status).toBe('denied')
    await turn()
    expect(attempts).toHaveLength(1)
  })

  test('reentrant retries and rapid corrections produce one new invocation with the latest revision', async () => {
    const f = fixture()
    const marks = ['point']
    const sessionId = f.command({ kind: 'start', mode: 'desktop', text: 'Edit', attachmentIds: marks }).sessionId!
    marks[0] = 'other'
    const correction = { version: 1, commandId: 'change', kind: 'correct', sessionId, expectedRevision: 1, text: 'Lyon' } satisfies CoreCommand
    let retry: CoreReceipt | undefined
    f.attempts[0]!.signal.addEventListener('abort', () => { retry = f.controller.command(correction) })
    expect(f.controller.command(correction).revision).toBe(2)
    expect(retry).toEqual({ commandId: 'change', status: 'duplicate', revision: 2, sessionId })
    expect(f.controller.command({ ...correction, text: 'Different' }).status).toBe('conflict')
    const stale = f.command({ kind: 'correct', sessionId, expectedRevision: 1, text: 'Late' })
    expect(stale).toMatchObject({ status: 'conflict', revision: 2, sessionId })
    expect(f.command({ kind: 'correct', sessionId, expectedRevision: 2, text: 'No notes' }).revision).toBe(3)
    expect(f.run(sessionId)).toMatchObject({ correction: 'No notes', status: 'correcting', revision: 3 })
    await f.settle(0)
    expect(f.attempts).toHaveLength(2)
    expect(f.attempts[1]).toMatchObject({ revision: 3, attachmentIds: ['point'], corrections: ['Lyon', 'No notes'] })
    await f.settle(1)
  })

  test('saturation is scoped by mode and an aborted attempt occupies its slot until cleanup', async () => {
    const f = fixture()
    for (const mode of ['background', 'chat'] as const) {
      for (let i = 0; i < 4; i++) expect(f.command({ kind: 'start', mode, text: 'Task' }).status).toBe('accepted')
      expect(f.command({ kind: 'start', mode, text: 'Excess' }).status).toBe('denied')
    }
    expect(f.command({ kind: 'start', mode: 'desktop', text: 'Edit' }).status).toBe('accepted')
    const background = f.attempts[0]!
    background.stop()
    expect(background.signal.aborted).toBe(true)
    expect(f.attempts.slice(1).every(a => !a.signal.aborted)).toBe(true)
    const next = { kind: 'start', mode: 'background', text: 'Next' } as const
    expect(f.command(next).status).toBe('denied')
    await f.settle(0)
    expect(f.command(next).status).toBe('accepted')
    f.controller.dispose()
    expect(f.attempts.every(a => a.signal.aborted)).toBe(true)
    expect(f.command(next).status).toBe('denied')
    expect(f.controller.snapshot().enabled).toBe(false)
  })

  test('snapshots are isolated, ordered and final after error or completion', async () => {
    const events: CoreSnapshot[] = []
    const f = fixture(s => events.push(s))
    const sessionId = f.command({ kind: 'start', mode: 'desktop', text: 'Edit' }).sessionId!
    const a = f.attempts[0]!
    a.activity('Editing')
    a.textDelta('Partial')
    expect(events[0]!.runs[0]!.answer).toBe('')
    events[1]!.runs[0]!.text = 'tampered'
    f.controller.snapshot().runs[0]!.answer = 'tampered'
    await f.settle(0, new Error('Offline'))
    expect(f.run(sessionId)).toMatchObject({ text: 'Edit', answer: 'Partial', status: 'error', error: 'Offline', activity: null })
    expect(f.command({ kind: 'start', mode: 'desktop', text: 'New edit' }).status).toBe('accepted')
    f.attempts[1]!.report!({ state: 'verified', observations: 1, verified: 1, unverified: 0, failed: 0, skipped: 0, blocked: 0 })
    await f.settle(1)
    const last = f.controller.snapshot()
    expect(last.runs[1]!.status).toBe('complete')
    expect(last.runs[1]!.outcome?.verified).toBe(1)
    for (const attempt of f.attempts) {
      attempt.textDelta('late')
      attempt.activity('late')
      attempt.stop()
    }
    expect(events.map(s => s.seq)).toEqual([1, 2, 3, 4, 5, 6])
    expect(events.at(-1)).toEqual(last)
    expect(f.controller.snapshot()).toEqual(last)
  })

  test('bounded history and receipt pressure never evict a live desktop or replay its start', async () => {
    const f = fixture()
    const start = { version: 1, commandId: 'long', kind: 'start', mode: 'desktop', text: 'Edit' } satisfies CoreCommand
    const { sessionId } = f.controller.command(start)
    f.attempts[0]!.textDelta('x'.repeat(100_000))
    expect(f.run(sessionId!).answer.endsWith('[truncated]')).toBe(true)
    for (let i = 1; i <= 40; i++) {
      f.command({ kind: 'start', mode: 'chat', text: String(i) })
      await f.settle(i)
    }
    const { runs } = f.controller.snapshot()
    expect(runs).toHaveLength(32)
    expect(runs[0]!.sessionId).toBe(sessionId!)
    expect(runs[1]!.text).toBe('10')
    for (let i = 0; i < 2100; i++) f.command({ kind: 'stop', sessionId: 'unknown' })
    expect(f.controller.command(start).status).toBe('duplicate')
    expect(f.controller.command({ ...start, text: 'Different' }).status).toBe('conflict')
    expect(f.command({ kind: 'stop', sessionId: sessionId! }).status).toBe('accepted')
    await f.settle(0)
  })

  test('disposing during cleanup prevents further events and restarts', async () => {
    const events: CoreSnapshot[] = []
    const f = fixture(s => events.push(s))
    const { sessionId } = f.command({ kind: 'start', mode: 'desktop', text: 'Edit' })
    f.command({ kind: 'correct', sessionId: sessionId!, expectedRevision: 1, text: 'Lyon' })
    f.controller.dispose()
    f.controller.dispose()
    f.attempts[0]!.textDelta('late')
    await f.settle(0)
    expect(events).toHaveLength(2)
    expect(f.attempts).toHaveLength(1)
  })
})

test('eight long streams coalesce into ordered increments, Stop and correction supersede queued text', () => {
  const events: CoreEvent[] = []
  const attempts: CoreAttempt[] = []
  let published = 0
  const feed = coreFeed((): CoreSnapshot => core.snapshot(), e => events.push(e))
  const core = createCoreController({
    execute: a => { attempts.push(a); return new Promise<void>(() => {}) },
    publish: () => { published++; feed.refresh() },
    stream: feed.stream
  })
  for (let i = 0; i < 9; i++) core.command({
    version: 1, commandId: String(i), kind: 'start', mode: i === 0 ? 'desktop' : i <= 4 ? 'chat' : 'background', text: 'Task'
  })
  feed.flush()
  const before = events[0]!.seq
  for (let i = 0; i < 8000; i++) for (const a of attempts.slice(1)) a.textDelta('12345678')
  feed.flush()
  expect(published).toBe(9)
  expect(events).toHaveLength(2)
  expect(events[1]).toEqual({ seq: before + 64000, from: before,
    append: attempts.slice(1).map(a => [a.sessionId, '12345678'.repeat(8000)]) })
  const edit = attempts[0]!
  edit.textDelta('stale')
  core.command({ version: 1, commandId: 'correct', kind: 'correct', sessionId: edit.sessionId, expectedRevision: 1, text: 'Change' })
  core.stopDesktop()
  expect(edit.signal.aborted).toBe(true)
  expect(events).toHaveLength(2)
  feed.flush()
  expect(events[2]).toEqual(core.snapshot())
  expect(core.snapshot().runs[0]).toMatchObject({ answer: '', status: 'stopping' })
  expect(attempts.slice(1).every(a => !a.signal.aborted)).toBe(true)
  core.dispose()
  feed.dispose()
})
