import { expect, spyOn, test } from 'bun:test'
import { unlinkSync } from 'node:fs'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { Attachments } from '../src/main/services/Attachments'
import { Chat } from '../src/main/services/Chat'
import { Jobs } from '../src/main/services/Jobs'
import { Team } from '../src/main/services/Team'
import { makeTestApp, useTempDirs } from './kit'
import { asked, isAsk, promptText, teamActions, toolText } from './teamKit'

const { tempDir, runtimes } = useTempDirs('tomo-job-files-')
const setup = (dir = tempDir(), streamed?: ReturnType<typeof Promise.withResolvers<void>>) => {
  const app = makeTestApp({
    dir,
    script: async function* (t) {
      if (streamed && !isAsk(t.call)) {
        yield* t.text('Starting').slice(0, 2)
        streamed.resolve()
        await t.wait(new Promise(() => {}))
      }
      const request = asked(t.call)
      if (!isAsk(t.call) && request.startsWith('delegate ')) {
        const requests = JSON.parse(request.slice('delegate '.length))
        for (const input of requests) yield* t.text(toolText(yield* t.tool('mcp__team__start_job', input)))
      } else yield* t.text('Done')
      yield t.result()
    }
  })
  const runtime = ManagedRuntime.make(Layer.mergeAll(app.jobs, app.team, app.providers))
  runtimes.push(runtime)
  const actions = teamActions(runtime.runPromise, app.fake.calls)
  const add = async (name: string, mime: string, content: string) =>
    (await runtime.runPromise(Attachments.use((a) => a.add({ name, mime, data: new TextEncoder().encode(content).buffer })))).id
  const delegate = (requests: object[], attachmentIds: string[]) =>
    runtime.runPromise(Jobs.use((j) => j.send({ text: 'delegate ' + JSON.stringify(requests), attachmentIds })))
  const tasks = () => actions.replies().filter((c) => c.prompt.at(-1)?.text?.includes('kind="task"'))
  return { ...actions, runtime, dir, add, delegate, tasks }
}

test('only explicitly selected source files accompany each task, with no copies on retry or in the shared post', async () => {
  const t = setup()
  await t.addBot({ name: 'Scout', modules: ['browser'] })
  const image = await t.add('design.png', 'image/png', 'original pixels')
  const pdf = await t.add('form.pdf', 'application/pdf', '%PDF-1.4')
  const privateFile = await t.add('notes.txt', 'text/plain', 'private notes')
  const input = { bot: 'Scout', task: 'Fill form', attachment_ids: [image, pdf, image] }
  await t.delegate([input, input, { bot: 'yourself', task: 'Review design', attachment_ids: [image] }, { bot: 'Scout', task: 'Other job' }], [image, pdf, privateFile])
  await t.until(() => t.tasks().length === 3)
  await t.until(t.idle)
  expect(promptText(t.replies()[0]!)).toContain(JSON.stringify({ id: image, name: 'design.png' }))
  const worker = (task: string) => t.tasks().find((c) => asked(c) === task)!
  expect(worker('Fill form').prompt.filter((b) => b.source)).toMatchObject([
    { type: 'image', source: { data: Buffer.from('original pixels').toString('base64') } },
    { type: 'document', source: { data: Buffer.from('%PDF-1.4').toString('base64') } }
  ])
  expect(worker('Review design').prompt.filter((b) => b.source)).toMatchObject([{ type: 'image' }])
  expect(worker('Other job').prompt.some((b) => b.source)).toBe(false)
  for (const call of t.tasks()) expect(promptText(call)).not.toContain('private notes')
  await t.d((d) => {
    expect(d.listJobs()).toHaveLength(3)
    for (const job of d.listJobs()) {
      const shared = d.activePath(d.getSession(job.threadId!)!)
      expect(shared.flatMap((n) => n.message.attachments)).toEqual([])
      const first = d.activePath(d.workerThread(job.id, job.ownerBotId!)!)[0]!.message
      expect(first.attachments).toHaveLength(job.title === 'Fill form' ? 2 : job.title === 'Review design' ? 1 : 0)
      expect(first.attachments.some((a) => [image, pdf, privateFile].includes(a.id))).toBe(false)
    }
    expect(d.activePath(d.primarySession())[0]!.message.attachments.map((a) => a.id)).toEqual([image, pdf, privateFile])
  })
})

test('a pending file or a previous turn’s file rejects the entire handoff', async () => {
  const t = setup()
  const old = await t.add('old.png', 'image/png', 'old')
  await t.runtime.runPromise(Jobs.use((j) => j.send({ text: 'Look', attachmentIds: [old] })))
  await t.until(t.idle)
  const pending = await t.add('pending.png', 'image/png', 'pending')
  const current = await t.add('current.png', 'image/png', 'current')
  await t.delegate([old, pending].map((id) => ({ bot: 'yourself', task: 'Work', attachment_ids: [current, id] })), [current])
  await t.until(t.idle)
  expect(await t.d((d) => d.listJobs())).toHaveLength(0)
  expect(await t.d((d) => d.getAttachment(pending)?.messageId)).toBeNull()
  expect(await t.d((d) => d.activePath(d.primarySession()).at(-1)?.message.content)).toContain('attachment is unavailable')
})

test('recovery never runs a deleted worker’s pending image task as the primary bot', async () => {
  const t = setup()
  const scout = await t.addBot({ name: 'Scout', modules: [] })
  const file = await t.add('private.png', 'image/png', 'private')
  const drain = spyOn(await t.runtime.runPromise(Chat), 'drain').mockImplementation(() => Effect.succeed(false))
  try {
    await t.delegate([{ bot: 'Scout', task: 'Read this image', attachment_ids: [file] }], [file])
    await t.until(() => drain.mock.calls.length > 0)
    await t.until(t.idle)
  } finally {
    drain.mockRestore()
  }
  const id = await t.d((d) => d.workerThreads()[0]!.id)
  expect(await t.d((d) => d.deleteBot(scout.id))).toBe(true)
  await t.runtime.dispose()
  const next = setup(t.dir)
  expect(await next.runtime.runPromise(Team.use((team) => team.resume))).toBe(0)
  expect(await next.d((d) => d.getSession(id)?.botId)).toBeNull()
  await expect(next.runtime.runPromise(Chat.use((chat) => chat.drain(id)))).rejects.toBeDefined()
  expect(next.replies()).toHaveLength(0)
})

for (const missing of [false, true]) {
  test(`a worker resumed after commit ${missing ? 'reports a missing file without its local path' : 'gets the original attachment exactly once'}`, async () => {
    const t = setup()
    const file = await t.add('reference.png', 'image/png', 'reference')
    const drain = spyOn(await t.runtime.runPromise(Chat), 'drain').mockImplementation(() => Effect.succeed(false))
    try {
      await t.delegate([{ bot: 'yourself', task: 'Draw the reference', attachment_ids: [file] }], [file])
      await t.until(() => drain.mock.calls.length > 0)
      await t.until(t.idle)
    } finally {
      drain.mockRestore()
    }
    const path = await t.d((d) => d.getAttachment(file)!.path)
    await t.runtime.dispose()
    if (missing) unlinkSync(path)
    const next = setup(t.dir)
    expect(await next.runtime.runPromise(Team.use((team) => team.resume))).toBe(1)
    await next.until(() => next.replies().some((c) => c.prompt.at(-1)?.text?.includes('kind="report"')))
    await next.until(next.idle)
    if (missing) {
      expect(next.tasks()).toHaveLength(0)
      const report = promptText(next.replies().at(-1)!)
      expect(report).toContain('reference.png is unavailable')
      expect(report).not.toContain(path)
    } else {
      expect(next.tasks()).toHaveLength(1)
      expect(next.tasks()[0]!.prompt.filter((b) => b.source)).toMatchObject([{ type: 'image', source: { data: Buffer.from('reference').toString('base64') } }])
    }
  })
}

test('retries match the selected files even when several tasks have identical text', async () => {
  const t = setup()
  const first = await t.add('reference.png', 'image/png', 'first')
  const second = await t.add('reference.png', 'image/png', 'second')
  const requests = [[first], [second], [], [second, first], [first, second], [second], [first], []]
  await t.delegate(requests.map(attachment_ids => ({ bot: 'yourself', task: 'Draw this', attachment_ids })), [first, second])
  await t.until(t.idle)
  expect(await t.d((d) => d.listJobs())).toHaveLength(4)
  const images = t.tasks().map(c => c.prompt.filter(b => b.source).map(b => b.source))
  const image = (data: string) => ({ type: 'base64', media_type: 'image/png', data: Buffer.from(data).toString('base64') })
  expect(images).toEqual(expect.arrayContaining([[image('first')], [image('second')], [], [image('first'), image('second')]]))
})

test('continuing a primary reply before its first checkpoint restores the source file list with the image', async () => {
  const streamed = Promise.withResolvers<void>()
  const t = setup(tempDir(), streamed)
  const file = await t.add('reference.png', 'image/png', 'reference')
  const view = await t.runtime.runPromise(Jobs.use((j) => j.send({ text: 'Draw this', attachmentIds: [file] })))
  await streamed.promise
  await t.runtime.dispose()
  const next = setup(t.dir)
  await next.runtime.runPromise(Chat.use(c => c.continue({ sessionId: view.session.id, assistantId: view.path.at(-1)!.message.id })))
  await next.until(next.idle)
  const replay = next.replies()[0]!
  expect(replay.options.resume).toBeUndefined()
  expect(replay.prompt.filter(b => b.source)).toMatchObject([{ type: 'image', source: { data: Buffer.from('reference').toString('base64') } }])
  expect(promptText(replay)).toContain(JSON.stringify({ id: file, name: 'reference.png' }))
})
