// Only the user edits skills. Bot-specific skills cascade on bot deletion. Only skills without a group or bot scope are shared globally.
import { randomUUID } from 'node:crypto'
import type { Sql } from './sql'
import type { Skill, SkillDraft } from '@shared/skills'

export const SKILLS_MIGRATION = `create table skills (
    id text primary key,
    name text not null,
    when_to_use text not null default '',
    steps text not null,
    bot_id text references bots(id) on delete cascade,
    source_session_id text references sessions(id) on delete set null,
    uses integer not null default 0,
    last_used_at integer,
    created_at integer not null,
    updated_at integer not null
  );
  create index skills_bot on skills(bot_id);`

export const GROUP_SKILLS_MIGRATION = `
  alter table skills add column group_id text references sessions(id) on delete cascade
    check (group_id is null or bot_id is null);
  create index skills_group on skills(group_id);`

interface SkillRow {
  group_id: string | null
  id: string
  name: string
  template_id: Skill['templateId'] | null
  when_to_use: string
  steps: string
  bot_id: string | null
  source_session_id: string | null
  uses: number
  last_used_at: number | null
  created_at: number
  updated_at: number
}

const toSkill = (r: SkillRow): Skill => ({
  id: r.id,
  ...(r.template_id ? { templateId: r.template_id } : {}),
  name: r.name,
  when: r.when_to_use,
  steps: r.steps,
  botId: r.bot_id,
  ...(r.group_id ? { groupId: r.group_id } : {}),
  sourceSessionId: r.source_session_id,
  uses: r.uses,
  lastUsedAt: r.last_used_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

export const makeSkillsDb = ({ all, one, run }: Pick<Sql, 'all' | 'one' | 'run'>) => {
  const getSkill = (id: string) => {
    const r = one<SkillRow>('select * from skills where id = ?', id)
    return r ? toSkill(r) : undefined
  }
  return {
    listSkills: (botId?: string): Skill[] =>
      (botId === undefined
        ? all<SkillRow>('select * from skills order by uses desc, updated_at desc')
        : all<SkillRow>('select * from skills where group_id is null and (bot_id is null or bot_id = ?) order by uses desc, updated_at desc', botId)
      ).map(toSkill),
    // Rank by name and description. Fetch steps only for skills a speaker will use.
    groupSkillCatalog: (groupId: string, members: string[]) =>
      all<Pick<Skill, 'id' | 'name' | 'when' | 'templateId' | 'botId' | 'groupId'>>(
        `select id, name, when_to_use as "when", template_id as templateId, bot_id as botId, group_id as groupId
           from skills where group_id = ? or (group_id is null and (bot_id is null or bot_id in (select value from json_each(?))))
           order by group_id is null, uses desc, updated_at desc`, groupId, JSON.stringify(members)
      ),
    getSkill,
    saveSkill: (d: SkillDraft, now = Date.now()): Skill | undefined => {
      if (d.groupId !== undefined && (d.botId || !one("select 1 from sessions where id = ? and kind = 'group'", d.groupId)))
        throw new Error('Choose an existing group or a single bot for this skill.')
      if (d.id) {
        const changed = run(
          'update skills set name = ?, when_to_use = ?, steps = ?, bot_id = ?, group_id = ?, updated_at = ? where id = ?',
          d.name,
          d.when,
          d.steps,
          d.botId,
          d.groupId ?? null,
          now,
          d.id
        )
        return Number(changed.changes) > 0 ? getSkill(d.id) : undefined
      }
      const id = randomUUID()
      // The chat it came from may be gone already.
      const source = d.sourceSessionId && one('select 1 from sessions where id = ?', d.sourceSessionId) ? d.sourceSessionId : null
      run(
        'insert into skills (id, template_id, name, when_to_use, steps, bot_id, group_id, source_session_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id,
        d.templateId ?? null,
        d.name,
        d.when,
        d.steps,
        d.botId,
        d.groupId ?? null,
        source,
        now,
        now
      )
      return getSkill(id)
    },
    deleteSkill: (id: string) => Number(run('delete from skills where id = ?', id).changes) > 0,
    markSkillUsed: (id: string, now = Date.now()) => void run('update skills set uses = uses + 1, last_used_at = ? where id = ?', now, id)
  }
}
