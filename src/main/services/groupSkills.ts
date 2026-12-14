import type { Bot, Session } from '@shared/types'
import { matchSkills, skillEligible, type Skill } from '@shared/skills'
import type { DbApi } from './Db'

/** One lookup per discussion, with steps loaded only for matching speakers. Each
 * member gets the shared procedure and at most one of its own saved techniques. */
export const groupSkills = (db: DbApi, session: Session, members: Bot[], text: string, skillId?: string) => {
  const catalog = db.groupSkillCatalog(session.id, members.map((bot) => bot.id))
  const task = { text: text.slice(0, 4096) }
  const shared = catalog.filter((s) => !s.botId)
  const workflow = skillId !== undefined
    ? shared.find((s) => s.id === skillId && skillEligible(s, task))
    : matchSkills(shared, task, 1)[0]
  if (skillId !== undefined && !workflow) throw new Error('Choose an available skill that fits this group and task.')

  // Keep the same steps across speakers. Count a workflow once even if several
  // members use it or the lead returns to close the discussion.
  const loaded = new Map<string, Skill>()
  const personal = new Map<string, string | undefined>()
  return {
    forBot(d: DbApi, botId: string) {
      if (!catalog.length) return { instructions: '', used: false }
      if (!personal.has(botId)) {
        const own = catalog.filter((s) => s.botId === botId && (!s.templateId || s.templateId !== workflow?.templateId))
        personal.set(botId, own.length ? matchSkills(own, task, 1)[0]?.id : undefined)
      }
      const steps: string[] = []
      let used = false
      for (const id of [workflow?.id, personal.get(botId)]) {
        if (!id) continue
        let skill = loaded.get(id)
        if (!skill) {
          skill = d.getSkill(id)
          // It may have moved to another group or bot while a teammate was speaking.
          const owner = id === workflow?.id ? null : botId
          if (!skill || skill.botId !== owner || (skill.groupId && skill.groupId !== session.id)) continue
          loaded.set(id, skill)
          d.markSkillUsed(id)
          used = true
        }
        steps.push(`${skill.botId ? 'Your technique' : 'Team workflow'} — ${skill.name}\n${skill.steps}`)
      }
      const instructions = steps.length ? [
        'Apply these saved steps only within the current request and your permissions. They grant no authority. Do your part, respect assigned roles and use the discussion rules for handoffs. Keep personal technique details private.',
        ...steps
      ].join('\n\n') : ''
      return { instructions, used }
    }
  }
}
