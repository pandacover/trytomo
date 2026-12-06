// The usage tables of chat.db (see the migration in services/Db.ts): reply runs and paused
// replies. (usage_samples, the plan meter's readings, is no longer written.) Spread into the Db API.
import type { Sql } from '../services/sql'
import type { UsagePause } from '@shared/usage'

export interface NewRun {
  sessionId: string
  messageId: string | null
  auth: 'login' | 'apiKey' | null
  model: string | null
  startedAt: number
  endedAt: number
  cost: number
}

type PauseRow = { message_id: string; session_id: string; win: string | null; resets_at: number | null; resume_at: number; created_at: number }
const toPause = (r: PauseRow): UsagePause => ({
  messageId: r.message_id,
  sessionId: r.session_id,
  window: r.win,
  resetsAt: r.resets_at,
  resumeAt: r.resume_at,
  createdAt: r.created_at
})

export const usageRows = ({ all, one, run }: Pick<Sql, 'all' | 'one' | 'run'>) => ({
  addUsageRun: (r: NewRun) => {
    run(
      'insert into usage_runs (session_id, message_id, auth, model, started_at, ended_at, cost) values (?, ?, ?, ?, ?, ?, ?)',
      r.sessionId,
      r.messageId,
      r.auth,
      r.model,
      r.startedAt,
      r.endedAt,
      Number.isFinite(r.cost) ? r.cost : 0
    )
  },
  /** Dollars of runs since `since`, leaving out runs with `notAuth` (a plan's replies aren't billed by the dollar). */
  usageCost: (since: number, notAuth: string): number =>
    one<{ c: number | null }>("select sum(cost) as c from usage_runs where ended_at >= ? and coalesce(auth, '') != ?", since, notAuth)?.c ?? 0,
  setUsagePause: (p: UsagePause) => {
    run(
      `insert into usage_pauses (message_id, session_id, win, resets_at, resume_at, created_at) values (?, ?, ?, ?, ?, ?)
       on conflict(message_id) do update set win = excluded.win, resets_at = excluded.resets_at, resume_at = excluded.resume_at, created_at = excluded.created_at`,
      p.messageId,
      p.sessionId,
      p.window,
      p.resetsAt,
      p.resumeAt,
      p.createdAt
    )
  },
  usagePause: (messageId: string): UsagePause | null => {
    const r = one<PauseRow>('select * from usage_pauses where message_id = ?', messageId)
    return r ? toPause(r) : null
  },
  usagePauses: (): UsagePause[] => all<PauseRow>('select * from usage_pauses order by resume_at').map(toPause),
  /** Removes a pause; true when there was one. */
  deleteUsagePause: (messageId: string): boolean => Number(run('delete from usage_pauses where message_id = ?', messageId).changes) > 0
})
