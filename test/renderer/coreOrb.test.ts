import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import './svelteModules'
import type { CoreCommand, CoreReceipt, CoreRun, CoreSnapshot } from '../../src/shared/core'
import type { ComputerWait } from '../../src/shared/computer'

// Compile the renderer's runes as the other renderer store tests do, outside Node's typecheck.
const modulePath = '../../src/renderer/src/core/'
const globals = globalThis as unknown as Record<string, unknown>
const frames = { requestAnimationFrame: globals.requestAnimationFrame, cancelAnimationFrame: globals.cancelAnimationFrame }
let OrbController: any
let Speech: any
beforeAll(async () => {
  ;({ OrbController } = await import(modulePath + 'controller.svelte'))
  ;({ Speech } = await import(modulePath + 'speech.svelte'))
})
afterEach(() => {
  Object.assign(globals, frames)
})

const run = (sessionId: string, kind: CoreRun['kind'], revision = 1): CoreRun => ({
  sessionId, turnId: 'turn-' + sessionId, kind, revision, status: 'running', text: sessionId, answer: '',
  activity: null, correction: null, error: null, startedAt: 1
})
const desktop = run('edit', 'desktop')
const background = run('report', 'background')
const chat = run('question', 'chat')
const approval = { kind: 'approval', id: 'one', sessionId: 'edit', messageId: 'm', title: 'Submit?', detail: 'Form' } as const

function setup(initial: CoreRun[] = [], enabled = true) {
  const commands: CoreCommand[] = []
  const answers: Array<[string, boolean]> = []
  let update!: (s: CoreSnapshot) => void
  let event!: (e: unknown) => void
  const api = {
    chat: { onEvent(f: typeof event) { event = f; return () => {} } },
    computer: {
      point: async () => true,
      waiting: async (): Promise<ComputerWait> => null,
      approve: async (id: string, value: boolean) => { answers.push([id, value]) }
    }
  }
  const core = {
    snapshot: async () => ({ enabled, seq: 0, runs: [] }),
    onEvent(f: typeof update) { update = f; return () => {} },
    command: async (c: CoreCommand): Promise<CoreReceipt> => {
      commands.push(c)
      return { status: 'accepted', commandId: c.commandId, sessionId: c.kind === 'start' ? 'new' : c.sessionId }
    }
  }
  const orb = new OrbController(core, api)
  orb.connect()
  let seq = 0
  const publish = (...runs: CoreRun[]) => update({ enabled, runs, seq: ++seq })
  publish(...initial)
  const voice = (transcribe: () => Promise<string>) => {
    globals.requestAnimationFrame = () => 1
    globals.cancelAnimationFrame = () => {}
    return new Speech(orb, { microphone: async () => true, transcribe }, async () => ({
      level: () => 0, stop: async () => ({ data: new ArrayBuffer(1), mime: 'audio/webm' }), cancel() {}
    }))
  }
  return { orb, core, commands, answers, publish, event, voice }
}

describe('Phase 1 orb', () => {
  test('a disabled snapshot does not admit work', async () => {
    const { orb, commands } = setup([], false)
    orb.draft.text = 'hello'
    await orb.send()
    orb.stop('edit')
    expect(commands).toEqual([])
  })

  test('a delayed startup snapshot cannot replace newer events or an approval', async () => {
    const { orb, answers, event, publish } = setup([desktop, background])
    event({ type: 'computer', waiting: approval })
    await Promise.resolve()
    expect(orb.approval?.id).toBe('one')
    event({ type: 'computer', waiting: { ...approval, id: 'two' } })
    await orb.answer('one', true)
    await Promise.all([orb.answer('two', false), orb.answer('two', true)])
    expect(answers).toEqual([['two', false]])
    event({ type: 'computer', waiting: { ...approval, sessionId: 'report' } })
    expect(orb.approval).toBeNull()
    event({ type: 'computer', waiting: approval })
    publish({ ...desktop, status: 'stopping' })
    expect(orb.approval).toBeNull()
  })

  test('Stop is independent of a pending correction and another conversation', async () => {
    const { orb, core, commands } = setup([background, desktop, chat])
    const done = Promise.withResolvers<CoreReceipt>()
    const dispatch = core.command
    core.command = async c => {
      const receipt = await dispatch(c)
      return c.kind === 'correct' ? done.promise : receipt
    }
    orb.correct(desktop)
    orb.draft.text = 'Use Lyon'
    const pending = orb.send()
    orb.compose('chat')
    orb.draft.text = 'Why?'
    orb.stop(desktop.sessionId)
    expect(commands[0]).toMatchObject({ kind: 'correct', text: 'Use Lyon', sessionId: 'edit', expectedRevision: 1 })
    expect(commands[1]).toMatchObject({ kind: 'stop', sessionId: 'edit' })
    expect(commands[1]).not.toHaveProperty('expectedRevision')
    await orb.send()
    expect(commands[2]).toMatchObject({ kind: 'start', mode: 'chat', text: 'Why?' })
    done.resolve({ commandId: commands[0]!.commandId, status: 'accepted', sessionId: 'edit' })
    await pending
    expect(orb.review).toEqual({ sessionId: 'new' })
    expect(new Set(commands.map(c => c.commandId)).size).toBe(3)
  })

  test('Point belongs exclusively to the Do it draft and survives review and denial', async () => {
    const { orb, core, commands, event } = setup([background])
    await orb.point()
    event({ type: 'point', active: false, attachments: [{ id: 'image' }, { id: 'note' }] })
    orb.draft.text = 'Fill it'
    orb.inspect(background)
    orb.compose('background')
    orb.draft.text = 'Another report'
    await orb.send()
    expect(commands[0]).not.toHaveProperty('attachmentIds')
    orb.compose('desktop')
    expect(orb.draft.text).toBe('Fill it')
    const dispatch = core.command
    core.command = async c => ({ commandId: c.commandId, status: 'denied', reason: 'Busy' })
    await orb.send()
    expect(orb.error).toBe('Busy')
    core.command = dispatch
    await orb.send()
    expect(commands[1]).toMatchObject({ kind: 'start', mode: 'desktop', attachmentIds: ['image', 'note'], text: 'Fill it' })
    expect(orb.points).toEqual([])
  })

  test('background selection follows IDs across concurrent streams, with finished work in history', () => {
    const other = run('other', 'background')
    const { orb, publish } = setup([background, desktop, chat, other])
    orb.compose('chat')
    orb.draft.text = 'still typing'
    orb.inspect(other)
    publish({ ...background, status: 'complete' }, desktop, { ...chat, answer: 'reply' }, { ...other, answer: 'only mine' })
    expect(orb.task.sessionId).toBe('other')
    expect(orb.tasks).toHaveLength(1)
    expect(orb.detail.answer).toBe('only mine')
    expect(orb.draft.text).toBe('still typing')
    expect(orb.runs).toHaveLength(4)
  })

  test('a collapsed hold asks a fresh question even after composing a correction or job', async () => {
    for (const mode of ['desktop', 'correct', 'background']) {
      const { orb, commands, voice } = setup(mode === 'desktop' ? [] : [desktop])
      const speech = voice(async () => 'Which report?')
      const choose = () => mode === 'correct' ? orb.correct(desktop) : orb.compose(mode)
      choose()
      orb.draft.text = 'hidden'
      orb.collapse()
      await speech.start()
      await speech.finish()
      expect(commands[0]).toMatchObject({ kind: 'start', mode: 'chat', text: 'Which report?' })
      choose()
      expect(orb.draft.text).toBe('hidden')
    }
  })

  test('late transcription cannot move a correction to a different draft or revision', async () => {
    const { orb, commands, publish, voice } = setup([desktop, background])
    const deferred = Promise.withResolvers<string>()
    const speech = voice(() => deferred.promise)
    orb.correct(desktop)
    await speech.start()
    const pending = speech.finish()
    orb.compose('chat')
    orb.draft.text = 'Another question'
    const newer = run('edit', 'desktop', 2)
    publish(newer, background)
    deferred.resolve('Use Lyon')
    await pending
    expect(orb.draft.text).toBe('Another question')
    orb.correct(newer)
    expect(orb.draft.text).toBe('Use Lyon')
    expect(orb.target.expectedRevision).toBe(1)
    await orb.send()
    expect(commands).toEqual([])
    orb.discardCorrection()
    orb.correct(newer)
    expect(orb.target.expectedRevision).toBe(2)
    expect(orb.draft.text).toBe('')
  })

  test('a cancelled transcript or stopped task cannot dispatch a late correction', async () => {
    for (const cancel of [true, false]) {
      const { orb, commands, publish, voice } = setup([desktop])
      const deferred = Promise.withResolvers<string>()
      const speech = voice(() => deferred.promise)
      orb.correct(desktop)
      await speech.start()
      const pending = speech.finish()
      await Promise.resolve()
      if (cancel) speech.cancel()
      else publish({ ...desktop, status: 'stopped' })
      deferred.resolve('Use Lyon')
      await pending
      expect(commands).toEqual([])
      expect(orb.draft.text).toBe(cancel ? '' : 'Use Lyon')
    }
  })
})
