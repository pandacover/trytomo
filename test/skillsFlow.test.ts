import { expect, setDefaultTimeout, test } from 'bun:test'
import { Effect, Layer, ManagedRuntime } from 'effect'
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
  expect(promptText(before)).not.toContain('Skills the user recorded')
  expect(Object.keys(before.options.mcpServers ?? {})).not.toContain('skills')

  await t.run(Skills.use((s) => s.save(draft)))
  const after = await t.handOff('please book the meeting room for tuesday')
  expect(promptText(after)).toContain('Skills the user recorded that may fit this task')
  expect(promptText(after)).toContain('- Book a meeting room: When asked to book a meeting room')
  expect(Object.keys(after.options.mcpServers ?? {})).toContain('skills')
  expect(systemOf(after)).toContain('mcp__skills__find_skill')
})
