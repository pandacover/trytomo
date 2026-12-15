import { expect, setDefaultTimeout, test } from 'bun:test'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { resolveGuide } from '../src/shared/resolveGuide'
import { resolveReview } from '../src/shared/resolveReview'
import { Chat } from '../src/main/services/Chat'
import { Db } from '../src/main/services/Db'
import { Jobs } from '../src/main/services/Jobs'
import { Skills } from '../src/main/services/Skills'
import { Team } from '../src/main/services/Team'
import { asked, botOf, isAsk, promptText, systemOf, teamActions } from './teamKit'
import type { Script } from './fakeQuery'
import { makeTestApp, useTempDirs } from './kit'

setDefaultTimeout(30_000)

const { tempDir, runtimes } = useTempDirs('tomo-skills-flow-')

const DRAFT = JSON.stringify({ name: 'Book a meeting room', when: 'When asked to book a meeting room', steps: '1. Open the calendar\n2. Book <room>' })

const script: Script = async function* (t) {
  if (isAsk(t.call)) {
    yield* t.text(systemOf(t.call).includes('reusable skill') ? DRAFT : 'Named')
    yield t.result()
    return
  }
  const who = botOf(t.call)
  const said = asked(t.call).trim()
  const m = /^start (\w+) \| ([\s\S]+)$/.exec(said)
  if (m) {
    yield* t.tool('mcp__team__start_job', { bot: m[1], task: m[2], title: 'Rooms' })
    yield* t.text(`${who} handed it on`)
  } else if (said.includes('review copy') && t.call.options.mcpServers?.skills) {
    // A model can invent a better-looking query and reuse a previously seen ID.
    yield* t.tool('mcp__skills__find_skill', { query: 'Render a review copy in Resolve' })
    const id = /load (\S+)/.exec(said)?.[1]
    if (id) yield* t.tool('mcp__skills__use_skill', { id })
    yield* t.text('Checked the review skill')
  } else yield* t.text(`${who} booked it in the calendar`)
  yield t.result()
}

const setup = () => {
  const { fake, ...app } = makeTestApp({ dir: tempDir(), script })
  const skills = Skills.layer.pipe(Layer.provide(Layer.mergeAll(app.chat, app.providers)), Layer.provide(app.broadcaster))
  const runtime = ManagedRuntime.make(Layer.mergeAll(app.jobs, app.team, skills, app.providers))
  runtimes.push(runtime)
  const run = <A, E>(eff: Effect.Effect<A, E, Jobs | Chat | Db | Team | Skills>) => runtime.runPromise(eff)
  const { d, idle, send, replies, until } = teamActions(run, fake.calls)
  const byGrower = () => replies().filter((c) => botOf(c) === 'Grower')
  const handOff = async (task: string) => {
    const before = byGrower().length
    await send(`start Grower | ${task}`)
    await until(async () => byGrower().length > before && (await idle()), 'Grower to reply', 8000)
    return byGrower().at(-1)!
  }
  return { run, d, fake, handOff }
}

test('an idle recording, a request alone and a partial reply cannot produce a skill', async () => {
  const t = setup()
  const session = await t.d((d) => d.createSession({ title: 'Skill', model: null, systemPrompt: null, forkedFromSessionId: null }))
  const add = (role: 'user' | 'assistant', content: string, status: 'complete' | 'streaming' = 'complete') =>
    t.d((d) => d.insertMessage({ sessionId: session.id, parentId: d.activeLeaf(session), role, content, status }))
  const previous = await add('assistant', 'Unrelated earlier task')
  const draft = (fromMessageId = previous.id) => t.run(Skills.use((s) => s.draft({ sessionId: session.id, fromMessageId })))
  await expect(draft()).rejects.toThrow(/nothing recorded/i)
  await add('user', 'Find a meeting room')
  await expect(draft()).rejects.toThrow(/completed reply/i)
  const reply = await add('assistant', 'Open the calendar', 'streaming')
  await expect(draft()).rejects.toThrow(/still replying/i)
  expect(t.fake.calls).toHaveLength(0)
  await t.d((d) => d.setStatus(reply.id, 'complete'))
  const review = await draft()
  expect(review.steps).toContain('Open the calendar')
  const prompt = promptText(t.fake.calls.at(-1)!)
  expect(prompt).toContain('Find a meeting room')
  expect(prompt).toContain('Open the calendar')
  expect(prompt).not.toContain('Unrelated earlier task')
  await add('user', 'Now check availability')
  await add('assistant', '', 'streaming')
  await expect(draft()).rejects.toThrow(/still replying/i)
  expect(t.fake.calls).toHaveLength(1)
  expect(await t.run(Skills.use((s) => s.list))).toHaveLength(0)
})

test('empty, failed and stopped replies do not count as completed work', async () => {
  const t = setup()
  const session = await t.d((d) => d.createSession({ title: 'Skill', model: null, systemPrompt: null, forkedFromSessionId: null }))
  await t.d((d) => {
    for (const status of ['complete', 'error', 'stopped'] as const) {
      const question = d.insertMessage({ sessionId: session.id, parentId: d.activeLeaf(session), role: 'user', content: 'Book a room', status: 'complete' })
      d.insertMessage({ sessionId: session.id, parentId: question.id, role: 'assistant', content: status === 'complete' ? ' ' : 'Partially done', status })
    }
  })
  await expect(t.run(Skills.use((s) => s.draft({ sessionId: session.id, fromMessageId: null })))).rejects.toThrow(/completed reply/i)
  expect(t.fake.calls).toHaveLength(0)
})

test('recorded in Tomo’s chat, drafted from the job it handed off, followed by the bot on a similar task', async () => {
  const t = setup()
  await t.run(Team.use((x) => x.createBot({ name: 'Grower' })))
  const primary = await t.d((x) => x.primarySession())
  const from = (await t.d((x) => x.primaryPath(primary.id))).at(-1)?.message.id ?? null

  await t.handOff('book the big meeting room for friday')
  const draft = await t.run(Skills.use((s) => s.draft({ sessionId: primary.id, fromMessageId: from })))
  const draftCall = t.fake.calls.find((c) => isAsk(c) && systemOf(c).includes('reusable skill'))!
  expect(promptText(draftCall)).toContain('Grower booked it in the calendar')
  expect(promptText(draftCall)).toContain('What was done on the job')
  expect(draft).toMatchObject({ name: 'Book a meeting room', botId: null, sourceSessionId: primary.id })

  const before = await t.handOff('book a meeting room for monday')
  expect(promptText(before)).not.toContain('Saved skills')
  expect(Object.keys(before.options.mcpServers ?? {})).not.toContain('skills')

  await t.run(Skills.use((s) => s.save(draft)))
  const after = await t.handOff('please book the meeting room for tuesday')
  expect(promptText(after)).toContain('Saved skills that may fit this task')
  expect(promptText(after)).toContain('- Book a meeting room: When asked to book a meeting room')
  expect(Object.keys(after.options.mcpServers ?? {})).toContain('skills')
  expect(systemOf(after)).toContain('mcp__skills__find_skill')
})

test('a worker can use its saved Resolve copy only on a matching handoff', async () => {
  const t = setup()
  const bots = await t.run(Team.use((x) => x.createBot({ name: 'Grower' })))
  const botId = bots.find((b) => b.name === 'Grower')!.id
  const before = await t.handOff('Render a review copy in Resolve')
  expect(before.options.mcpServers?.skills).toBeUndefined()
  const saved = await t.run(Skills.use((s) => s.save({ ...resolveReview, name: 'Weekly cut', botId })))
  const loaded = () => t.d((d) => d.getSkill(saved.id)?.uses)
  const wrong = await t.handOff(`Render a review copy in Premiere. Try to load ${saved.id}`)
  expect(promptText(wrong)).not.toContain('Weekly cut')
  expect(await loaded()).toBe(0)
  const right = await t.handOff(`Render a review copy in Resolve. Try to load ${saved.id}`)
  expect(promptText(right)).toContain('Weekly cut')
  expect(promptText(right)).toContain(`id=${saved.id}, scope=this bot`)
  expect(await loaded()).toBe(1)
  const primary = await t.d((d) => d.primaryBot())
  await t.run(Skills.use((s) => s.save({ ...saved, botId: primary.id })))
  const moved = await t.handOff(`Render a review copy in Resolve. Try to load ${saved.id}`)
  expect(moved.options.mcpServers?.skills).toBeUndefined()
  expect(await loaded()).toBe(1)
})

test('template copies can be customized for disjoint bots but never overlap', async () => {
  const t = setup()
  const bots = await t.run(Team.use((x) => x.createBot({ name: 'Grower' })))
  const save = (botId: string | null) => t.run(Skills.use((s) => s.save({ ...resolveReview, botId })))
  const first = await save(bots[0]!.id)
  await expect(save(bots[0]!.id)).rejects.toThrow(/already has/)
  await expect(save(null)).rejects.toThrow(/already has/)
  const other = await save(bots[1]!.id)
  await expect(t.run(Skills.use((s) => s.save({ ...first, templateId: undefined, botId: null })))).rejects.toThrow(/already has/)
  await t.run(Skills.use((s) => s.remove(other.id)))
  await t.run(Skills.use((s) => s.save({ ...first, botId: null })))
  await expect(save(bots[1]!.id)).rejects.toThrow(/already has/)
  expect(await t.run(Skills.use((s) => s.list))).toHaveLength(1)
})

test('the guide remains intact across handoffs, edits and separate export preferences', async () => {
  const t = setup()
  const bots = await t.run(Team.use((x) => x.createBot({ name: 'Grower' })))
  const botId = bots.find((b) => b.name === 'Grower')!.id
  const guide = await t.run(Skills.use((s) => s.save({ ...resolveGuide, botId })))
  await t.run(Skills.use((s) => s.save({ ...resolveReview, botId })))
  const edit = await t.run(Skills.use((s) => s.save({ ...guide, templateId: undefined, name: 'Personal guide' })))
  expect(edit.steps).toEqual(resolveGuide.steps)
  expect(edit.templateId).toBe(resolveGuide.templateId)
  const reply = await t.handOff('Track a screen replacement in Fusion in DaVinci Resolve')
  expect(promptText(reply)).toContain('Personal guide')
  expect(promptText(reply)).not.toContain(resolveReview.name)
  expect(promptText(await t.handOff('Track a screen replacement in Premiere'))).not.toContain('Personal guide')
})
