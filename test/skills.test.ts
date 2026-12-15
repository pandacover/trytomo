import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { resolveGuide, resolveInstructions, resolvePages, splitResolveGuide, joinResolveGuide } from '../src/shared/resolveGuide'
import { resolveReview } from '../src/shared/resolveReview'
import { cleanDraft, matchSkills, type Skill } from '../src/shared/skills'
import { stepLine } from '../src/shared/steps'
import { makeDb, MIGRATIONS } from '../src/main/services/Db'
import { parseDraft, recordingTranscript, skillsModule } from '../src/main/agent/skills'
import { connectTools } from './toolKit'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-skills-')
const freshDb = () => makeDb(join(tempDir(), 'chat.db'))

const skill = (name: string, when: string, extra: Partial<Skill> = {}): Skill => ({
  id: name,
  name,
  when,
  steps: '1. Do it',
  botId: null,
  sourceSessionId: null,
  uses: 0,
  lastUsedAt: null,
  createdAt: 0,
  updatedAt: 0,
  ...extra
})

describe('matchSkills', () => {
  const skills = [
    skill('Book a meeting room', 'When I ask to reserve a room in the office calendar'),
    skill('File an expense report', 'Submitting receipts in Expensify'),
    skill('Weekly status email', 'Writing the Friday update to the team')
  ]
  test('finds the skill a task shares words with, best first', () => {
    expect(matchSkills(skills, 'can you book the big meeting room for tomorrow').map((s) => s.name)).toEqual(['Book a meeting room'])
    expect(matchSkills(skills, 'file my expense receipts from the trip').map((s) => s.name)).toEqual(['File an expense report'])
  })
  test('nothing for an unrelated task, or a task sharing one word', () => {
    expect(matchSkills(skills, "what's the weather like")).toEqual([])
    expect(matchSkills(skills, 'a room with a view')).toEqual([])
  })
})

describe('cleanDraft', () => {
  test('tidies and needs a name and steps', () => {
    expect(cleanDraft({ name: '  Book  a room ', when: ' x ', steps: '1. a\r\n2. b ', botId: null, sourceSessionId: null })).toEqual({
      name: 'Book a room',
      when: 'x',
      steps: '1. a\n2. b',
      botId: null,
      sourceSessionId: null
    })
    expect(cleanDraft({ name: ' ', when: '', steps: '1. a', botId: null, sourceSessionId: null })).toBeNull()
    for (const steps of ['  ', '\u200b \u2060\n']) {
      expect(cleanDraft({ name: 'a', when: '', steps, botId: null, sourceSessionId: null })).toBeNull()
    }
  })
})

describe('skills in chat.db', () => {
  test('saved, edited, listed for a bot, counted, deleted; a bot’s go with it', () => {
    const db = freshDb()
    const primary = db.primaryBot()
    const other = db.createBot({ name: 'Researcher' })
    const all = db.saveSkill({ name: 'Everyone', when: 'w', steps: 's', botId: null, sourceSessionId: 'gone' }, 1)!
    const mine = db.saveSkill({ name: 'Researcher only', when: '', steps: 's', botId: other.id, sourceSessionId: null }, 2)!
    // A chat that no longer exists isn't kept as the source.
    expect(all.sourceSessionId).toBeNull()
    expect(db.listSkills(primary.id).map((s) => s.name)).toEqual(['Everyone'])
    expect(new Set(db.listSkills(other.id).map((s) => s.name))).toEqual(new Set(['Everyone', 'Researcher only']))

    db.markSkillUsed(mine.id, 5)
    expect(db.getSkill(mine.id)).toMatchObject({ uses: 1, lastUsedAt: 5 })
    expect(db.listSkills()[0]!.id).toBe(mine.id)

    expect(db.saveSkill({ id: all.id, name: 'Everyone, edited', when: 'w2', steps: 's2', botId: null, sourceSessionId: null }, 9)).toMatchObject({ name: 'Everyone, edited', steps: 's2', updatedAt: 9 })
    expect(db.saveSkill({ id: 'missing', name: 'x', when: '', steps: 's', botId: null, sourceSessionId: null })).toBeUndefined()

    db.deleteBot(other.id)
    expect(db.listSkills().map((s) => s.name)).toEqual(['Everyone, edited'])
    expect(db.deleteSkill(all.id)).toBe(true)
    expect(db.listSkills()).toEqual([])
    db.close()
  })
})

describe('drafting', () => {
  test('the transcript names who spoke and turns step lines into actions', () => {
    const t = recordingTranscript([
      { role: 'user', content: 'Book room 4 for 3pm' },
      {
        role: 'assistant',
        content: ['Opening the calendar.', stepLine({ tool: 'navigate', label: 'Opened calendar.example.com', ok: true }), stepLine({ tool: 'click', label: 'Clicked “Rooms”', ok: false, detail: 'not found' })].join('\n')
      }
    ])
    expect(t).toBe('[User]\nBook room 4 for 3pm\n\n[Assistant]\nOpening the calendar.\n- did: Opened calendar.example.com\n- did: Clicked “Rooms” · not found (failed)')
  })
  test('the reply is read as a draft, or refused', () => {
    expect(parseDraft('Here: {"name":"Book a room","when":"w","steps":"1. a"}', { botId: 'b', sourceSessionId: 's' })).toEqual({
      name: 'Book a room',
      when: 'w',
      steps: '1. a',
      botId: 'b',
      sourceSessionId: 's'
    })
    expect(parseDraft('no json', { botId: null, sourceSessionId: null })).toBeNull()
    expect(parseDraft('{"name": 3}', { botId: null, sourceSessionId: null })).toBeNull()
  })
})

test('find_skill matches words and use_skill counts successful uses', async () => {
  const used: string[] = []
  const meeting = skill('Book a meeting room', 'Reserving a room in the calendar', { steps: '1. Open the calendar' })
  await using t = await connectTools(skillsModule({ list: async () => [meeting], used: async (id) => void used.push(id) }, { text: 'book a meeting room' }))
  expect((await t.call('find_skill', { query: 'book a room' })).text).toContain('Book a meeting room')
  expect((await t.call('use_skill', { id: meeting.id })).text).toContain('1. Open the calendar')
  expect(used).toEqual(['Book a meeting room'])
  expect(t.steps.map((s) => s.label)).toEqual(['Following the skill “Book a meeting room”'])
  expect((await t.call('use_skill', { id: 'Nope' })).isError).toBe(true)
})

describe('Resolve review template', () => {
  const copy = skill('Episodic delivery', 'Our version', { templateId: resolveReview.templateId, id: 'copy', steps: '1. Use episode numbers.' })
  const cases: [string, boolean][] = [
    ['Export a review copy in Resolve', true],
    ['Export an SRT from Resolve', false],
    ['Sync my cameras in Resolve', false],
    ['Do a color grade in DaVinci Resolve', false],
    ['Export a review copy in Premiere', false],
    ['Export a master in DaVinci Resolve', false],
    ['Render a proxy in Resolve', false],
    ['Can you resolve the review comments?', false],
    ['Sync audio in Resolve', false],
    ['Switch from Premiere to Resolve and render a review copy', true],
    ['Export a review copy in Premiere from my Resolve timeline', false],
    ['Open DaVinci Resolve', false],
    ['Please review the export settings in Resolve', false],
    ['I need to resolve a preview issue', false],
    ['Switch to Resolve and render a preview', true],
    ['Export a review copy', false],
    ['Queue a client preview in Resolve', true],
    ['Use DaVinci Resolve to render a review copy and upload it', false],
    ['Render a review copy in Resolve or Premiere', false],
    ['Do not use Resolve to render a review copy', false]
  ]

  test.each(cases)('hint, discovery and exact ID loading agree for "%s"', async (text, fits) => {
    const used: string[] = []
    const access = { list: async () => [copy], used: async (id: string) => void used.push(id) }
    await using t = await connectTools(skillsModule(access, { text }))
    expect(matchSkills([copy], text)).toEqual(fits ? [copy] : [])
    for (const args of [{}, { query: 'Render a review copy in Resolve' }, { query: 'Resolve review export' }]) {
      expect((await t.call('find_skill', args)).text.includes('id=copy')).toBe(fits)
    }
    const loaded = await t.call('use_skill', { id: copy.id })
    expect(loaded.isError).toBe(!fits)
    expect(loaded.text.includes(copy.steps)).toBe(fits)
    expect(used).toEqual(fits ? [copy.id] : [])
  })

  test('prior app context only fills a missing target, never a missing task', () => {
    const previous = 'Open DaVinci Resolve'
    expect(matchSkills([copy], { text: 'Make a review copy of the interview', previous })).toEqual([copy])
    expect(matchSkills([copy], { text: 'Make a review copy in Final Cut', previous })).toEqual([])
    expect(matchSkills([copy], { text: 'Next', previous })).toEqual([])
  })

  test('a new target between discovery and loading invalidates the earlier suggestion', async () => {
    const task = { text: 'Export a review copy in Resolve' }
    await using t = await connectTools(skillsModule({ list: async () => [copy], used: async () => {} }, task))
    expect((await t.call('find_skill', {})).text).toContain(copy.name)
    task.text = 'Switch to Premiere for the review copy'
    expect((await t.call('use_skill', { id: copy.id })).isError).toBe(true)
    expect(t.steps).toEqual([])
  })

  test('explicit browsing finds renamed copies without enabling use or revealing steps', async () => {
    await using t = await connectTools(skillsModule({ list: async () => [copy], used: async () => {} }, { text: 'List my Resolve skills' }))
    const browse = await t.call('find_skill', { browse: true, query: 'DaVinci Resolve' })
    expect(browse.text).toContain(copy.name)
    expect(browse.text).not.toContain(copy.steps)
    expect((await t.call('use_skill', { id: copy.id })).isError).toBe(true)
    expect(t.steps).toEqual([])
  })

  test('template fits unchanged and existing skills survive the migration and restart', () => {
    expect(cleanDraft(resolveReview)).toEqual(resolveReview)
    const path = join(tempDir(), 'chat.db')
    const old = new DatabaseSync(path)
    const before = MIGRATIONS.findIndex((m) => m.includes('add column template_id'))
    for (const migration of MIGRATIONS.slice(0, before)) old.exec(migration)
    old.exec(`pragma user_version = ${before};
      insert into skills (id, name, steps, created_at, updated_at) values ('old', 'Old skill', '1. Old step', 1, 1)`)
    old.close()
    const db = makeDb(path)
    expect(db.getSkill('old')?.steps).toBe('1. Old step')
    expect(db.getSkill('old')?.templateId).toBeUndefined()
    const saved = db.saveSkill(resolveReview)!
    db.saveSkill({ ...saved, templateId: undefined, name: copy.name, steps: copy.steps })
    db.close()
    const reopened = makeDb(path)
    expect(reopened.getSkill(saved.id)).toMatchObject({ templateId: resolveReview.templateId, name: copy.name, steps: copy.steps, sourceSessionId: null })
    reopened.close()
  })
})

test('search misses stay empty and exact IDs distinguish scopes and reject stale or partial IDs', async () => {
  const shared = skill('Book a meeting room', '', { id: 'shared-1' })
  const local = { ...shared, botId: 'bot', id: 'local-1', steps: '1. Book downstairs' }
  let all = [shared, local]
  const used: string[] = []
  await using t = await connectTools(skillsModule({ list: async () => all, used: async (id) => void used.push(id) }, { text: 'Book a meeting room' }))
  expect((await t.call('find_skill', { query: 'nonsense' })).text).not.toContain(shared.name)
  const choices = await t.call('find_skill', {})
  expect(choices.text).toContain('id=shared-1, scope=every bot')
  expect(choices.text).toContain('id=local-1, scope=this bot')
  expect((await t.call('use_skill', { id: 'local' })).isError).toBe(true)
  expect((await t.call('use_skill', { id: shared.name })).isError).toBe(true)
  expect((await t.call('use_skill', { id: local.id })).text).toContain(local.steps)
  all = [shared]
  expect((await t.call('use_skill', { id: local.id })).isError).toBe(true)
  expect(used).toEqual([local.id])
})

describe('DaVinci Resolve app guide', () => {
  const guide = skill('My editing workflow', 'For this series', { templateId: resolveGuide.templateId, id: 'guide', steps: resolveGuide.steps })
  const tasks = [
    ['Relink offline media in Resolve', 'Media', 'source timecode'],
    ['Assemble a rough cut in DaVinci', 'Cut', 'Source Tape'],
    ['How do I sync my cameras in Resolve?', 'Edit', 'multicam'],
    ['Resolve Fusion screen replacement', 'Fusion', 'Planar Tracker'],
    ['Resolve color grading', 'Color', 'vectorscope'],
    ['Mix dialogue and music in Resolve', 'Fairlight', 'loudness'],
    ['Export the French SRT in Resolve', 'Deliver', 'excerpt-relative']
  ] as const

  test.each(tasks)('%s loads the relevant chapter with common instructions', async (text, page, term) => {
    expect(matchSkills([guide], text)).toEqual([guide])
    await using t = await connectTools(skillsModule({ list: async () => [guide], used: async () => {} }, { text }))
    expect((await t.call('find_skill', { query: text })).text).toContain('id=guide')
    const result = await t.call('use_skill', { id: guide.id, pages: [page] })
    expect(result.text).toContain('## General')
    expect(result.text).toContain(term)
    expect(result.text.match(/^## .+$/gm)).toEqual(['## General', '## ' + page])
  })

  test('keeps all pages, including personal changes, with full-text fallback', () => {
    expect(cleanDraft(resolveGuide)).toEqual(resolveGuide)
    const parts = splitResolveGuide(resolveGuide.steps)!
    expect(parts).toHaveLength(8)
    expect(joinResolveGuide(parts)).toBe(resolveGuide.steps)
    parts[0] += '\nUse my brand assets.'
    parts[resolvePages.indexOf('Color')] += '\nMatch the reference still.'
    const edited = joinResolveGuide(parts)
    const selected = resolveInstructions(edited, ['color', 'Edit'])
    expect(selected).toContain('Use my brand assets.')
    expect(selected).toContain('Match the reference still.')
    expect(selected).toContain('## Edit')
    expect(selected).not.toContain('## Deliver')
    expect(resolveInstructions(edited)).toBe(edited)
    expect(resolveInstructions(edited, ['other'])).toBe(edited)
    expect(resolveInstructions('Custom steps', ['Edit'])).toBe('Custom steps')
  })

  test('general guidance handles new tasks and respects app changes and narrower skills', () => {
    expect(matchSkills([guide], 'Show me a feature in DaVinci Resolve')).toEqual([guide])
    expect(matchSkills([guide], { text: 'Now add subtitles', previous: 'Cut a trailer in Resolve' })).toEqual([guide])
    for (const text of ['Resolve this merge conflict', 'Tell me about Leonardo da Vinci', 'Grade this in Premiere', 'List my Resolve skills', 'Open Resolve or Premiere']) {
      expect(matchSkills([guide], text)).toEqual([])
    }
    const review = { ...guide, ...resolveReview, id: 'preview' }
    expect(matchSkills([guide, review], 'Export a review copy in Resolve')).toEqual([review, guide])
    expect(matchSkills([guide, review], 'Export a master in Resolve')).toEqual([guide])
  })
})
