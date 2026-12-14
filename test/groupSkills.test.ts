import { expect, test } from 'bun:test'
import { Layer, ManagedRuntime } from 'effect'
import { Db, type DbApi } from '../src/main/services/Db'
import { Skills, type DraftInput } from '../src/main/services/Skills'
import { Groups } from '../src/main/services/Groups'
import { groupSkills } from '../src/main/services/groupSkills'
import type { SkillDraft } from '../src/shared/skills'
import { makeTestApp, useTempDirs } from './kit'
import { promptText, systemOf, until } from './teamKit'

const { tempDir, runtimes } = useTempDirs('tomo-group-skills-')
const template = { name: 'Launch checklist', when: 'Website launch', steps: 'Designer reviews layout. Editor shortens headings.', botId: null, sourceSessionId: null }

const setup = async () => {
  const app = makeTestApp({
    dir: tempDir(), config: { titleModel: '', memoryModel: 'gpt-6-luna' },
    script: async function* (t) {
      yield* t.text(systemOf(t.call).includes('reusable skill') ? JSON.stringify(template) : 'Checked the layout.')
      yield t.result()
    }
  })
  const deps = Layer.mergeAll(app.providers, app.chat, app.broadcaster)
  const runtime = ManagedRuntime.make(Layer.merge(Skills.layer, Groups.layer).pipe(Layer.provideMerge(deps)))
  runtimes.push(runtime)
  const db = <A>(f: (d: DbApi) => A) => runtime.runPromise(Db.use((svc) => svc.use(f)))
  const members = await db((d) => ['Designer', 'Editor'].map((name) => d.createBot({ name })))
  const memberIds = members.map((bot) => bot.id)
  const settings = {
    title: 'Launch', memberIds, leadId: memberIds[0]!, mode: 'roundtable' as const,
    maxReplies: 6, maxCost: null, timeoutSeconds: 60, roles: { [memberIds[0]!]: 'Layout specialist' }
  }
  const group = await db((d) => d.createGroup(settings))
  const save = (draft: Partial<SkillDraft>) => runtime.runPromise(Skills.use((s) => s.save({ ...template, ...draft })))
  const draft = (input: Partial<DraftInput>) => runtime.runPromise(Skills.use((s) => s.draft({ sessionId: group.id, fromMessageId: null, ...input })))
  const send = async (text: string, skillId?: string) => {
    await runtime.runPromise(Groups.use((x) => x.send({ sessionId: group.id, text, skillId, attachmentIds: [] })))
    await until(() => db((d) => d.getSession(group.id)!.group!.run?.status !== 'running'), 'group replies')
  }
  return { members, db, group, settings, save, draft, send, calls: app.fake.calls }
}

test('recordings respect topic boundaries, name speakers and wait for review before saving or updating', async () => {
  const { db, group, draft, calls, settings, save, members } = await setup()
  const old = await db((d) => {
    const old = d.insertMessage({ sessionId: group.id, parentId: group.rootId, role: 'assistant', status: 'complete', content: 'Old topic' })
    d.newGroupTopic(group.id)
    const say = (content: string, authorBotId?: string) => d.insertMessage({
      sessionId: group.id, parentId: d.activeLeaf(group), content, status: 'complete', authorBotId, role: authorBotId ? 'assistant' : 'user'
    })
    say('Previous exchange')
    say('Previous reply', members[1]!.id)
    const message = say('Check the launch.\nPassword is sample-only')
    say('Start by checking the phone layout.', members[0]!.id)
    say('Shorten the headings.', members[1]!.id)
    d.setGroupRun(group.id, { status: 'complete', mode: 'roundtable', replies: 2, reason: 'Everyone replied', cost: null, sourceId: message.id })
    return old.id
  })
  const recorded = await draft({ fromMessageId: old })
  expect(promptText(calls[0]!)).not.toContain('Old topic')
  expect(promptText(calls[0]!)).toContain('Previous reply')
  expect(recorded).toMatchObject({ groupId: group.id, botId: null })
  const latest = await draft({ latestRun: true })
  const prompt = promptText(calls.at(-1)!)
  expect(prompt).toContain('[Designer]')
  expect(prompt).toContain('[Editor]')
  expect(prompt).not.toMatch(/Old topic|Previous|sample-only/)
  expect(await db((d) => d.listSkills())).toEqual([])
  const skill = await save({ ...latest, steps: 'Previous saved workflow' })
  const updated = await draft({ latestRun: true, updateId: skill.id })
  expect(promptText(calls.at(-1)!)).toContain('Previous saved workflow')
  expect(updated).toMatchObject({ id: skill.id, groupId: group.id, steps: template.steps })
  expect((await db((d) => d.getSkill(skill.id)))!.steps).toBe('Previous saved workflow')
  const other = await db((d) => d.createGroup(settings))
  const otherSkill = await save({ groupId: other.id })
  await expect(draft({ latestRun: true, updateId: otherSkill.id })).rejects.toThrow()
  await db((d) => d.newGroupTopic(group.id))
  await expect(draft({ latestRun: true })).rejects.toThrow()
  expect(calls).toHaveLength(3)
})

test('only matching skills reach the right speakers and the shared workflow counts once per discussion', async () => {
  const { db, group, members, save, settings } = await setup()
  const other = await db((d) => d.createGroup(settings))
  const shared = await save({ groupId: group.id })
  const privateSkill = await save({ botId: members[1]!.id, steps: 'Editor technique' })
  const different = await save({ groupId: other.id, steps: 'Other group only' })
  await expect(save({ groupId: group.id, botId: members[0]!.id })).rejects.toThrow()
  await expect(save({ groupId: '' })).rejects.toThrow()
  await db((d) => {
    expect(d.listSkills(members[0]!.id)).toEqual([])
    expect(d.listSkills(members[1]!.id).map((s) => s.id)).toEqual([privateSkill.id])
    const skills = groupSkills(d, group, members, 'Launch checklist')
    const lead = skills.forBot(d, members[0]!.id)
    expect(lead.instructions).toContain(template.steps)
    expect(lead.instructions).not.toMatch(/Editor technique|Other group only/)
    expect(skills.forBot(d, members[1]!.id).instructions).toContain('Editor technique')
    expect(skills.forBot(d, members[0]!.id).used).toBe(false)
    expect(d.getSkill(shared.id)?.uses).toBe(1)
    expect(d.getSkill(privateSkill.id)?.uses).toBe(1)
    expect(d.getSkill(different.id)?.uses).toBe(0)
    expect(groupSkills(d, group, members, 'Hello').forBot(d, members[0]!.id).instructions).toBe('')
    expect(() => groupSkills(d, group, members, 'Hello', different.id)).toThrow()
    d.deleteSession(group.id)
    expect(d.getSkill(shared.id)).toBeUndefined()
    expect(d.getSkill(different.id)).toBeDefined()
  })
})

test('an explicitly chosen workflow, roles and group notes reach replies without private memory or extra calls', async () => {
  const { group, db, save, send, calls } = await setup()
  const skill = await save({ groupId: group.id })
  await db((d) => {
    d.changeGroupMemory(group.id, { type: 'save', body: 'The minimum supported width is 320px.' })
    d.changeMemory({ add: ['Prefers private blueprints.'], update: [], remove: [] }, { kind: 'edited' })
  })
  await expect(send('Do it', 'missing')).rejects.toThrow()
  expect(await db((d) => d.activePath(group))).toEqual([])
  await send('Check our new layout', skill.id)
  expect(calls).toHaveLength(2)
  for (const call of calls) {
    const text = promptText(call) + systemOf(call)
    expect(text).toContain(template.steps)
    expect(text).toContain('320px')
    expect(text).not.toContain('private blueprints')
  }
  expect(calls.some((call) => systemOf(call).includes('Layout specialist'))).toBe(true)
  expect(await db((d) => d.getSkill(skill.id)?.uses)).toBe(1)
})
