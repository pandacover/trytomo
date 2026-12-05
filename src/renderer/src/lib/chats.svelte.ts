// The job list, as the sidebar and the search modal both show it: pinned jobs, the jobs that need
// the user, the ones a reply runs in (Working), and the rest (Settled). See sections.ts. (Jobs
// replace chats; a job opens on its thread, which is the chat it was.)
import type { Job, ListedSession } from '@shared/types'
import { sectionsOf, type Need, type Sections } from './sections'
import { app } from './store.svelte'

export type { Need }

/** A row: a job and its thread. */
export interface Entry {
  /** The thread's id, which drafts are kept under. */
  key: string
  title: string
  session: ListedSession
  job: Job
  draft: boolean
}

export const entries = (): Entry[] => {
  const threads = new Map(app.sessions.map((s) => [s.id, s]))
  return app.jobs.flatMap((job) => {
    const session = job.threadId ? threads.get(job.threadId) : undefined
    return session ? [{ key: session.id, title: job.title, session, job, draft: app.hasDraft(session.id) }] : []
  })
}

/** The list in its sections, with why each job in the main section needs the user. */
export const sections = (list: Entry[] = entries()): Sections<Entry> & { needs: Map<string, Need> } =>
  sectionsOf({
    entries: list,
    threads: app.sessions,
    openId: app.view?.session.id ?? null,
    waitingIn: [...(app.computerWait ? [app.computerWait.sessionId] : []), ...app.asks.map((x) => x.sessionId)],
    draftAt: (key) => app.drafts.get(key)?.at,
    // A minute's clock: a quiet job moves to Settled once its hour is up, without anything else changing.
    now: app.minute
  })

/** What a need reads as, for a row's badge and the search modal. */
export const NEED_LABELS: Record<Need, string> = {
  waiting: 'Needs your OK',
  draft: 'Unsent draft',
  paused: 'Paused',
  failed: 'Failed',
  unread: 'New'
}

/** Opens a row: its job's thread. */
export const openEntry = (e: Entry) => app.openJob(e.job)

/**
 * A job's status as one glyph (components/StatusGlyph.svelte). A job that waits on the user is a
 * question (an ask, a secret, a computer step to show) or an approval; the label is the glyph's
 * tooltip and aria-label, never shown as text beside it.
 */
export type Glyph = 'ask' | 'approval' | 'paused' | 'failed' | 'unread'

export const glyphOf = (need: Need | null | undefined, jobId: string): { glyph: Glyph; label: string } | null => {
  if (need === 'paused') return { glyph: 'paused', label: 'Paused: waiting for you to continue' }
  if (need === 'failed') return { glyph: 'failed', label: 'The last reply failed' }
  if (need === 'unread') return { glyph: 'unread', label: 'New since you last looked' }
  if (need !== 'waiting') return null
  const inJob = (sessionId: string) => app.sessions.find((t) => t.id === sessionId)?.jobId === jobId
  const asked = app.asks.find((x) => inJob(x.sessionId))
  if (asked) return { glyph: 'ask', label: asked.kind === 'secret' ? `Asks you for ${asked.label}` : 'A question waits for you' }
  if (app.computerWait?.kind === 'teach' && inJob(app.computerWait.sessionId)) return { glyph: 'ask', label: 'A step waits for you' }
  return { glyph: 'approval', label: NEED_LABELS.waiting }
}

/**
 * A bot that waits for the user, as one glyph for the roster: a question (an ask, a secret, a step
 * to show) in one of its threads, else an approval. The label is the glyph's tooltip.
 */
export const botWaitGlyph = (botId: string): { glyph: Glyph; label: string } => {
  const ofBot = (sessionId: string) => app.sessions.find((t) => t.id === sessionId)?.botId === botId
  const asked = app.asks.find((x) => ofBot(x.sessionId))
  if (asked) return { glyph: 'ask', label: asked.kind === 'secret' ? `Waiting for you: asks for ${asked.label}` : 'Waiting for you: a question' }
  if (app.computerWait?.kind === 'teach' && ofBot(app.computerWait.sessionId)) return { glyph: 'ask', label: 'Waiting for you: a step to show' }
  return { glyph: 'approval', label: 'Waiting for you: needs your OK' }
}
