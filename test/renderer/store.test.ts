import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import './svelteModules'
import { turnEvent } from '../../src/main/turnEvent'
import { thread, job } from './fixtures'
import type { Bot, Job, ListedSession, Message, PathNode, SessionView } from '../../src/shared/types'
import type { McpServerView } from '../../src/shared/mcp'
import type { DemonstrationAction, DemonstrationStatus } from '../../src/shared/skills'

type Handler = (...args: any[]) => unknown
/** What each call of the fake main process does, by 'namespace.method'; anything else resolves to undefined. */
const handlers = new Map<string, Handler>()
const calls: string[] = []
const fakeApi = new Proxy(
  {},
  {
    get: (_, ns) =>
      new Proxy(
        {},
        {
          get: (_, fn) => {
            const name = `${String(ns)}.${String(fn)}`
            if (name === 'remote.here') return handlers.get(name)?.() ?? false
            return (...args: unknown[]) => {
              calls.push(name)
              const h = handlers.get(name)
              return h ? h(...args) : Promise.resolve(undefined)
            }
          }
        }
      )
  }
)

const saved = { window: (globalThis as any).window, localStorage: (globalThis as any).localStorage }
// Dynamic path keeps DOM types and Svelte runes out of the Node typecheck.
const storeModule = '../../src/renderer/src/lib/store.svelte'
let app: Store

interface Store {
  recording: { sessionId: string | null; fromMessageId: string | null } | null
  recordingProgress: { ready: boolean; busy: boolean; replies: number; actions: number }
  skillDraft: { steps: string; groupId?: string } | null
  startRecording(): void
  finishRecording(): Promise<void>
  demonstration: DemonstrationStatus | null
  demonstrating: boolean
  canDemonstrate: boolean
  reviewingDemonstration: boolean
  demonstrate(action: DemonstrationAction): Promise<void>
  closeSkillReview(): void
  toasts: { kind: string; text: string }[]
  sessions: ListedSession[]
  jobs: Job[]
  bots: Bot[]
  view: SessionView | null
  timeline: PathNode[]
  emptyChat: boolean
  outbox: unknown[]
  pending: { text: string }[]
  opening: string | null
  selectedBotId: string | undefined
  presence: Record<string, string>
  changingBot: boolean
  openBot(bot: Bot): Promise<void>
  shownId: string | null
  streaming: boolean
  stoppingHere: boolean
  stopping: Set<string>
  retrying: Map<string, number>
  drafts: Map<string, unknown>
  computerWait: unknown
  loadComputer(): Promise<void>
  computerModes: Map<string, string>
  computerOwners: Map<string, string>
  computerDoing: Map<string, unknown>
  stopShortcut: string | null
  mcpServers: McpServerView[]
  schedules: { id: string }[]
  settings: any
  chat: { model: string | null; effort: string | null }
  models: { id: string }[]
  refreshModels(reset?: boolean): Promise<void>
  primaryBot: Bot | undefined
  chatArtifacts: { identifier: string; versions: { messageId: string; block: { content: string } }[] }[]
  liveIds: Set<string>
  openPrimary(): Promise<void>
  reloadView(): Promise<void>
  switchBranch(id: string): Promise<void>
  setView(view: SessionView): void
  setDraft(key: string, text: string): void
  draftText(key: string): string
  rename(id: string, title: string): Promise<void>
  pin(id: string, on: boolean): Promise<void>
  setJobStatus(id: string, status: Job['status']): Promise<void>
  stopApproving(id: string): Promise<void>
  stopApprovingEverywhere(): Promise<void>
  approve(id: string, approved: boolean): Promise<void>
  setPinned(on: boolean): Promise<void>
  removeJob(id: string): Promise<void>
  cancelSchedule(id: string): Promise<void>
  send(text: string, attachments: unknown[]): Promise<boolean>
  open(id: string): Promise<void>
  regenerate(id: string): Promise<void>
  edit(id: string, text: string, attachmentIds: string[]): Promise<void>
  continueReply(id: string): Promise<void>
  stop(): Promise<void>
  updateBot(id: string, patch: Partial<Bot>): Promise<boolean>
  updateWorker(id: string, patch: { model?: string | null; effort?: string | null }): Promise<void>
  updateSession(patch: { model?: string; effort?: string }): Promise<void>
  changeMcp(f: () => Promise<McpServerView[]>, predict?: (s: McpServerView[]) => McpServerView[]): Promise<boolean>
  mcpWith(id: string, input: { enabled?: boolean }): (s: McpServerView[]) => McpServerView[]
  refreshSessions(): Promise<boolean>
  pruneDrafts(primaryId: string): void
  ownThreadOf(job: Job): ListedSession | null
  draftAttachments: { id: string }[]
  attachTo(key: string, files: { id: string }[]): void
  hasDraft(key: string): boolean
  parkAttachments(key: string): void
  unparkAttachments(key: string): void
  approveEverywhere(): Promise<void>
  onEvent(e: unknown): void
  promptSuggestion: { messageId: string; text: string } | null
  dismissSuggestion(): void
  mcpWithBot(id: string, botId: string, on: boolean): (s: McpServerView[]) => McpServerView[]
}

beforeAll(async () => {
  const kept = new Map<string, string>()
  ;(globalThis as any).localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) }
  ;(globalThis as any).window = { api: fakeApi }
  ;({ app } = await import(storeModule))
})

afterAll(() => {
  ;(globalThis as any).window = saved.window
  ;(globalThis as any).localStorage = saved.localStorage
})

const tick = () => Bun.sleep(0)
const fails = (message: string) => () => Promise.reject(new Error(message))

const message = (id: string, role: 'user' | 'assistant', over: Partial<Message> = {}): Message => ({
  id,
  sessionId: 'a',
  parentId: null,
  activeChildId: null,
  role,
  content: `${role} ${id}`,
  status: 'complete',
  lineCount: 1,
  model: null,
  error: null,
  createdAt: 0,
  attachments: [],
  usage: null,
  authorBotId: role === 'assistant' ? 'tomo' : null,
  post: null,
  ...over
})
const node = (m: Message): PathNode => ({ message: m, siblingIds: [m.id], siblingIndex: 0 })
const viewOf = (id: string, path: Message[] = [message('u1', 'user'), message('r1', 'assistant')]): SessionView => {
  const { state: _state, ...session } = thread(id)
  return { session, path: path.map((m) => node({ ...m, sessionId: id })) }
}
const bot = (over: Partial<Bot> = {}): Bot => ({
  id: 'tomo',
  name: 'Tomo',
  avatar: 'mascot',
  instructions: null,
  model: 'gpt-a',
  effort: null,
  modules: [],
  rules: {} as Bot['rules'],
  playbook: null,
  isPrimary: true,
  approvesForUser: null,
  createdAt: 0,
  updatedAt: 0,
  ...over
})

beforeEach(() => {
  handlers.clear()
  calls.length = 0
  app.toasts = []
  app.recording = null
  app.skillDraft = null
  app.demonstration = null
  app.reviewingDemonstration = false
  app.bots = [bot()]
  app.sessions = [thread('a'), thread('b'), thread('c')]
  app.jobs = [job('a'), job('b'), job('c')]
  app.view = null
  app.outbox = []
  app.opening = null
  app.computerWait = null
  app.mcpServers = []
  app.schedules = []
  app.stopping.clear()
  app.retrying.clear()
  app.drafts.clear()
  app.setView(viewOf('a'))
})

const errors = () => app.toasts.filter((t) => t.kind === 'error').map((t) => t.text)

describe('recording a chat skill', () => {
  test('empty and incomplete recordings stay open until a reply finishes', async () => {
    app.startRecording()
    const initial = viewOf('a').path.map((n) => n.message)
    const question = message('u2', 'user')
    const reply = message('r2', 'assistant')
    for (const next of [[], [question], [question, { ...reply, status: 'streaming' as const }], [question, { ...reply, status: 'stopped' as const }]]) {
      app.setView(viewOf('a', [...initial, ...next]))
      expect(app.recordingProgress.ready).toBe(false)
      await app.finishRecording()
      expect(app.recording).not.toBeNull()
    }
    expect(calls).not.toContain('skills.draft')
    app.setView(viewOf('a', [...initial, question, reply]))
    expect(app.recordingProgress).toMatchObject({ ready: true, replies: 1, actions: 0 })
    handlers.set('skills.draft', async () => ({ steps: '\u200b' }))
    await app.finishRecording()
    expect(app.skillDraft).toBeNull()
    expect(app.recording).not.toBeNull()
    handlers.set('skills.draft', async () => ({ steps: 'Open the calendar.' }))
    await app.finishRecording()
    expect(app.skillDraft?.steps).toBe('Open the calendar.')
    expect(app.recording).toBeNull()
  })

  test('starting mid-reply includes its request and keeps the original boundary on retry', async () => {
    const path = [...viewOf('a').path.map((n) => n.message), message('u2', 'user')]
    app.setView(viewOf('a', [...path, message('r2', 'assistant', { status: 'streaming' })]))
    app.startRecording()
    expect(app.recording?.fromMessageId).toBe('r1')
    expect(app.recordingProgress.busy).toBe(true)
    app.setView(viewOf('a', [...path, message('r2', 'assistant')]))
    app.startRecording()
    expect(app.recording?.fromMessageId).toBe('r1')
    handlers.set('skills.draft', fails('Drafting failed'))
    await app.finishRecording()
    expect(app.recordingProgress.ready).toBe(true)
    expect(app.recording?.fromMessageId).toBe('r1')
    app.setView(viewOf('a', [message('other', 'assistant')]))
    expect(app.recordingProgress.ready).toBe(false)
  })
})

describe('recording a desktop demonstration', () => {
  const idle: DemonstrationStatus = { phase: 'idle', count: 0, skipped: 0 }
  const recording: DemonstrationStatus = { ...idle, phase: 'recording' }

  test('cancelling consent keeps the chat recording and allows another attempt', async () => {
    app.startRecording()
    const chat = app.recording
    const consent = Promise.withResolvers<DemonstrationStatus>()
    handlers.set('skills.demonstrate', () => consent.promise)
    const starting = app.demonstrate('start')
    expect(app.canDemonstrate).toBe(false)
    await app.demonstrate('start')
    expect(calls.filter((name) => name === 'skills.demonstrate')).toHaveLength(1)
    consent.resolve(idle)
    await starting
    expect(app.demonstrating).toBe(false)
    expect(app.recording).toBe(chat)
    expect(app.canDemonstrate).toBe(true)
    handlers.set('skills.demonstrate', async () => recording)
    await app.demonstrate('start')
    expect(app.recording).toBeNull()
    expect(app.demonstration).toEqual(recording)
    app.startRecording()
    expect(app.recording).toBeNull()
  })

  test('a chat recording with a completed reply cannot be replaced by a demonstration', async () => {
    app.startRecording()
    app.setView(viewOf('a', [message('r1', 'assistant'), message('u2', 'user'), message('r2', 'assistant')]))
    expect(app.canDemonstrate).toBe(false)
    await app.demonstrate('start')
    expect(calls).not.toContain('skills.demonstrate')
    expect(app.recordingProgress.ready).toBe(true)
  })

  test.each(['recording', 'stopped'] as const)('review from %s works across chats without saving a skill', async (phase) => {
    const actions: DemonstrationAction[] = []
    const status: DemonstrationStatus = { phase, count: 1, skipped: 2 }
    const draft = { name: 'Calendar', when: 'Check dates', steps: 'Click Today.', botId: null, sourceSessionId: null }
    handlers.set('skills.demonstrate', async (action: DemonstrationAction) => {
      actions.push(action)
      if (action === 'start') return recording
      if (action === 'status') return status
      return { ...idle, draft }
    })
    await app.demonstrate('start')
    await app.demonstrate('review')
    expect(actions).toEqual(['start'])
    app.setView(viewOf('b'))
    await app.demonstrate('status')
    expect(app.demonstration).toEqual(status)
    expect(app.skillDraft).toBeNull()
    if (phase === 'stopped') await app.demonstrate('status')
    await app.demonstrate('review')
    expect(actions).toEqual(['start', 'status', 'review'])
    expect(app.demonstrating).toBe(false)
    expect(app.reviewingDemonstration).toBe(true)
    expect(app.skillDraft).toEqual(draft)
    expect(app.canDemonstrate).toBe(false)
    app.closeSkillReview()
    expect(app.reviewingDemonstration).toBe(false)
    expect(app.skillDraft).toBeNull()
    expect(app.canDemonstrate).toBe(true)
    expect(calls).not.toContain('skills.save')
    expect(calls).not.toContain('skills.draft')
  })

  test('a demonstration keeps the originating group even when reviewed in another chat', async () => {
    const group = viewOf('team')
    group.session.group = { archived: false, run: null, mode: 'direct', memberIds: ['tomo', 'other'],
      leadId: 'tomo', maxReplies: 5, timeoutSeconds: 60, maxCost: null }
    app.setView(group)
    const draft = { name: 'Calendar', when: 'Check dates', steps: 'Click Today.', botId: null, sourceSessionId: null }
    handlers.set('skills.demonstrate', async (action: DemonstrationAction) =>
      action === 'start' ? { ...recording, count: 1 } : { ...idle, draft })
    await app.demonstrate('start')
    app.setView(viewOf('b'))
    await app.demonstrate('review')
    expect(app.skillDraft).toEqual({ ...draft, groupId: 'team' })
  })

  test('discard wins over a slow status poll', async () => {
    const slow = Promise.withResolvers<DemonstrationStatus>()
    const actions: DemonstrationAction[] = []
    handlers.set('skills.demonstrate', async (action: DemonstrationAction) => {
      actions.push(action)
      if (action === 'start') return recording
      if (action === 'status') return slow.promise
      return idle
    })
    await app.demonstrate('start')
    const poll = app.demonstrate('status')
    await app.demonstrate('discard')
    expect(actions).toEqual(['start', 'status', 'discard'])
    expect(app.demonstration).toBeNull()
    slow.resolve({ ...recording, count: 1 })
    await poll
    expect(app.demonstrating).toBe(false)
    expect(app.skillDraft).toBeNull()
  })

  test('a remote client cannot request a desktop demonstration', async () => {
    handlers.set('remote.here', () => true)
    expect(app.canDemonstrate).toBe(false)
    await app.demonstrate('start')
    expect(calls).not.toContain('skills.demonstrate')
    expect(app.demonstrating).toBe(false)
  })
})

describe('renaming', () => {
  test('the new title shows on the thread, its job and the open chat before the call ends', async () => {
    const call = Promise.withResolvers()
    handlers.set('sessions.rename', () => call.promise)
    const done = app.rename('a', 'Groceries')
    expect(app.sessions.find((s) => s.id === 'a')!.title).toBe('Groceries')
    expect(app.jobs.find((j) => j.threadId === 'a')!.title).toBe('Groceries')
    expect(app.view!.session.title).toBe('Groceries')
    call.resolve(undefined)
    await done
    expect(app.view!.session.title).toBe('Groceries')
    expect(errors()).toEqual([])
  })

  test('a failed rename puts the old title back and says why', async () => {
    handlers.set('sessions.rename', fails('database is locked'))
    await app.rename('a', 'Groceries')
    expect(app.sessions.find((s) => s.id === 'a')!.title).toBe('Title a')
    expect(app.jobs.find((j) => j.threadId === 'a')!.title).toBe('Title a')
    expect(app.view!.session.title).toBe('Title a')
    expect(errors()).toEqual(['database is locked'])
  })

  test('two renames in a row: the first failing late leaves the second on show, then reloads', async () => {
    const first = Promise.withResolvers()
    const second = Promise.withResolvers()
    const pending = [first, second]
    handlers.set('sessions.rename', () => pending.shift()!.promise)
    handlers.set('sessions.list', async () => [thread('a', { title: 'Second' }), thread('b'), thread('c')])
    const one = app.rename('a', 'First')
    const two = app.rename('a', 'Second')
    second.resolve(undefined)
    await tick()
    first.reject(new Error('timed out'))
    await Promise.all([one, two])
    await tick()
    expect(app.sessions.find((s) => s.id === 'a')!.title).toBe('Second')
    expect(calls).toContain('sessions.list')
  })

  test("renaming a job's thread that isn't open shows on the job at once and rolls back on failure", async () => {
    handlers.set('sessions.rename', fails('nope'))
    const done = app.rename('b', 'Taxes')
    expect(app.jobs.find((j) => j.id === 'job-b')!.title).toBe('Taxes')
    await done
    expect(app.jobs.find((j) => j.id === 'job-b')!.title).toBe('Title b')
  })
})

describe('pinning, finishing and approvals', () => {
  test('pin shows at once and comes off again when the call fails', async () => {
    handlers.set('sessions.update', fails('read-only'))
    const done = app.pin('b', true)
    expect(app.sessions.find((s) => s.id === 'b')!.pinnedAt).toBeNumber()
    await done
    expect(app.sessions.find((s) => s.id === 'b')!.pinnedAt).toBeNull()
  })

  test('marking a job finished shows at once, and rolls back on failure', async () => {
    handlers.set('jobs.setStatus', fails('no'))
    const done = app.setJobStatus('job-b', 'done')
    expect(app.jobs.find((j) => j.id === 'job-b')!.status).toBe('done')
    await done
    expect(app.jobs.find((j) => j.id === 'job-b')!.status).toBe('open')
  })

  test('"Ask me instead" hides the approver strip at once, and it is back if the call fails', async () => {
    app.jobs.find((j) => j.id === 'job-a')!.approvesForUser = 'approve git pushes'
    handlers.set('jobs.stopApproving', fails('no'))
    const done = app.stopApproving('job-a')
    expect(app.jobs.find((j) => j.id === 'job-a')!.approvesForUser).toBeNull()
    await done
    expect(app.jobs.find((j) => j.id === 'job-a')!.approvesForUser).toBe('approve git pushes')
  })

  test('"Ask me instead" on the standing approval hides it at once, and it is back if the call fails', async () => {
    app.bots[0]!.approvesForUser = 'approve things for me'
    handlers.set('bots.stopApproving', fails('no'))
    const done = app.stopApprovingEverywhere()
    expect(app.primaryBot!.approvesForUser).toBeNull()
    await done
    expect(app.primaryBot!.approvesForUser).toBe('approve things for me')
  })

  test('a fresh snapshot restores a live computer job and clears ended jobs on resync', async () => {
    const running = { sessionId: 'a', messageId: 'r1', mode: 'teach', doing: { label: 'Step 2' } }
    const waiting = { kind: 'teach', id: 'wait', sessionId: 'a', messageId: 'r1' }
    handlers.set('computer.snapshot', async () => ({ runs: [running], waiting, hostMac: true, shortcutRegistered: true }))
    await app.loadComputer()
    expect(app.computerOwners.get('r1')).toBe('a')
    expect(app.computerModes.get('r1')).toBe('teach')
    expect(app.computerDoing.get('r1')).toEqual(running.doing)
    expect(app.computerWait).toEqual(waiting)
    expect(app.stopShortcut).toBe('⌃ ⌥ Esc')
    const pending = app.loadComputer()
    const fresh = { phase: 'planning', label: 'Planning the next step', quiet: true }
    app.onEvent({ type: 'computerDoing', messageId: 'r1', doing: fresh })
    app.onEvent({ type: 'computerMode', sessionId: 'a', messageId: 'r1', mode: 'do' })
    app.onEvent({ type: 'computer', waiting: null })
    await pending
    expect(app.computerModes.get('r1')).toBe('do')
    expect(app.computerDoing.get('r1')).toEqual(fresh)
    expect(app.computerWait).toBeNull()
    app.onEvent({ type: 'retrying', messageId: 'r1', attempt: 1 })
    handlers.set('computer.snapshot', async () => ({ runs: [], waiting: null, hostMac: false, shortcutRegistered: false }))
    app.onEvent({ type: 'resync' })
    expect(app.computerDoing.size + app.retrying.size).toBe(0)
    await tick()
    expect(app.computerOwners.size + app.computerModes.size + app.computerDoing.size).toBe(0)
    expect(app.computerWait).toBeNull()
    expect(app.stopShortcut).toBeNull()
  })

  test('answering a computer approval hides its card at once; a failed answer brings it back', async () => {
    const wait = { kind: 'approval' as const, id: 'w1', title: 'Click Buy', detail: '', sessionId: 'a', messageId: 'r1' }
    app.computerWait = wait
    handlers.set('computer.approve', fails('the reply ended'))
    const done = app.approve('w1', true)
    expect(app.computerWait).toBeNull()
    await done
    expect(app.computerWait).toEqual(wait)
  })

  test('the standing approval turns on at once, and off again if the call fails', async () => {
    handlers.set('bots.approve', fails('no'))
    const done = app.approveEverywhere()
    expect(app.primaryBot!.approvesForUser).toContain('Approve what my bots need')
    await done
    expect(app.primaryBot!.approvesForUser).toBeNull()
    expect(calls).not.toContain('bots.stopApproving')
  })

  test('the window pin flips at once and back on failure', async () => {
    app.settings = { settings: { alwaysOnTop: false } }
    handlers.set('settings.update', fails('no'))
    const done = app.setPinned(true)
    expect(app.settings!.settings.alwaysOnTop).toBe(true)
    await done
    expect(app.settings!.settings.alwaysOnTop).toBe(false)
  })
})

describe('deleting', () => {
  test('a job leaves the list at once; its draft is only thrown away once the delete went through', async () => {
    app.setDraft('b', 'half a thought')
    const call = Promise.withResolvers()
    handlers.set('jobs.remove', () => call.promise)
    const done = app.removeJob('job-b')
    expect(app.jobs.map((j) => j.id)).toEqual(['job-a', 'job-c'])
    expect(app.sessions.map((s) => s.id)).toEqual(['a', 'c'])
    expect(app.draftText('b')).toBe('half a thought')
    call.resolve(undefined)
    await done
    expect(app.draftText('b')).toBe('')
  })

  test('a failed delete puts the job back where it was and keeps its draft', async () => {
    app.setDraft('b', 'half a thought')
    handlers.set('jobs.remove', fails('busy'))
    await app.removeJob('job-b')
    expect(app.jobs.map((j) => j.id)).toEqual(['job-a', 'job-b', 'job-c'])
    expect(app.sessions.map((s) => s.id)).toEqual(['a', 'b', 'c'])
    expect(app.draftText('b')).toBe('half a thought')
    expect(calls).not.toContain('attachments.discard')
  })

  test('cancelling a schedule hides it at once and brings it back on failure', async () => {
    app.schedules = [{ id: 's1' }, { id: 's2' }]
    handlers.set('schedules.cancel', fails('no'))
    const done = app.cancelSchedule('s1')
    expect(app.schedules.map((s) => s.id)).toEqual(['s2'])
    await done
    expect(app.schedules.map((s) => s.id)).toEqual(['s1', 's2'])
  })
})

describe('sending', () => {
  test('a new worker thread streams into an open bot chat without changing its composer target', async () => {
    const direct = viewOf('direct', [])
    direct.session.jobId = null
    direct.session.botId = 'scout'
    app.setView(direct)
    expect(app.emptyChat).toBe(true)
    const task = message('task', 'user', { authorBotId: 'tomo', sessionId: 'worker' })
    const reply = message('work', 'assistant', { authorBotId: 'scout', sessionId: 'worker', status: 'streaming', lineCount: 0, content: '' })
    const activity = [task, reply].map((m) => ({ ...node(m), source: { title: 'Research', kind: 'job' as const } }))
    handlers.set('sessions.get', async () => ({ ...direct, activity }))
    handlers.set('chat.linesSince', async () => ({ lines: [], status: 'streaming' }))
    app.onEvent({ type: 'thread', sessionId: 'worker' })
    await tick()
    expect(app.emptyChat).toBe(false)
    expect(app.streaming).toBe(false)
    app.onEvent({ type: 'line', messageId: 'work', index: 0, text: 'Found it' })
    app.onEvent({ type: 'done', messageId: 'work', lines: 1, status: 'complete', error: null })
    expect(app.timeline.map((n) => n.message.content)).toEqual(['user task', 'Found it'])
    expect(app.timeline[1]?.message.status).toBe('complete')
    let sent
    handlers.set('chat.send', async (input) => { sent = input; return direct })
    await app.send('Private follow-up', [])
    expect(sent).toMatchObject({ sessionId: 'direct', parentId: 'direct-root' })
  })

  test('an incoming prompt and its first streamed line appear without a snapshot round trip', () => {
    const view = viewOf('a', [...app.view!.path.map(n => n.message),
      message('u2', 'user', { parentId: 'r1', activeChildId: 'r2' }),
      message('r2', 'assistant', { parentId: 'u2', status: 'streaming', lineCount: 0, content: '' })])
    const event = turnEvent(view)
    expect(event.turn?.nodes.map(n => n.message.id)).toEqual(['u2', 'r2'])
    app.onEvent(event)
    app.onEvent({ type: 'line', messageId: 'r2', index: 0, text: 'hello' })
    expect(app.view!.path.map(n => n.message.content)).toEqual(['user u1', 'assistant r1', 'user u2', 'hello'])
    expect(calls).not.toContain('sessions.get')
  })

  test('a burst starts one immediate read and coalesces further changes into one follow-up', async () => {
    const slow = Promise.withResolvers<SessionView>()
    handlers.set('sessions.get', () => slow.promise)
    for (let i = 0; i < 60; i++) app.onEvent({ type: 'thread', sessionId: 'a' })
    expect(calls.filter(c => c === 'sessions.get')).toHaveLength(1)
    handlers.set('sessions.get', async () => viewOf('a', [message('final', 'user')]))
    slow.resolve(viewOf('a'))
    await tick()
    expect(calls.filter(c => c === 'sessions.get')).toHaveLength(2)
    expect(app.view?.path.at(-1)?.message.id).toBe('final')
  })

  test('an interrupted navigation cannot consume a replayed change before opening its target', async () => {
    const slow = Promise.withResolvers<SessionView>()
    handlers.set('sessions.get', () => slow.promise)
    const opening = app.open('b')
    app.onEvent({ type: 'thread', sessionId: 'b' })
    handlers.set('sessions.get', async () => viewOf('b', [message('current', 'user')]))
    slow.resolve(viewOf('b'))
    await opening
    await tick()
    expect(app.view?.path.at(-1)?.message.id).toBe('current')
  })

  test('after replay a cached send result reconciles against the newer primary view', async () => {
    const primary = (...ids: string[]) => {
      const view = viewOf('p', ids.map(id => message(id, 'user')))
      view.session.kind = 'primary'
      return view
    }
    app.setView(primary())
    const pending = Promise.withResolvers<SessionView>()
    handlers.set('jobs.send', () => pending.promise)
    handlers.set('jobs.primary', async () => primary('phone', 'desk'))
    const sending = app.send('phone', [])
    app.onEvent(turnEvent(primary('phone', 'desk')))
    await tick()
    pending.resolve(primary('phone'))
    await sending
    await tick()
    expect(app.view?.path.map(n => n.message.id)).toEqual(['phone', 'desk'])
  })

  test('an unavailable primary never creates or deletes a fallback thread', async () => {
    app.view = null
    handlers.set('jobs.primary', fails('Offline'))
    expect(await app.send('hello', [])).toBe(false)
    expect(calls).not.toContain('sessions.create')
    expect(calls).not.toContain('sessions.remove')
  })

  test('a remote deletion closes the affected conversation', async () => {
    const primary = viewOf('p')
    primary.session.kind = 'primary'
    handlers.set('jobs.primary', async () => primary)
    app.onEvent({ type: 'removed', sessionIds: ['a'] })
    await tick()
    expect(app.view?.session.id).toBe('p')
  })

  test('a slow sidebar refresh never leaves the pending message beside the real one', async () => {
    const sidebar = Promise.withResolvers<ListedSession[]>()
    handlers.set('sessions.list', () => sidebar.promise)
    handlers.set('chat.send', async () => viewOf('a', [message('sent', 'user', { content: 'Hello' })]))
    const sending = app.send('Hello', [])
    await tick()
    expect(app.view!.path[0]!.message.id).toBe('sent')
    expect(app.pending).toEqual([])
    sidebar.resolve([thread('a')])
    await sending
    await tick()
  })

  test('a message in a job thread shows at once, with a reply starting, until the turn lands', async () => {
    const call = Promise.withResolvers<SessionView>()
    handlers.set('chat.send', () => call.promise)
    const sent = app.send('Hello there', [])
    expect(app.pending.map((p) => p.text)).toEqual(['Hello there'])
    const landed = viewOf('a', [message('u1', 'user'), message('r1', 'assistant'), message('u2', 'user', { content: 'Hello there' }), message('r2', 'assistant', { status: 'streaming', content: '', lineCount: 0 })])
    call.resolve(landed)
    expect(await sent).toBe(true)
    expect(app.pending).toEqual([])
    expect(app.view!.path.map((n) => n.message.id)).toEqual(['u1', 'r1', 'u2', 'r2'])
  })

  test('a send that fails takes the message off the page and returns false, so the composer gets it back', async () => {
    handlers.set('chat.send', fails('OpenAI key missing'))
    expect(await app.send('Hello there', [])).toBe(false)
    expect(app.pending).toEqual([])
    expect(errors()).toEqual(['OpenAI key missing'])
  })

  test('a message to Tomo shows at once in its conversation', async () => {
    const primary = viewOf('p')
    primary.session.kind = 'primary'
    app.setView(primary)
    const call = Promise.withResolvers<SessionView>()
    handlers.set('jobs.send', () => call.promise)
    const sent = app.send('Plan my week', [])
    expect(app.pending.map((p) => p.text)).toEqual(['Plan my week'])
    call.resolve(primary)
    await sent
    expect(app.pending).toEqual([])
  })

  test('a reply landing after the user opened another chat does not pull them back', async () => {
    const call = Promise.withResolvers<SessionView>()
    handlers.set('chat.send', () => call.promise)
    handlers.set('sessions.get', async (id: string) => viewOf(id))
    const sent = app.send('Hello', [])
    await app.open('b')
    call.resolve(viewOf('a'))
    await sent
    expect(app.view!.session.id).toBe('b')
  })
})

describe('opening chats', () => {
  test('a slow refresh and an older branch selection cannot replace the last branch picked', async () => {
    const refresh = Promise.withResolvers<SessionView>()
    const branch = Promise.withResolvers<SessionView>()
    handlers.set('sessions.get', () => refresh.promise)
    handlers.set('chat.switchBranch', async ({ messageId }) =>
      messageId === 'first' ? branch.promise : viewOf('a', [message(messageId, 'assistant')]))
    const loading = app.reloadView()
    const first = app.switchBranch('first')
    await app.switchBranch('second')
    branch.resolve(viewOf('a', [message('first', 'assistant')]))
    refresh.resolve(viewOf('a'))
    await Promise.all([first, loading])
    expect(app.view!.path[0]!.message.id).toBe('second')
  })

  test('picking the already visible primary cancels a slow open of another chat', async () => {
    const primary = viewOf('p')
    primary.session.kind = 'primary'
    app.setView(primary)
    const slow = Promise.withResolvers<SessionView>()
    handlers.set('sessions.get', () => slow.promise)
    handlers.set('jobs.primary', async () => primary)
    const pending = app.open('b')
    await app.openPrimary()
    slow.resolve(viewOf('b'))
    await pending
    expect(app.shownId).toBe('p')
    expect(app.view!.session.id).toBe('p')
  })

  test('the sidebar marks the chat being opened at once', async () => {
    const call = Promise.withResolvers<SessionView>()
    handlers.set('sessions.get', () => call.promise)
    const opened = app.open('b')
    expect(app.shownId).toBe('b')
    expect(app.view!.session.id).toBe('a')
    call.resolve(viewOf('b'))
    await opened
    expect(app.view!.session.id).toBe('b')
    expect(app.opening).toBeNull()
  })

  test('a bot waiting on a question shows its latest activity again once answered', () => {
    app.onEvent({ type: 'presence', presence: { a: 'working', b: 'idle' } })
    app.onEvent({ type: 'asks', asks: [{ botId: 'a', sessionId: 'unlisted', kind: 'choice' }] })
    expect(app.presence).toEqual({ a: 'waiting', b: 'idle' })
    app.onEvent({ type: 'presence', presence: { a: 'thinking', b: 'working' } })
    expect(app.presence.a).toBe('waiting')
    app.onEvent({ type: 'asks', asks: [] })
    expect(app.presence.a).toBe('thinking')
  })

  test('opening a new bot highlights it immediately and ignores a stale first response', async () => {
    const a = bot({ id: 'a', isPrimary: false })
    const b = bot({ id: 'b', isPrimary: false })
    app.bots = [bot(), a, b]
    app.sessions = [thread('direct-b', { botId: b.id, jobId: null })]
    const direct = (id: string) => {
      const view = viewOf('direct-' + id)
      view.session.botId = id
      view.session.jobId = null
      return view
    }
    const slow = Promise.withResolvers<SessionView>()
    handlers.set('bots.chat', (id: string) => id === a.id ? slow.promise : Promise.resolve(direct(id)))
    const first = app.openBot(a)
    expect(app.selectedBotId).toBe(a.id)
    expect(app.changingBot).toBe(true)
    await app.openBot(b)
    slow.resolve(direct(a.id))
    await first
    expect(app.view?.session.botId).toBe(b.id)
    expect(app.changingBot).toBe(false)
  })

  test('a slow first open does not win over a quicker second one', async () => {
    const slow = Promise.withResolvers<SessionView>()
    handlers.set('sessions.get', (id: string) => (id === 'b' ? slow.promise : Promise.resolve(viewOf(id))))
    const first = app.open('b')
    await app.open('c')
    slow.resolve(viewOf('b'))
    await first
    expect(app.view!.session.id).toBe('c')
    expect(app.shownId).toBe('c')
  })

  test('a failed open goes back to marking the chat that is open', async () => {
    handlers.set('sessions.get', fails('gone'))
    await app.open('b')
    expect(app.shownId).toBe('a')
  })
})

describe('turns', () => {
  test('regenerate shows a new reply starting at once; failure puts the old reply back', async () => {
    handlers.set('chat.regenerate', fails('rate limited'))
    const done = app.regenerate('r1')
    const now = app.view!.path.map((n) => n.message)
    expect(now[0]!.id).toBe('u1')
    expect(now[1]!.status).toBe('streaming')
    expect(now[1]!.content).toBe('')
    expect(app.streaming).toBe(true)
    await done
    expect(app.view!.path.map((n) => n.message.id)).toEqual(['u1', 'r1'])
    expect(app.streaming).toBe(false)
  })

  test('an edit shows the edited message and a reply starting at once', async () => {
    handlers.set('chat.edit', fails('no'))
    const done = app.edit('u1', 'Try this instead', [])
    const now = app.view!.path.map((n) => n.message)
    expect(now[0]!.content).toBe('Try this instead')
    expect(now[1]!.status).toBe('streaming')
    await done
    expect(app.view!.path.map((n) => n.message.content)).toEqual(['user u1', 'assistant r1'])
  })

  test('continue shows the paused reply running again at once', async () => {
    app.setView(viewOf('a', [message('u1', 'user'), message('r1', 'assistant', { status: 'paused' })]))
    handlers.set('chat.continue', fails('no'))
    const done = app.continueReply('r1')
    expect(app.view!.path[1]!.message.status).toBe('streaming')
    await done
    expect(app.view!.path[1]!.message.status).toBe('paused')
  })

  test('Stop shows as pressed at once, until the reply ends; a failed stop gives Stop back', async () => {
    app.setView(viewOf('a', [message('u1', 'user'), message('r1', 'assistant', { status: 'streaming' })]))
    handlers.set('chat.stop', fails('no'))
    const done = app.stop()
    expect(app.stoppingHere).toBe(true)
    await done
    expect(app.stoppingHere).toBe(false)
  })
})

describe('settings that show at once', () => {
  test("a bot's change shows at once and rolls back on failure", async () => {
    handlers.set('bots.update', fails('no'))
    const done = app.updateBot('tomo', { name: 'Kit', model: 'gpt-b' })
    expect(app.bots[0]!.name).toBe('Kit')
    expect(app.primaryBot!.model).toBe('gpt-b')
    expect(await done).toBe(false)
    expect(app.bots[0]!.name).toBe('Tomo')
  })

  test('a catalog response from the previous account cannot replace the active list', async () => {
    const initial = app.settings
    const slow = Promise.withResolvers<{ id: string }[]>()
    app.settings = { settings: { auth: 'login' }, chatgpt: { email: 'first' } }
    handlers.set('settings.models', () => slow.promise)
    const first = app.refreshModels(true)
    app.settings = { settings: { auth: 'apiKey' }, hasOpenAIKey: true }
    handlers.set('settings.models', async () => [{ id: 'new-model' }])
    await app.refreshModels(true)
    slow.resolve([{ id: 'previous-model' }])
    await first
    expect(app.models).toEqual([{ id: 'new-model' }])
    app.settings = initial
  })

  test('job details in a shared thread change only the selected worker', async () => {
    const edits: unknown[] = []
    handlers.set('sessions.update', async (...args) => edits.push(args))
    handlers.set('jobs.detail', async () => ({
      job: job('a'),
      bots: [{ botId: 'tomo', threadId: null }, { botId: 'scout', threadId: 'worker', worker: { model: null, effort: null, lastRun: null } }],
      schedules: [], notes: []
    }))
    app.setView(viewOf('a'))
    await tick()
    await app.updateWorker('worker', { model: 'gpt-b', effort: 'high' })
    await app.updateWorker('worker', { model: null, effort: null })
    await app.updateWorker('unrelated', { effort: 'max' })
    expect(edits).toEqual([['worker', { model: 'gpt-b', effort: 'high' }], ['worker', { model: null, effort: null }]])
    expect(app.chat.model).toBeNull()
    expect(app.primaryBot!.model).toBe('gpt-a')
  })

  test("a chat's model and effort show at once and roll back on failure", async () => {
    handlers.set('sessions.update', fails('no'))
    const done = app.updateSession({ model: 'gpt-b', effort: 'max' })
    expect(app.chat.model).toBe('gpt-b')
    expect(app.chat.effort).toBe('max')
    await done
    expect(app.chat.model).toBeNull()
    expect(app.chat.effort).toBeNull()
  })

  test('an MCP switch flips at once, and the list from the main process wins', async () => {
    const server = { id: 'm1', enabled: true, bots: 'all' } as McpServerView
    app.mcpServers = [server]
    const call = Promise.withResolvers<McpServerView[]>()
    const done = app.changeMcp(() => call.promise, app.mcpWith('m1', { enabled: false }))
    expect(app.mcpServers[0]!.enabled).toBe(false)
    call.resolve([server])
    expect(await done).toBe(true)
    expect(app.mcpServers[0]!.enabled).toBe(true)
  })

  test('a failed MCP switch flips back', async () => {
    app.mcpServers = [{ id: 'm1', enabled: true, bots: 'all' } as McpServerView]
    app.bots = [bot(), bot({ id: 'w', isPrimary: false })]
    const done = app.changeMcp(fails('no'), app.mcpWithBot('m1', 'w', false))
    expect(app.mcpServers[0]!.bots).toEqual(['tomo'])
    await done
    expect(app.mcpServers[0]!.bots).toBe('all')
  })
})

describe('reconnecting', () => {
  const event = (e: unknown) => app.onEvent(e)

  test('a burst of missing lines shares one follow-up read, without duplicating live lines', async () => {
    const first = Promise.withResolvers()
    const offsets: number[] = []
    handlers.set('chat.linesSince', async (_id, from) => {
      offsets.push(from)
      return offsets.length === 1 ? first.promise : { lines: ['three', '', 'five'], status: 'complete' }
    })
    app.setView(viewOf('a', [message('r', 'assistant', { status: 'streaming', content: '', lineCount: 0 })]))
    event({ type: 'line', messageId: 'r', index: 0, text: 'one' })
    for (let i = 2; i <= 4; i++) event({ type: 'line', messageId: 'r', index: i, text: 'gap' })
    event({ type: 'done', messageId: 'r', status: 'complete', lines: 5, model: 'example', error: null })
    first.resolve({ lines: ['one', 'two'], status: 'streaming' })
    await tick()
    expect(offsets).toEqual([0, 2])
    expect(app.view!.path[0]!.message).toMatchObject({ content: 'one\ntwo\nthree\n\nfive', lineCount: 5, status: 'complete', model: 'example' })
  })

  test('a stale backfill cannot reopen a reply in a newer completed snapshot', async () => {
    const slow = Promise.withResolvers()
    handlers.set('chat.linesSince', () => slow.promise)
    app.setView(viewOf('a', [message('r', 'assistant', { status: 'streaming' })]))
    app.setView(viewOf('a', [message('r', 'assistant')]))
    slow.resolve({ lines: [], status: 'streaming' })
    await tick()
    expect(app.streaming).toBe(false)
  })

  test('a finish event with all lines wins immediately over a slow streaming response at the same offset', async () => {
    const slow = Promise.withResolvers()
    handlers.set('chat.linesSince', () => slow.promise)
    app.setView(viewOf('a', [message('r', 'assistant', { status: 'streaming' })]))
    event({ type: 'done', messageId: 'r', status: 'complete', lines: 1, error: null })
    expect(app.streaming).toBe(false)
    slow.resolve({ lines: [], status: 'streaming' })
    await tick()
    expect(app.streaming).toBe(false)
    expect(calls.filter((name) => name === 'chat.linesSince')).toHaveLength(1)
  })

  test('finishing a reply after navigation releases its live and stop markers', () => {
    app.stopping.add('away')
    app.liveIds.add('away')
    event({ type: 'done', messageId: 'away', status: 'complete', lines: 1 })
    expect(app.stopping.has('away')).toBe(false)
    expect(app.liveIds.has('away')).toBe(false)
  })

  test('streamed artifacts stay in branch order across a refresh, an optimistic edit and rollback', async () => {
    const initial = viewOf('a', [
      message('r1', 'assistant'),
      message('r2', 'assistant', { content: '<artifact id="page">second</artifact>' })
    ])
    app.setView(initial)
    const before = app.chatArtifacts
    event({ type: 'line', messageId: 'r1', index: 1, text: '<Artifact id="page">first' })
    expect(app.chatArtifacts).toBe(before)
    event({ type: 'line', messageId: 'r1', index: 2, text: '</artifact>' })
    app.setView(initial)
    const contents = () => app.chatArtifacts[0]?.versions.map((v) => v.block.content)
    expect(contents()).toEqual(['first', 'second'])
    handlers.set('chat.regenerate', fails('offline'))
    const attempt = app.regenerate('r1')
    event({ type: 'line', messageId: 'r1', index: 0, text: 'wrong branch' })
    expect(app.view!.path[0]!.message.content).toBe('')
    expect(app.chatArtifacts).toEqual([])
    await attempt
    expect(contents()).toEqual(['first', 'second'])
  })

  test('a dropped model call shows as reconnecting, until lines stream in again', () => {
    app.setView(viewOf('a', [message('u1', 'user'), message('r1', 'assistant', { status: 'streaming', content: 'Half', lineCount: 1 })]))
    event({ type: 'retrying', messageId: 'r1', attempt: 2 })
    expect(app.retrying.get('r1')).toBe(2)
    event({ type: 'line', messageId: 'r1', index: 1, text: 'and the rest' })
    expect(app.retrying.has('r1')).toBe(false)
    expect(app.view!.path[1]!.message.content).toBe('Half\nand the rest')
  })

  test('a call that goes through again, or the reply ending, clears it', () => {
    event({ type: 'retrying', messageId: 'r1', attempt: 1 })
    event({ type: 'retrying', messageId: 'r1', attempt: 0 })
    expect(app.retrying.has('r1')).toBe(false)
    event({ type: 'retrying', messageId: 'r1', attempt: 1 })
    event({ type: 'done', messageId: 'r1', status: 'error', error: null, usage: null, model: null })
    expect(app.retrying.has('r1')).toBe(false)
  })
})

describe('the thread and job lists, read again', () => {
  /** What these tests use of the store beyond the above. */
  test('an older sidebar refresh finishing late cannot replace newer threads or jobs', async () => {
    const sessions = Promise.withResolvers<ListedSession[]>()
    const jobs = Promise.withResolvers<Job[]>()
    handlers.set('sessions.list', () => sessions.promise)
    handlers.set('jobs.list', () => jobs.promise)
    const old = app.refreshSessions()
    handlers.set('sessions.list', async () => [thread('new')])
    handlers.set('jobs.list', async () => [job('new')])
    await app.refreshSessions()
    sessions.resolve([thread('old')])
    jobs.resolve([job('old')])
    await old
    expect(app.sessions[0]!.id).toBe('new')
    expect(app.jobs[0]!.id).toBe('job-new')
  })

  test('rows that hold the same data stay the same objects, and an unchanged list the same list', async () => {
    const [sessions, jobs] = [app.sessions, app.jobs]
    const rows = [...app.sessions]
    const sent = JSON.parse(JSON.stringify(app.sessions)) as ListedSession[]
    handlers.set('sessions.list', () => Promise.resolve(sent))
    handlers.set('jobs.list', () => Promise.resolve([job('a'), job('b'), job('c')]))
    expect(await app.refreshSessions()).toBe(true)
    expect(app.sessions).toBe(sessions)
    expect(app.jobs).toBe(jobs)
    handlers.set('sessions.list', () => Promise.resolve([thread('d'), sent[0]!, { ...sent[1]!, title: 'Renamed' }]))
    await app.refreshSessions()
    expect(app.sessions.map((s) => s.id)).toEqual(['d', 'a', 'b'])
    expect(app.sessions[1]).toBe(rows[0]!)
    expect(app.sessions[2]).not.toBe(rows[1]!)
    expect(app.sessions[2]!.title).toBe('Renamed')
  })

  test('what the window changed on a row gives way to what the main process says', async () => {
    // Marked finished here, but the main process still has it open (the change didn't get there).
    app.jobs.find((j) => j.id === 'job-b')!.status = 'done'
    app.sessions.find((s) => s.id === 'b')!.state.readAt = 5
    handlers.set('sessions.list', () => Promise.resolve([thread('a'), thread('b'), thread('c')]))
    handlers.set('jobs.list', () => Promise.resolve([job('a'), job('b'), job('c')]))
    await app.refreshSessions()
    expect(app.jobs.find((j) => j.id === 'job-b')!.status).toBe('open')
    expect(app.sessions.find((s) => s.id === 'b')!.state.readAt).toBe(0)
  })

  test('a list that could not be read says so, keeps what shows and leaves every draft', async () => {
    app.setDraft('b', 'half a thought')
    handlers.set('sessions.list', fails('offline'))
    expect(await app.refreshSessions()).toBe(false)
    expect(app.sessions.map((s) => s.id)).toEqual(['a', 'b', 'c'])
    expect(app.draftText('b')).toBe('half a thought')
  })

  test('drafts of chats that are gone are forgotten; those of listed chats and of Tomo stay', () => {
    app.setDraft('b', 'for b')
    app.setDraft('gone', 'for a deleted chat')
    app.setDraft('primary', 'for Tomo')
    app.pruneDrafts('primary')
    expect([...app.drafts.keys()].sort()).toEqual(['b', 'primary'])
  })

  test("a job the primary handed itself opens on the primary's own thread, found by job", () => {
    app.bots = [bot(), bot({ id: 'scout', name: 'Scout', isPrimary: false })]
    app.jobs = [job('a'), job('b', { ownerBotId: 'scout' }), job('c')]
    app.sessions = [
      thread('a'),
      thread('b'),
      thread('c'),
      thread('a-own', { kind: 'worker', jobId: 'job-a' }),
      thread('a-own-2', { kind: 'worker', jobId: 'job-a' }),
      thread('a-scout', { kind: 'worker', jobId: 'job-a', botId: 'scout' }),
      thread('b-own', { kind: 'worker', jobId: 'job-b' }),
      thread('b-scout', { kind: 'worker', jobId: 'job-b', botId: 'scout' })
    ]
    expect(app.ownThreadOf(app.jobs[0]!)?.id).toBe('a-own')
    expect(app.ownThreadOf(app.jobs[1]!)).toBeNull()
    expect(app.ownThreadOf(app.jobs[2]!)).toBeNull()
    app.sessions = app.sessions.filter((s) => s.id !== 'a-own')
    expect(app.ownThreadOf(app.jobs[0]!)?.id).toBe('a-own-2')
  })
})

describe('files for a chat', () => {
  const file = (id: string) => ({ id, name: `${id}.png`, kind: 'image' })

  test('go to the open chat, or wait for the chat they are for', () => {
    app.draftAttachments = []
    app.attachTo('a', [file('one')])
    expect(app.draftAttachments.map((f) => f.id)).toEqual(['one'])
    // An upload for chat b ends while chat a is open: it waits in b, and a's files are untouched.
    app.attachTo('b', [file('two')])
    app.attachTo('b', [file('three')])
    expect(app.draftAttachments.map((f) => f.id)).toEqual(['one'])
    expect(app.hasDraft('b')).toBe(true)
    app.parkAttachments('a')
    app.setView(viewOf('b'))
    app.unparkAttachments('b')
    expect(app.draftAttachments.map((f) => f.id)).toEqual(['two', 'three'])
    app.draftAttachments = []
  })
})

test('next message hints follow the current chat and completed branch without touching drafts', () => {
  const old = app.settings
  try {
    app.settings = { settings: { promptSuggestionsEnabled: true } }
    const event = { type: 'promptSuggestion', sessionId: 'a', messageId: 'r1', text: 'Explain that step.' }
    app.onEvent(event)
    expect(app.promptSuggestion?.text).toBe(event.text)
    expect(app.hasDraft('a')).toBe(false)
    app.setView(viewOf('b'))
    expect(app.promptSuggestion).toBeNull()
    app.setView(viewOf('a', [message('branch', 'assistant')]))
    expect(app.promptSuggestion).toBeNull()
    app.setView(viewOf('a'))
    expect(app.promptSuggestion?.text).toBe(event.text)
    app.dismissSuggestion()
    expect(app.promptSuggestion).toBeNull()
    app.onEvent(event)
    app.onEvent({ type: 'clearPromptSuggestions' })
    expect(app.promptSuggestion).toBeNull()
  } finally {
    app.settings = old
  }
})
