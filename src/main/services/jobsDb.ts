// Sessions are shared job threads, private worker threads, or primary chat.
// via_session_id lets primary chat include legacy turns routed to job threads.
import { randomUUID } from 'node:crypto'
import type { Bot, BotPatch, Effort, Job, JobStatus, JobUsage, Message, MessageStatus, PathNode, Post, Role, Session, WorkerRun, WorkerSettings } from '@shared/types'
import { AVATAR_TINTS } from '@shared/bots'
import { parseContent, type ArtifactBlock } from '@shared/artifacts'
import { cleanModules, cleanRules } from '@shared/rules'
import { isTopicStart } from '../agent/history'
import { type Sql, groupBy, parseJson } from './sql'
import { EFFORTS } from './SettingsStore'

export const PRIMARY_BOT_ID = 'tomo'
const PRIMARY_SESSION_ID = 'tomo-primary'

const NOW = `cast(strftime('%s', 'now') as integer) * 1000`

// Legacy chats become finished jobs with the same IDs. Forks become child jobs.
// seedPrimary fills in settings at startup because SQL cannot read config.json.
export const BOTS_AND_JOBS_MIGRATION = `create table bots (
    id text primary key,
    name text not null,
    avatar text,
    instructions text,
    model text,
    effort text,
    modules text not null default '[]',
    rules text not null default '{}',
    playbook text,
    is_primary integer not null default 0,
    created_at integer not null,
    updated_at integer not null
  );
  create unique index bots_one_primary on bots(is_primary) where is_primary = 1;
  create table jobs (
    id text primary key,
    title text not null,
    status text not null default 'open',
    owner_bot_id text references bots(id) on delete set null,
    parent_job_id text references jobs(id) on delete set null,
    summary text,
    usage text,
    created_at integer not null,
    updated_at integer not null
  );
  create index jobs_by_time on jobs(status, updated_at);
  alter table sessions add column bot_id text references bots(id) on delete set null;
  alter table sessions add column job_id text references jobs(id) on delete cascade;
  alter table sessions add column kind text not null default 'shared';
  create index sessions_job on sessions(job_id);
  alter table messages add column author_bot_id text references bots(id) on delete set null;
  alter table messages add column via_session_id text;
  create index messages_via on messages(via_session_id);

  insert into bots (id, name, avatar, modules, rules, is_primary, created_at, updated_at)
    values ('${PRIMARY_BOT_ID}', 'Tomo', 'mascot', '["browser","computer"]', '{}', 1, ${NOW}, ${NOW});
  insert into jobs (id, title, status, owner_bot_id, created_at, updated_at, usage)
    select s.id, s.title, 'done', '${PRIMARY_BOT_ID}', s.created_at, s.updated_at,
      (select json_object('cost', coalesce(sum(json_extract(m.usage, '$.cost')), 0),
                          'tokens', coalesce(sum(json_extract(m.usage, '$.totalTokens')), 0),
                          'replies', count(*))
         from messages m where m.session_id = s.id and m.role = 'assistant' and m.usage is not null)
    from sessions s;
  update jobs set parent_job_id = (select s.forked_from_session_id from sessions s where s.id = jobs.id)
    where exists (select 1 from sessions s join sessions p on p.id = s.forked_from_session_id where s.id = jobs.id);
  update sessions set bot_id = '${PRIMARY_BOT_ID}', job_id = id, kind = 'shared';
  update messages set author_bot_id = '${PRIMARY_BOT_ID}' where role = 'assistant';
  insert into sessions (id, title, root_id, created_at, updated_at, bot_id, job_id, kind)
    values ('${PRIMARY_SESSION_ID}', 'Tomo', '${PRIMARY_SESSION_ID}-root', ${NOW}, ${NOW}, '${PRIMARY_BOT_ID}', null, 'primary');
  insert into messages (id, session_id, parent_id, role, content, status, created_at)
    values ('${PRIMARY_SESSION_ID}-root', '${PRIMARY_SESSION_ID}', null, 'root', '', 'complete', ${NOW});

  create trigger jobs_follow_title after update of title on sessions
    when new.job_id is not null and new.kind = 'shared' and new.title != old.title
    begin update jobs set title = new.title where id = new.job_id; end;
  create trigger jobs_follow_activity after update of updated_at on sessions
    when new.job_id is not null
    begin update jobs set updated_at = max(updated_at, new.updated_at) where id = new.job_id; end;
  create trigger jobs_reopen after insert on messages
    when new.role = 'user'
    begin update jobs set status = 'open' where status != 'open' and id = (select job_id from sessions where id = new.session_id); end;
  create trigger messages_author after insert on messages
    when new.role = 'assistant' and new.author_bot_id is null
    begin update messages set author_bot_id = (select bot_id from sessions where id = new.session_id) where id = new.id; end;`

/** Enable each module on the primary if any legacy chat had it enabled. */
export const BOT_MODULES_MIGRATION = `update bots set modules = (
    select json_group_array(m) from (
      select 'computer' as m where exists (select 1 from sessions where computer_enabled = 1)
      union all
      select 'browser' where exists (select 1 from sessions where browser_enabled = 1)
    )
  ), updated_at = ${NOW} where is_primary = 1;`

// Posts are signed assistant rows in shared threads. Delivered turns are user rows
// signed by the sending bot. A null recipient addresses everyone on the job.
export const WORKERS_MIGRATION = `alter table messages add column post_kind text;
  alter table messages add column post_to text;
  alter table messages add column post_state text;
  create index messages_author on messages(author_bot_id, seq);`

interface BotRow {
  id: string
  name: string
  avatar: string | null
  instructions: string | null
  model: string | null
  effort: string | null
  modules: string
  rules: string
  playbook: string | null
  is_primary: number
  approves_for_user?: string | null
  created_at: number
  updated_at: number
}

interface JobRow {
  id: string
  title: string
  status: string
  owner_bot_id: string | null
  parent_job_id: string | null
  summary: string | null
  approves_for_user: string | null
  usage: string | null
  created_at: number
  updated_at: number
  thread_id: string | null
}

const toBot = (r: BotRow): Bot => ({
  id: r.id,
  name: r.name,
  avatar: r.avatar,
  instructions: r.instructions,
  model: r.model,
  effort: EFFORTS.find((e) => e === r.effort) ?? null,
  modules: cleanModules(parseJson<unknown>(r.modules, [])),
  rules: cleanRules(parseJson<unknown>(r.rules, {})),
  playbook: r.playbook,
  isPrimary: r.is_primary === 1,
  approvesForUser: r.is_primary === 1 ? (r.approves_for_user ?? null) : null,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

const toJob = (r: JobRow): Job => ({
  id: r.id,
  title: r.title,
  status: r.status === 'done' ? 'done' : 'open',
  ownerBotId: r.owner_bot_id,
  parentJobId: r.parent_job_id,
  summary: r.summary,
  approvesForUser: r.approves_for_user ?? null,
  usage: parseJson<JobUsage | null>(r.usage, null),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  threadId: r.thread_id
})

// A job's thread is its first shared one; its bots' own threads are 'worker' sessions.
const JOB_SELECT = `select j.*, (select s.id from sessions s where s.job_id = j.id and s.kind = 'shared' order by s.created_at, s.rowid limit 1) as thread_id from jobs j`

export interface JobsDbDeps extends Sql {
  getSession: (id: string) => Session | undefined
  createSession: (input: { title: string; model: string | null; systemPrompt: string | null; forkedFromSessionId: string | null }) => Session
  forkSession: (sessionId: string, messageId: string) => Session
  deleteSession: (id: string) => { files: string[]; agentSessions: string[] }
  activeLeaf: (session: Session) => string
  activeIds: (session: Session) => readonly string[]
  pathNodes: (session: Session, ids: string[]) => PathNode[]
  insertMessage: (m: NewMessage) => Message
  getMessage: (id: string) => Message | undefined
  /** Turns jobOfTurn found no job for by their text; makeDb empties it when jobs or messages are deleted. */
  unmatchedTurns: Set<string>
}

export interface NewMessage {
  sessionId: string
  parentId: string
  role: Role
  content: string
  status: MessageStatus
  model?: string | null
  authorBotId?: string | null
  requestedMode?: Message['requestedMode']
  sourceTurnId?: string
  aboutJobId?: string
  post?: Post | null
}

export const PRIMARY_TURNS = 80

export const makeJobsDb = ({ all, one, run, transaction, getSession, createSession, forkSession, deleteSession, activeLeaf, activeIds, pathNodes, insertMessage, getMessage, unmatchedTurns }: JobsDbDeps) => {
  const primaryBot = (): Bot => {
    const row = one<BotRow>('select * from bots where is_primary = 1')
    if (row) return toBot(row)
    const now = Date.now()
    run(
      `insert into bots (id, name, avatar, modules, rules, is_primary, created_at, updated_at) values (?, 'Tomo', 'mascot', '[]', '{}', 1, ?, ?)
       on conflict(id) do update set is_primary = 1`,
      PRIMARY_BOT_ID,
      now,
      now
    )
    return toBot(one<BotRow>('select * from bots where is_primary = 1')!)
  }

  const getBot = (id: string): Bot | undefined => {
    const row = one<BotRow>('select * from bots where id = ?', id)
    return row ? toBot(row) : undefined
  }

  const primarySession = (): Session =>
    transaction(() => {
      const bot = primaryBot()
      const row = one<{ id: string }>(`select id from sessions where kind = 'primary' and bot_id = ? order by created_at limit 1`, bot.id)
      if (row) return getSession(row.id)!
      const s = createSession({ title: bot.name, model: null, systemPrompt: null, forkedFromSessionId: null })
      run(`update sessions set kind = 'primary', bot_id = ? where id = ?`, bot.id, s.id)
      return getSession(s.id)!
    })

  const getJob = (id: string): Job | undefined => {
    const row = one<JobRow>(`${JOB_SELECT} where j.id = ?`, id)
    return row ? toJob(row) : undefined
  }

  const jobOfSession = (sessionId: string): Job | undefined => {
    const row = one<{ job_id: string | null }>('select job_id from sessions where id = ?', sessionId)
    return row?.job_id ? getJob(row.job_id) : undefined
  }

  const insertJob = (title: string, ownerBotId: string, parentJobId: string | null): string => {
    const id = randomUUID()
    const now = Date.now()
    run(
      `insert into jobs (id, title, status, owner_bot_id, parent_job_id, created_at, updated_at) values (?, ?, 'open', ?, ?, ?, ?)`,
      id,
      title,
      ownerBotId,
      parentJobId,
      now,
      now
    )
    return id
  }

  /** A worker may own the job while the primary answers in its shared thread. */
  const createJob = (input: {
    title: string
    botId: string
    parentJobId?: string | null
    threadBotId?: string
  }): { job: Job; thread: Session } =>
    transaction(() => {
      const id = insertJob(input.title, input.botId, input.parentJobId ?? null)
      const thread = createSession({ title: input.title, model: null, systemPrompt: null, forkedFromSessionId: null })
      run(`update sessions set job_id = ?, bot_id = ?, kind = 'shared' where id = ?`, id, input.threadBotId ?? input.botId, thread.id)
      return { job: getJob(id)!, thread: getSession(thread.id)! }
    })

  /** A bot's own thread on a job, made when `create` and it has none yet. */
  const workerThread = (jobId: string, botId: string, create = false): Session | undefined =>
    transaction(() => {
      const row = one<{ id: string }>(`select id from sessions where job_id = ? and bot_id = ? and kind = 'worker' order by created_at, rowid limit 1`, jobId, botId)
      if (row) return getSession(row.id)
      const job = create ? getJob(jobId) : undefined
      if (!job) return undefined
      const s = createSession({ title: job.title, model: null, systemPrompt: null, forkedFromSessionId: null })
      run(`update sessions set job_id = ?, bot_id = ?, kind = 'worker' where id = ?`, jobId, botId, s.id)
      return getSession(s.id)
    })

  const seqOf = (messageId: string) => one<{ seq: number }>('select seq from messages where id = ?', messageId)?.seq ?? 0

  /** Set `via` for a notice in primary chat. Deliver reports as separate turns. */
  const appendPost = (input: {
    threadId: string
    authorBotId: string
    text: string
    post: Post
    sourceTurnId?: string
    via?: string | null
  }): { message: Message; seq: number } =>
    transaction(() => {
      const thread = getSession(input.threadId)!
      const message = insertMessage({
        sessionId: thread.id,
        parentId: activeLeaf(thread),
        role: 'assistant',
        content: input.text,
        status: 'complete',
        authorBotId: input.authorBotId,
        sourceTurnId: input.sourceTurnId,
        post: input.post
      })
      if (input.via) run('update messages set via_session_id = ? where id = ?', input.via, message.id)
      return { message, seq: seqOf(message.id) }
    })

  interface PostRow {
    id: string
    seq: number
    author_bot_id: string | null
    post_to: string | null
    post_kind: string
    content: string
  }


  const deleteJob = (id: string): { files: string[]; agentSessions: string[] } =>
    transaction(() => {
      const files: string[] = []
      const agentSessions: string[] = []
      for (const { id: thread } of all<{ id: string }>('select id from sessions where job_id = ?', id)) {
        const gone = deleteSession(thread)
        files.push(...gone.files)
        agentSessions.push(...gone.agentSessions)
      }
      run('update jobs set parent_job_id = null where parent_job_id = ?', id)
      run('delete from jobs where id = ?', id)
      return { files, agentSessions }
    })

  /** A new boundary goes between the last reply and any turns waiting under it. */
  const insertBoundary = (sessionId: string, parentId: string, next: string | undefined, kind: 'topic' | 'rollover', content: string): Message => {
    const mark = insertMessage({ sessionId, parentId, role: 'assistant', content, status: 'complete', post: { kind, to: null, state: null } })
    // Undo the trigger's signature. Only an explicit New topic appears in the conversation.
    run('update messages set via_session_id = ?, author_bot_id = null where id = ?', kind === 'topic' ? sessionId : null, mark.id)
    if (next) {
      run('update messages set parent_id = ? where id = ?', mark.id, next)
      run('update messages set active_child_id = ? where id = ?', next, mark.id)
    }
    run('update sessions set memory_rev = null where id = ?', sessionId)
    return { ...mark, authorBotId: null, activeChildId: next ?? null }
  }

  /** Insert after the latest reply, even while streaming. Waiting user turns open the new topic. */
  const newTopic = (primaryId: string, carry = ''): Message | null =>
    transaction(() => {
      const session = getSession(primaryId)
      if (!session) return null
      const ids = activeIds(session)
      let at = ids.length
      let before: Message | undefined
      do {
        if (at === 0) return null
        before = getMessage(ids[--at]!)
      } while (before?.role === 'user')
      if (!before || isTopicStart(before)) return null
      return insertBoundary(session.id, before.id, ids[at + 1], 'topic', carry)
    })

  /** Insert a hidden boundary only if the reply and following turn are still adjacent. */
  const rollOver = (primaryId: string, afterId: string, firstId: string, carry: string): Message | null =>
    transaction(() => {
      const after = getMessage(afterId)
      const first = getMessage(firstId)
      if (!after || !first || after.sessionId !== primaryId || first.parentId !== after.id || after.role !== 'assistant' || after.post) return null
      return insertBoundary(primaryId, after.id, first.id, 'rollover', carry)
    })

  /** Skip off-branch turns. Preserve active-path order when held turns follow a newer divider. */
  const primaryPath = (primaryId: string, limit = PRIMARY_TURNS): PathNode[] => {
    const sent = all<{ id: string; session_id: string; seq: number }>(
      `select id, session_id, seq from messages where via_session_id = ? and (role = 'user' or post_kind is not null) order by seq desc limit ?`,
      primaryId,
      limit
    )
    const order = new Map(sent.map((m) => [m.id, m.seq]))
    const out: Array<{ seq: number; nodes: PathNode[] }> = []
    for (const [sessionId, turns] of groupBy(sent, (m) => m.session_id, (m) => m.id)) {
      const session = getSession(sessionId)
      if (!session) continue
      const ids = activeIds(session)
      // Most queries need only the latest turns. An off-branch turn may require checking all ids.
      const indices: number[] = []
      for (let i = ids.length - 1; i >= 0 && indices.length < turns.length; i--)
        if (order.has(ids[i]!)) indices.push(i)
      indices.reverse()
      const wanted = indices.flatMap((i) => ids.slice(i, i + 2))
      const nodes = new Map(pathNodes(session, [...new Set(wanted)]).map((n) => [n.message.id, n]))
      let floor = 0
      for (const i of indices) {
        const id = ids[i]!
        const own = order.get(id)
        const node = nodes.get(id)
        if (own === undefined || !node) continue
        const seq = session.kind === 'primary' ? (floor = Math.max(floor, own)) : own
        const next = ids[i + 1] === undefined ? undefined : nodes.get(ids[i + 1]!)
        const answered = node.message.role === 'user' && next?.message.role === 'assistant' && !next.message.post
        const jobId = session.kind === 'primary' && node.message.authorBotId && node.message.post?.kind !== 'topic' ? (jobOfTurn(node.message.id)?.id ?? null) : null
        const tagged = (n: PathNode): PathNode => (jobId ? { ...n, jobId } : n)
        out.push({ seq, nodes: answered ? [tagged(node), tagged(next)] : [tagged(node)] })
      }
    }
    return out.sort((a, b) => a.seq - b.seq).flatMap((t) => t.nodes)
  }

  /** Legacy turns lack job IDs. Match the most recent earlier post from the same bot. */
  const jobOfTurn = (messageId: string): { id: string; title: string } | null => {
    const turn = one<{ seq: number; author_bot_id: string | null; post_kind: string | null; content: string; kind: string; about_job_id: string | null; about_title: string | null }>(
      `select m.seq, m.author_bot_id, m.post_kind, m.content, s.kind, m.about_job_id, j.title as about_title
         from messages m join sessions s on s.id = m.session_id left join jobs j on j.id = m.about_job_id where m.id = ?`,
      messageId
    )
    if (!turn?.author_bot_id || !turn.post_kind || turn.kind !== 'primary') return null
    if (turn.about_job_id) return turn.about_title === null ? null : { id: turn.about_job_id, title: turn.about_title }
    // Later posts cannot match an earlier turn, so a miss stays a miss.
    if (unmatchedTurns.has(messageId)) return null
    const row = one<{ id: string; title: string }>(
      `select j.id, j.title from messages m join sessions s on s.id = m.session_id join jobs j on j.id = s.job_id
        where m.author_bot_id = ? and m.seq < ? and m.role = 'assistant' and m.post_kind = ? and m.content = ? and s.kind = 'shared'
        order by m.seq desc limit 1`,
      turn.author_bot_id,
      turn.seq,
      turn.post_kind,
      turn.content
    )
    if (!row) unmatchedTurns.add(messageId)
    return row ?? null
  }

  const listBots = (): Bot[] => all<BotRow>('select * from bots order by is_primary desc, created_at, rowid').map(toBot)

  return {
    primaryBot,
    getBot,
    listBots,
    /** A new worker: no tool modules and default rules until Settings gives it some; the next avatar tint. */
    createBot: (patch: BotPatch): Bot =>
      transaction(() => {
        const id = randomUUID()
        const now = Date.now()
        const count = one<{ n: number }>('select count(*) as n from bots')?.n ?? 0
        const avatar = patch.avatar === undefined || patch.avatar === 'mascot' ? `tint:${AVATAR_TINTS[1 + (count % (AVATAR_TINTS.length - 1))]}` : patch.avatar
        run(
          `insert into bots (id, name, avatar, instructions, model, effort, modules, rules, is_primary, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          id,
          patch.name?.trim() || 'New bot',
          avatar,
          patch.instructions ?? null,
          patch.model ?? null,
          patch.effort ?? null,
          JSON.stringify(cleanModules(patch.modules ?? [])),
          JSON.stringify(cleanRules(patch.rules ?? {})),
          now,
          now
        )
        return getBot(id)!
      }),
    /** Removing a worker leaves its threads and posts readable, without signatures. */
    deleteBot: (id: string): boolean => Number(run('delete from bots where id = ? and is_primary = 0', id).changes) > 0,
    /** Transfer primary chat and the previous primary’s shared threads to the new primary. */
    setPrimary: (id: string) =>
      transaction(() => {
        const old = primaryBot()
        if (old.id === id || !getBot(id)) return
        // Words letting a primary approve for the user were said to that bot: they don't pass to another.
        run('update bots set is_primary = 0, approves_for_user = null, updated_at = ? where id = ?', Date.now(), old.id)
        run('update bots set is_primary = 1, updated_at = ? where id = ?', Date.now(), id)
        run(`update sessions set effort = null where kind = 'primary'`)
        run(`update sessions set bot_id = ? where kind = 'primary' or (kind = 'shared' and job_id is not null and bot_id = ?)`, id, old.id)
      }),
    workerThread,
    recordWorkerRun: (id: string, settings: WorkerRun) => {
      run(`update sessions set worker_run = ? where id = ? and kind = 'worker'`, JSON.stringify(settings), id)
    },
    workerSettings: (id: string): WorkerSettings | undefined => {
      const row = one<{ model: string | null; effort: Effort | null; worker_run: string | null }>(
        `select model, effort, worker_run from sessions where id = ? and kind = 'worker'`, id
      )
      return row && { model: row.model, effort: row.effort, lastRun: parseJson<WorkerRun | null>(row.worker_run, null) }
    },
    /** The bots on a job: its owner, then those with a thread of their own on it, then any that posted there. */
    botsOnJob: (jobId: string): Array<{ botId: string; threadId: string | null }> => {
      const job = getJob(jobId)
      if (!job) return []
      const out = new Map<string, string | null>()
      if (job.ownerBotId) out.set(job.ownerBotId, null)
      for (const r of all<{ id: string; bot_id: string }>(`select id, bot_id from sessions where job_id = ? and kind = 'worker' and bot_id is not null order by created_at, rowid`, jobId))
        if (!out.get(r.bot_id)) out.set(r.bot_id, r.id)
      if (job.threadId)
        for (const r of all<{ a: string }>(`select distinct author_bot_id as a from messages where session_id = ? and post_kind is not null and author_bot_id is not null`, job.threadId))
          if (!out.has(r.a)) out.set(r.a, null)
      return [...out].filter(([b]) => getBot(b)).map(([botId, threadId]) => ({ botId, threadId }))
    },
    appendPost,
    /** A retry may change the title or refer to the same bot by id instead of name. */
    priorPost: (source: string, kind: 'task' | 'message', to: string | null, text: string, { threadId, files }: { threadId?: string; files?: readonly string[] }) => {
      // Each copied attachment has a fresh id and keeps its unique upload path.
      // Match the set on the worker's initial turn, never on the shared post.
      const row = one<{ id: string; job_id: string }>(
        `select m.id, s.job_id from messages m join sessions s on s.id = m.session_id
         where m.source_turn_id = ? and m.role = 'assistant' and m.post_kind = ? and m.post_to is ? and m.content = ?
           and (? is null or m.session_id = ?)
           and (m.post_kind != 'task' or (
             select json_group_array(a.path order by a.path)
             from messages turn join sessions worker on worker.id = turn.session_id
               join attachments a on a.message_id = turn.id
             where turn.source_turn_id = m.source_turn_id and turn.post_kind = 'task'
               and worker.kind = 'worker' and worker.job_id = s.job_id and worker.bot_id = m.post_to
           ) = (select json_group_array(path order by path) from attachments where id in (select value from json_each(?))))
         order by m.seq limit 1`,
        source, kind, to, text, threadId ?? null, threadId ?? null, JSON.stringify(files ?? [])
      )
      return row && { jobId: row.job_id, post: getMessage(row.id)?.post }
    },
    originOfReply: (replyId: string) =>
      one<{ source_turn_id: string | null }>(
        'select turn.source_turn_id from messages reply join messages turn on turn.id = reply.parent_id where reply.id = ?', replyId
      )?.source_turn_id ?? undefined,
    modeSwitch: (replyId: string) =>
      one<{ switched_mode: Post['switchedMode'] | null }>('select switched_mode from messages where id = ?', replyId)?.switched_mode ?? undefined,
    recordModeSwitch: (replyId: string, mode: NonNullable<Post['switchedMode']>) => {
      run('update messages set switched_mode = ? where id = ?', mode, replyId)
      // A handover follows the initiating request back to primary chat. An old job
      // must never change the mode of a newer request or a new topic.
      run(`update sessions set computer_mode = ? where kind = 'primary' and id = (
             select origin.session_id from messages reply
             join messages turn on turn.id = reply.parent_id
             join messages origin on origin.id = turn.source_turn_id and origin.role = 'user' and origin.author_bot_id is null
             where reply.id = ? and not exists (
               select 1 from messages newer where newer.session_id = origin.session_id and newer.seq > origin.seq
                 and ((newer.role = 'user' and newer.author_bot_id is null) or newer.post_kind = 'topic')
             )
           )`, mode, replyId)
    },
    setPostState: (messageId: string, state: Post['state']) => {
      run('update messages set post_state = ? where id = ?', state, messageId)
    },
    seqOf,
    jobOfTurn,
    // Resolve only on demand. Never copy HTML into the model's report or every primary refresh.
    reportArtifacts: (reportId: string): ArtifactBlock[] => {
      const job = jobOfTurn(reportId)
      if (!job) return []
      const row = one<{ content: string }>(
        `select reply.content from messages report
         join sessions worker on worker.job_id = ? and worker.kind = 'worker' and worker.bot_id = report.author_bot_id
         join messages reply on reply.session_id = worker.id and reply.seq < report.seq
         where report.id = ? and report.post_kind = 'report' and reply.role = 'assistant' and reply.post_kind is null
         order by reply.seq desc limit 1`,
        job.id, reportId
      )
      return row ? parseContent(row.content).filter((b): b is ArtifactBlock => b.type === 'artifact' && b.complete) : []
    },
    setTurnJob: (messageId: string, jobId: string) => {
      run('update messages set about_job_id = ? where id = ?', jobId, messageId)
    },
    /** Candidate threads for Chat.drain, which checks the active branch. */
    heldThreads: (): string[] =>
      all<{ id: string }>(
        `select distinct m.session_id as id from messages m left join messages c on c.id = m.active_child_id
          where m.role = 'user' and (c.id is null or c.role = 'user' or c.post_kind is not null)
            and m.session_id not in (select id from sessions where kind = 'group' or (kind = 'worker' and bot_id is null))`
      ).map((r) => r.id),
    /** Posts are delivered in order. The latest bot turn is the recovery cursor. */
    lastBotTurnSeq: (sessionId: string): number =>
      one<{ s: number | null }>(`select max(seq) as s from messages where session_id = ? and role = 'user' and author_bot_id is not null`, sessionId)?.s ?? 0,
    lastPostSeq: (threadId: string, botId: string): number =>
      one<{ s: number | null }>('select max(seq) as s from messages where session_id = ? and author_bot_id = ? and post_kind is not null', threadId, botId)?.s ?? 0,
    /** Only delivered posts count. Held, declined and stopped posts never reached the recipient. */
    postsFor: (threadId: string, botId: string, afterSeq: number, from?: string | null): Array<{ seq: number; message: Message }> =>
      all<{ id: string; seq: number }>(
        `select id, seq from messages where session_id = ? and seq > ? and post_kind is not null and post_state is null
           and author_bot_id is not null and author_bot_id != ? and (post_to = ? or post_to is null) and (? is null or author_bot_id = ?)
         order by seq`,
        threadId,
        afterSeq,
        botId,
        botId,
        from ?? null,
        from ?? null
      ).flatMap((r) => {
        const message = getMessage(r.id)
        return message ? [{ seq: r.seq, message }] : []
      }),
    /** Include stopped requests in bounce detection so retries cannot reset the count. */
    recentPosts: (threadId: string, limit: number): Array<{ from: string; to: string | null; text: string }> =>
      all<PostRow>(
        `select id, seq, author_bot_id, post_to, post_kind, content from messages
          where session_id = ? and post_kind in ('message', 'report') and (post_state is null or post_state = 'stopped')
            and author_bot_id is not null and author_bot_id != coalesce(post_to, '') order by seq desc limit ?`,
        threadId,
        limit
      )
        .reverse()
        .map((r) => ({ from: r.author_bot_id!, to: r.post_to, text: r.content })),
    latestReply: (botId: string): { status: MessageStatus; createdAt: number; sessionId: string } | null => {
      const row = one<{ status: string; created_at: number; session_id: string }>(
        `select status, created_at, session_id from messages where author_bot_id = ? and role = 'assistant' and post_kind is null order by seq desc limit 1`,
        botId
      )
      return row ? { status: row.status as MessageStatus, createdAt: row.created_at, sessionId: row.session_id } : null
    },
    updateBot: (id: string, patch: BotPatch) => transaction(() => {
      const now = Date.now()
      // Changing the primary bot's default in Settings retires a previous composer choice.
      if (patch.effort !== undefined)
        run(`update sessions set effort = null where kind = 'primary' and bot_id = ? and effort is not ?`, id, patch.effort)
      const columns = {
        name: patch.name,
        instructions: patch.instructions,
        model: patch.model,
        effort: patch.effort,
        avatar: patch.avatar,
        modules: patch.modules === undefined ? undefined : JSON.stringify(cleanModules(patch.modules)),
        rules: patch.rules === undefined ? undefined : JSON.stringify(cleanRules(patch.rules))
      }
      for (const [column, value] of Object.entries(columns))
        if (value !== undefined) run(`update bots set ${column} = ?, updated_at = ? where id = ?`, value, now, id)
    }),
    /** Fills in the primary from Settings once: its instructions, model and effort start as today's. */
    seedPrimary: (from: { systemPrompt: string; defaultModel: string; effort: Effort }): boolean => {
      const bot = primaryBot()
      if (bot.instructions !== null) return false
      run(
        'update bots set instructions = ?, model = coalesce(model, ?), effort = coalesce(effort, ?), updated_at = ? where id = ?',
        from.systemPrompt,
        from.defaultModel,
        from.effort,
        Date.now(),
        bot.id
      )
      return true
    },
    /** The bot a thread belongs to; threads from before bots count as the primary's. */
    botOf: (sessionId: string): Bot => {
      const row = one<{ bot_id: string | null; kind: string }>('select bot_id, kind from sessions where id = ?', sessionId)
      const bot = row?.bot_id ? getBot(row.bot_id) : undefined
      // Deleted workers retain readable history, but their tasks cannot acquire the primary's permissions.
      if (!bot && row?.kind === 'worker') throw new Error('The bot assigned to this worker thread was deleted.')
      return bot ?? primaryBot()
    },
    // A direct conversation has a bot but no job. Its history stays independent of delegated work.
    botChat: (botId: string) => transaction(() => {
      const bot = getBot(botId)
      if (!bot || bot.isPrimary) return undefined
      const row = one<{ id: string }>(`select id from sessions where bot_id = ? and job_id is null and kind = 'shared' limit 1`, botId)
      if (row) return getSession(row.id)
      const chat = createSession({ title: bot.name, model: null, systemPrompt: null, forkedFromSessionId: null })
      run('update sessions set bot_id = ? where id = ?', botId, chat.id)
      return getSession(chat.id)
    }),
    primarySession,
    listJobs: (): Job[] => all<JobRow>(`${JOB_SELECT} order by j.updated_at desc`).map(toJob),
    getJob,
    jobOfSession,
    createJob,
    deleteJob,
    setJobStatus: (id: string, status: JobStatus) => {
      run('update jobs set status = ? where id = ?', status, id)
    },
    setJobSummary: (id: string, summary: string | null) => {
      run('update jobs set summary = ? where id = ?', summary, id)
    },
    /** Lets Tomo approve for the user on a job (their words), or hands approvals back to them (null). */
    setJobApprover: (id: string, words: string | null) => {
      run('update jobs set approves_for_user = ? where id = ?', words, id)
    },
    /** Lets Tomo approve for the user everywhere, new jobs and threads included (their words), or stops it (null). */
    setStandingApprover: (words: string | null) => {
      run('update bots set approves_for_user = case when id = ? then ? else null end', primaryBot().id, words)
    },
    refreshJobUsage: (id: string): JobUsage => {
      const row = one<{ cost: number | null; tokens: number | null; replies: number }>(
        `select sum(json_extract(m.usage, '$.cost')) as cost, sum(json_extract(m.usage, '$.totalTokens')) as tokens, count(*) as replies
           from messages m join sessions s on s.id = m.session_id
          where s.job_id = ? and m.role = 'assistant' and m.usage is not null`,
        id
      )
      const usage: JobUsage = { cost: row?.cost ?? 0, tokens: row?.tokens ?? 0, replies: row?.replies ?? 0 }
      run('update jobs set usage = ? where id = ?', JSON.stringify(usage), id)
      return usage
    },
    /** Forks a job's thread from a message into a new job, a child of the first. */
    forkThread: (sessionId: string, messageId: string): Session =>
      transaction(() => {
        const source = getSession(sessionId)!
        const fork = forkSession(sessionId, messageId)
        const parent = source.jobId ? getJob(source.jobId) : undefined
        const id = insertJob(fork.title, source.botId ?? primaryBot().id, parent?.id ?? null)
        const bot = source.botId ?? primaryBot().id
        run(`update sessions set job_id = ?, bot_id = ?, kind = 'shared' where id = ?`, id, bot, fork.id)
        // The copies were made before the fork had a bot to sign them with.
        run(`update messages set author_bot_id = ? where session_id = ? and role = 'assistant' and author_bot_id is null`, bot, fork.id)
        return getSession(fork.id)!
      }),
    markVia: (messageId: string, viaSessionId: string) => {
      run('update messages set via_session_id = ? where id = ?', viaSessionId, messageId)
    },
    primaryPath,
    newTopic,
    rollOver,
    pruneOrphanJobs: (): number => Number(run('delete from jobs where not exists (select 1 from sessions s where s.job_id = jobs.id)').changes)
  }
}
