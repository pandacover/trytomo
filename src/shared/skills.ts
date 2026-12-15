// Saved skills can start from a recording, a template or a blank form. Only the user saves
// them, since their steps can come from untrusted web pages and return in future prompts.
import { RESOLVE_REVIEW_ID, resolveReview } from './resolveReview'
import { matchesResolveGuide, matchesResolveReview } from './resolveMatching'
import { RESOLVE_GUIDE_ID, resolveGuide } from './resolveGuide'

export const skillTemplates = [resolveGuide, resolveReview] as const
export const skillTemplate = (id: unknown) => skillTemplates.find((template) => template.templateId === id)

export interface Skill {
  id: string
  /** Stable across edits. Older, recorded and handwritten skills have no template. */
  templateId?: typeof RESOLVE_REVIEW_ID | typeof RESOLVE_GUIDE_ID
  /** Short and specific: "Book a meeting room", "File an expense report". */
  name: string
  /** When to use it: the kind of task it fits, in a sentence. */
  when: string
  /** Saved Markdown instructions, including any editable pages of an app guide. */
  steps: string
  /** Group and bot scopes are exclusive. Without either scope a skill is for every bot. */
  botId: string | null
  groupId?: string
  /** The chat it was recorded in (gone if that chat was deleted). */
  sourceSessionId: string | null
  uses: number
  lastUsedAt: number | null
  createdAt: number
  updatedAt: number
}

/** A skill being reviewed before it is saved (a new one has no id). */
export interface SkillDraft {
  id?: string
  templateId?: Skill['templateId']
  name: string
  when: string
  steps: string
  botId: string | null
  groupId?: string
  sourceSessionId: string | null
}

export const SKILL_NAME_CHARS = 80
export const SKILL_WHEN_CHARS = 400
export const SKILL_STEPS_CHARS = 8000
export const skillStepsLimit = (id: Skill['templateId']) => id === RESOLVE_GUIDE_ID ? 24_000 : SKILL_STEPS_CHARS

// A model can return only zero-width formatting marks. Keep these marks
// inside real text, where they can be significant for writing systems.
export const hasSkillText = (text: string) => /[^\s\p{Cf}]/u.test(text)

/** A draft cut to the limits, with its text tidied; null when a part the skill needs is empty. */
export const cleanDraft = (d: SkillDraft): SkillDraft | null => {
  const name = d.name.replace(/\s+/g, ' ').trim().slice(0, SKILL_NAME_CHARS)
  const when = d.when.replace(/\s+/g, ' ').trim().slice(0, SKILL_WHEN_CHARS)
  const steps = d.steps.replace(/\r\n/g, '\n').trim().slice(0, skillStepsLimit(d.templateId))
  if (!hasSkillText(name) || !hasSkillText(steps)) return null
  return {
    ...(d.id ? { id: d.id } : {}),
    ...(skillTemplate(d.templateId) ? { templateId: d.templateId } : {}),
    ...(d.groupId ? { groupId: d.groupId } : {}),
    name, when, steps, botId: d.botId, sourceSessionId: d.templateId ? null : d.sourceSessionId
  }
}

// A shared copy overlaps every bot. Allow separate customizations for disjoint bots.
export const existingTemplate = (skills: readonly Skill[], draft: SkillDraft) =>
  draft.templateId && skills.find((s) =>
    s.id !== draft.id && s.templateId === draft.templateId && s.groupId === draft.groupId && (!s.botId || !draft.botId || s.botId === draft.botId)
  )

/** Task text comes from the reply's own thread. A tool's search query cannot change the target. */
export interface SkillTask {
  text: string
  previous?: string
}

export const skillEligible = (s: Pick<Skill, 'templateId'>, task: SkillTask) =>
  !s.templateId ||
  (s.templateId === RESOLVE_GUIDE_ID && matchesResolveGuide(task.text, task.previous)) ||
  (s.templateId === RESOLVE_REVIEW_ID && matchesResolveReview(task.text, task.previous))

const STOP = new Set(
  'the and for with that this from into your you are was were have has had not but can will just then than them they their there what when where which who how why its about over also some more most such only own same very a an to of in on at by or as is it be do if me my we our us so up out'.split(' ')
)

/** The words of `s` worth matching on: lower case, three letters or more, common words left out. */
export const words = (s: string): Set<string> =>
  new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)).map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w)))

/**
 * Template copies match by task. Other saved skills rank by how much of their name and
 * description the request shares, with name words counting double.
 */
export const matchSkills = <S extends Pick<Skill, 'name' | 'when' | 'templateId'>>(skills: readonly S[], task: string | SkillTask, limit = 3): S[] => {
  const request = typeof task === 'string' ? { text: task } : task
  const asked = words(request.text)
  if (asked.size === 0) return []
  return skills
    .map((s) => {
      // The editable title and description can change completely without changing the intended app.
      if (s.templateId) return { s, hits: 0, score: !skillEligible(s, request) ? 0 : s.templateId === RESOLVE_GUIDE_ID ? 0.9 : 1 }
      const name = [...words(s.name)]
      const when = [...words(s.when)].filter((w) => !name.includes(w))
      const inName = name.filter((w) => asked.has(w)).length
      const inWhen = when.filter((w) => asked.has(w)).length
      const hits = inName * 2 + inWhen
      const total = name.length * 2 + when.length
      // Two words in common at least, or the whole of a one-word name: one shared word is chance.
      const enough = inName + inWhen >= 2 || (name.length === 1 && inName === 1)
      return { s, hits, score: total === 0 || !enough ? 0 : hits / total }
    })
    .filter((m) => m.score >= 0.2)
    .sort((a, b) => b.score - a.score || b.hits - a.hits)
    .slice(0, limit)
    .map((m) => m.s)
}

/** Only the desktop window can request a demonstration. Live updates contain counts, never control text. */
export type DemonstrationAction = 'start' | 'status' | 'review' | 'discard'
export interface DemonstrationStatus {
  phase: 'idle' | 'recording' | 'stopped'
  count: number
  skipped: number
  notice?: string
  draft?: SkillDraft
}
