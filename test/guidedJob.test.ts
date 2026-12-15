// Replay a lesson through the real chat, job routing and computer services. The model
// deliberately tries to undo the user's decision and omits it from its own report.
import { describe, expect, test } from 'bun:test'
import { Layer, ManagedRuntime } from 'effect'
import { Chat } from '../src/main/services/Chat'
import { Jobs } from '../src/main/services/Jobs'
import { Team } from '../src/main/services/Team'
import { fakeOverlay, fakePlatform } from './computer/fakes'
import { makeTestApp, useTempDirs } from './kit'
import { teamActions, toolText } from './teamKit'

const { tempDir, runtimes } = useTempDirs('tomo-lesson-')

const setup = async (worker = 'yourself', switchBeforeDelegating = false) => {
  const desktop = fakePlatform()
  const overlay = fakeOverlay()
  const attempts: string[] = []
  const reports: string[] = []
  const tasks: string[] = []
  const start = { bot: worker, task: 'Guide me through drawing a cat', title: 'Cat', mode: 'teach' }
  const app = makeTestApp({
    dir: tempDir(),
    computer: { platform: desktop.p, overlay: overlay.port },
    script: async function* (t) {
      const last = t.call.prompt.at(-1)?.text ?? ''
      if (worker === 'Coordinator' && last.includes('kind="task"')) {
        if (switchBeforeDelegating) {
          yield* t.tool('mcp__computer__look_at_screen')
          yield* t.tool('mcp__computer__teach_step', { step: 1, total: 2, instruction: 'Open the drawing.' })
        }
        yield* t.tool('mcp__team__message', { to: 'Artist', text: 'Show the user how to draw a cat.' })
        yield* t.text('Handed off.')
      } else if (worker === 'Coordinator' && last.includes('kind="report"') && !last.includes('job_id=')) {
        yield* t.text('Done! I drew a cat.')
      } else if (last.includes('kind="task"') || last.includes('kind="message"')) {
        tasks.push(last)
        if (switchBeforeDelegating) {
          yield* t.text('Ready.')
          yield t.result()
          return
        }
        yield* t.tool('mcp__computer__look_at_screen')
        yield* t.tool('mcp__computer__teach_step', { step: 1, total: 3, instruction: 'Click the oval tool.', x: 250, y: 80 })
        yield* t.tool('mcp__computer__click', { x: 300, y: 120 })
        yield* t.text('Done! I drew a cat.')
      } else if (last.includes('kind="report"')) {
        reports.push(last)
        if (reports.length === 1) {
          const thread = /job_id="([^"]+)"/.exec(last)?.[1]
          attempts.push(toolText(yield* t.tool('mcp__team__message', { thread, text: 'Correction: show the lesson again.' })))
          attempts.push(toolText(yield* t.tool('mcp__team__start_job', { ...start, task: 'Start the same lesson over.' })))
        }
        yield* t.text('Understood.')
      } else if (last.includes('show me how')) {
        yield* t.tool('mcp__team__start_job', start)
        yield* t.tool('mcp__team__start_job', { ...start, title: 'A different title' })
        yield* t.text('Follow along.')
      } else if (last.includes('another oval')) {
        for (let i = 0; i < 2; i++)
          yield* t.tool('mcp__team__message', { thread: 'Cat', text: 'Show another oval.' })
        yield* t.text('Resumed.')
      } else yield* t.text('OK.')
      yield t.result()
    }
  })
  const runtime = ManagedRuntime.make(Layer.mergeAll(app.jobs, app.team, app.providers))
  runtimes.push(runtime)
  const a = teamActions(runtime.runPromise, app.fake.calls)
  const chat = await runtime.runPromise(Chat)
  if (worker === 'yourself') await a.d((d) => d.updateBot('tomo', { modules: ['computer'] }))
  else await a.addBot({ name: worker, modules: ['computer'] })
  if (worker === 'Coordinator') await a.addBot({ name: 'Artist', modules: ['computer'] })
  await a.send('Can you show me how to draw a cat in Excalidraw?')
  await a.until(() => chat.computerSnapshot().waiting?.kind === 'teach', 'first step')
  const { id, sessionId, messageId } = chat.computerSnapshot().waiting!
  const lesson = { id, sessionId, messageId }
  const finish = async () => {
    await a.until(() => attempts.length === 2, 'both restart attempts')
    await a.until(a.idle, 'job and chat idle')
    expect(attempts.every((s) => s.startsWith('Error:'))).toBe(true)
    expect(tasks).toHaveLength(1)
    if (!switchBeforeDelegating) expect(tasks[0]).toStartWith('[mode: teach]')
    expect(reports).toHaveLength(1)
    expect(await a.d((d) => d.listJobs())).toHaveLength(1)
    expect(await runtime.runPromise(Team.use((team) => team.resume))).toBe(0)
    expect(chat.computerSnapshot().waiting).toBeNull()
    const path = (await runtime.runPromise(Jobs.use((j) => j.primary))).path
    return path.find((n) => n.message.post?.kind === 'report')!.message
  }
  return { ...a, runtime, chat, overlay, desktop, lesson, reports, finish }
}

describe('delegated Show me session', () => {
  for (const method of ['overlay', 'chat', 'typed', 'mode chip'] as const) {
    test(`Do it for me via ${method} survives a report that omits the switch`, async () => {
      const a = await setup(method === 'chat' ? 'Artist' : 'yourself')
      const { chat, lesson, runtime } = a
      if (method === 'overlay') a.overlay.press('hand_over', lesson.id)
      if (method === 'chat') await runtime.runPromise(chat.answerLesson({ ...lesson, kind: 'hand_over' }))
      if (method === 'typed') await runtime.runPromise(chat.answerLesson({ ...lesson, kind: 'said', text: 'Please just do it for me.' }))
      if (method === 'mode chip') await runtime.runPromise(chat.setComputerMode({ ...lesson, mode: 'do' }))
      const report = await a.finish()
      expect(report.content).toBe('Done! I drew a cat.')
      expect(report.post).toMatchObject({ switchedMode: 'do', outcome: 'complete' })
      expect(a.reports[0]).toContain('user_switched_to="do"')
      expect(a.desktop.calls.filter((c) => c.startsWith('click '))).toHaveLength(1)
      expect(await a.d((d) => d.primarySession().computerMode)).toBe('do')
      expect(await a.d((d) => d.getSession(lesson.sessionId)?.computerMode)).toBe('do')
      await a.send('Please guide me through drawing another oval.')
      await a.until(() => chat.computerSnapshot().waiting?.kind === 'teach', 'explicit follow-up')
      a.overlay.press('hand_over')
      await a.until(() => a.reports.length === 2, 'second report')
      expect(a.reports[1]).toContain('user_switched_to="do"')
      expect(await a.d((d) => d.primarySession().computerMode)).toBe('do')
      await a.until(a.idle)
      const job = await a.d((d) => d.listJobs()[0]!)
      const posts = await a.d((d) => d.threadLog(job.threadId!))
      expect(posts.filter((p) => p.content === 'Show another oval.')).toHaveLength(1)
    })
  }

  test('the switch follows a report through a second worker', async () => {
    const a = await setup('Coordinator')
    a.overlay.press('hand_over')
    const report = await a.finish()
    expect(report.post).toMatchObject({ switchedMode: 'do', outcome: 'complete' })
    expect(a.reports[0]).toContain('user_switched_to="do"')
    expect(await a.d((d) => d.primarySession().computerMode)).toBe('do')
  })

  test('a handover before delegating survives the coordinator’s second reply', async () => {
    const a = await setup('Coordinator', true)
    a.overlay.press('hand_over')
    const report = await a.finish()
    expect(report.post).toMatchObject({ switchedMode: 'do', outcome: 'complete' })
    expect(a.reports[0]).toContain('user_switched_to="do"')
  })

  test('Stop prevents automatic restart, even for a named worker', async () => {
    const a = await setup('Scout')
    await a.runtime.runPromise(a.chat.answerLesson({ ...a.lesson, kind: 'stop' }))
    const report = await a.finish()
    expect(report.post?.outcome).toBe('stopped')
    expect(a.reports[0]).toContain('stopped="true"')
    expect(a.desktop.calls.some((c) => c.startsWith('click '))).toBe(false)
  })

  test('a late handover cannot override the next request in the main chat', async () => {
    const a = await setup()
    await a.runtime.runPromise(Jobs.use((j) => j.send({ text: 'A different topic', requestedMode: 'teach', attachmentIds: [] })))
    a.overlay.press('hand_over')
    await a.finish()
    expect(await a.d((d) => d.primarySession().computerMode)).toBe('teach')
    expect(a.reports[0]).toContain('user_switched_to="do"')
  })
})
