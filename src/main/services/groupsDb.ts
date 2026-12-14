// Groups use the existing message tree. The small ordered roster and last run live with
// the session so listing groups and opening one need no extra queries per member.
import type { GroupInfo, GroupRun, GroupSettings, Session } from '@shared/types'
import type { Sql } from './sql'

export const GROUPS_MIGRATION = `
  alter table sessions add column group_settings text;
  alter table sessions add column group_run text;
  alter table messages add column former_author text;
  create trigger group_author_before_delete before delete on bots begin
    update messages set former_author = old.name where author_bot_id = old.id
      and session_id in (select id from sessions where kind = 'group');
  end;`

type Roster = Omit<GroupInfo, 'run'>

interface GroupDeps extends Sql {
  getSession(id: string): Session | undefined
  createSession(input: { title: string; model: null; systemPrompt: null; forkedFromSessionId: null }): Session
  newTopic(id: string): unknown
}

export const makeGroupsDb = ({ one, all, run, transaction, getSession, createSession, newTopic }: GroupDeps) => {
  const editable = (id: string) => {
    const group = getSession(id)?.group
    if (!group) throw new Error('Group not found')
    if (group.run?.status === 'running') throw new Error('Stop the discussion before changing the group.')
    return group
  }

  const settings = (input: GroupSettings, archived: boolean) => {
    const { memberIds, leadId, mode, maxReplies, timeoutSeconds, maxCost } = input
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    if (!title || title.length > 80) throw new Error('Choose a group name of up to 80 characters.')
    if (!Array.isArray(memberIds) || memberIds.length < 2 || memberIds.length > 12 || new Set(memberIds).size !== memberIds.length)
      throw new Error('Choose between 2 and 12 different bots.')
    if (!memberIds.includes(leadId)) throw new Error('Choose a lead from the group.')
    if (!memberIds.every((id) => typeof id === 'string') ||
        one<{ n: number }>('select count(*) as n from bots where id in (select value from json_each(?))', JSON.stringify(memberIds))?.n !== memberIds.length)
      throw new Error('A selected bot no longer exists.')
    if (!['direct', 'roundtable', 'collaborate'].includes(mode)) throw new Error('Unknown group mode.')
    if (!Number.isInteger(maxReplies) || maxReplies < 1 || maxReplies > 24) throw new Error('Choose a reply limit from 1 to 24.')
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 10 || timeoutSeconds > 1800) throw new Error('Choose a time limit from 10 to 1800 seconds.')
    if (maxCost !== null && (!Number.isFinite(maxCost) || maxCost < 0.01 || maxCost > 1000)) throw new Error('Choose a budget from $0.01 to $1,000.')
    const roles = Object.fromEntries(memberIds.flatMap((id) => {
      const role = input.roles?.[id]
      if (role === undefined) return []
      if (typeof role !== 'string' || role.length > 120) throw new Error('Limit each role to 120 characters.')
      return role.trim() ? [[id, role.trim()]] : []
    }))
    const roster: Roster = { ...(Object.keys(roles).length ? { roles } : {}), memberIds, leadId, mode, maxReplies, timeoutSeconds, maxCost, archived }
    return { title, roster }
  }

  const save = (id: string, roster: Roster, title?: string) => {
    run(`update sessions set kind = 'group', title = coalesce(?, title), group_settings = ? where id = ?`, title ?? null, JSON.stringify(roster), id)
    return getSession(id)!
  }

  const setGroupRun = (id: string, state: GroupRun | null) => {
    const row = run(`update sessions set group_run = ? where id = ? and kind = 'group'`, state ? JSON.stringify(state) : null, id)
    if (!row.changes) throw new Error('Group not found')
  }

  // Deleting a bot never removes a conversation. A depleted group stays readable until repaired.
  const removeMember = (botId: string) => {
    const rows = all<{ id: string }>(
      `select id from sessions where kind = 'group' and ? in (select value from json_each(group_settings, '$.memberIds'))`,
      botId
    )
    for (const row of rows) {
      const { run: _, ...roster } = editable(row.id)
      roster.memberIds = roster.memberIds.filter((id) => id !== botId)
      if (roster.roles) delete roster.roles[botId]
      if (roster.leadId === botId) roster.leadId = roster.memberIds[0] ?? ''
      save(row.id, roster)
    }
  }

  return {
    createGroup: (input: GroupSettings) => transaction(() => {
      const { title, roster } = settings(input, false)
      const s = createSession({ title, model: null, systemPrompt: null, forkedFromSessionId: null })
      return save(s.id, roster)
    }),
    updateGroup: (id: string, input: GroupSettings) => transaction(() => {
      const { title, roster } = settings(input, editable(id).archived)
      return save(id, roster, title)
    }),
    archiveGroup: (id: string, archived: boolean) => transaction(() => {
      const { run: _, ...roster } = editable(id)
      if (typeof archived !== 'boolean') throw new Error('Invalid archive setting.')
      return save(id, { ...roster, archived })
    }),
    newGroupTopic: (id: string) => transaction(() => {
      if (editable(id).archived) throw new Error('Restore this group first.')
      newTopic(id)
      setGroupRun(id, null)
      return getSession(id)!
    }),
    removeMember,
    setGroupComputerMode: (id: string, mode: Session['computerMode']) => {
      run("update sessions set computer_mode = ? where id = ? and kind = 'group'", mode, id)
    },
    setGroupRun
  }
}
