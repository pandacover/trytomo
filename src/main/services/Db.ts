import { randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { Context, Effect, Layer } from 'effect'
import type {
  Attachment,
  AttachmentKind,
  Message,
  MessageStatus,
  GroupInfo,
  GroupRun,
  PathNode,
  Post,
  Role,
  AudioAnalysis,
  ListedSession,
  Session,
  Usage,
  VideoInfo
} from '@shared/types'
import { EFFORTS, type Effort } from '@shared/models'
import type { ComputerMode } from '@shared/computer'
import { DbError, NotFound, errorMessage } from '../errors'
import { BOTS_AND_JOBS_MIGRATION, BOT_MODULES_MIGRATION, type NewMessage, WORKERS_MIGRATION, makeJobsDb } from './jobsDb'
import { PROGRESS_NOTES_MIGRATION, stuckStore } from './stuckStore'
import { MEMORY_RECORDS_MIGRATION, makeMemoryStore } from './memoryStore'
import { usageRows } from '../usage/rows'
import { RECONCILER_MIGRATION, makeReconcilerDb } from './reconcilerDb'
import { SCHEDULES_MIGRATION, WATCHES_MIGRATION, makeSchedulesDb } from './schedulesDb'
import { GROUP_MEMORY_MIGRATION, makeGroupMemoryDb } from './groupMemoryDb'
import { GROUP_SKILLS_MIGRATION, SKILLS_MIGRATION, makeSkillsDb } from './skillsDb'
import { groupBy, parseJson } from './sql'
import { GROUPS_MIGRATION, makeGroupsDb } from './groupsDb'

export { MEMORY_LIMIT, type MemoryChange } from './memoryStore'

export const MIGRATIONS: string[] = [
  `create table sessions (
    id text primary key,
    title text not null,
    model text,
    system_prompt text,
    root_id text not null,
    forked_from_session_id text,
    created_at integer not null,
    updated_at integer not null
  );
  create table messages (
    seq integer primary key autoincrement,
    id text not null unique,
    session_id text not null references sessions(id) on delete cascade,
    parent_id text,
    active_child_id text,
    role text not null,
    content text not null default '',
    status text not null,
    line_count integer not null default 0,
    model text,
    error text,
    created_at integer not null
  );
  create index messages_session on messages(session_id);
  create index messages_parent on messages(parent_id);
  create table attachments (
    id text primary key,
    message_id text references messages(id) on delete cascade,
    name text not null,
    mime text not null,
    size integer not null,
    kind text not null,
    path text not null,
    created_at integer not null
  );
  create index attachments_message on attachments(message_id);`,
  // Set when a reply stopped mid-line: its last line is partial and a continuation must join it.
  `alter table messages add column tail_partial integer not null default 0;`,
  `alter table sessions add column browser_enabled integer not null default 0;`,
  `alter table messages add column usage text;`,
  `alter table attachments add column analysis text;`,
  // Hand edits to a mood board, per version (the message that wrote it) and board identifier.
  `create table boards (
    message_id text not null references messages(id) on delete cascade,
    identifier text not null,
    data text not null,
    updated_at integer not null,
    primary key (message_id, identifier)
  );`,
  // Pinned chats sit above the rest of the sidebar, in the order they were pinned.
  `alter table sessions add column pinned_at integer;`,
  // A fact is visible between the revision that added it and the one that closed it.
  `create table memory_revisions (
    rev integer primary key autoincrement,
    kind text not null,
    session_id text,
    note text,
    created_at integer not null
  );
  create table memory_facts (
    id integer primary key autoincrement,
    fact text not null,
    added_rev integer not null,
    removed_rev integer,
    created_at integer not null
  );
  create index memory_facts_added on memory_facts(added_rev);
  create index memory_facts_removed on memory_facts(removed_rev);
  alter table sessions add column memory_rev integer;`,
  `alter table sessions add column computer_enabled integer not null default 0;`,
  // Buffer streamed lines separately to avoid rewriting the entire reply per line.
  `create table message_lines (
    message_id text not null references messages(id) on delete cascade,
    idx integer not null,
    text text not null,
    primary key (message_id, idx)
  ) without rowid;`,
  `drop table boards;`,
  // Track the last agent checkpoint for session resumption and branching.
  `alter table messages add column agent_session text;
  alter table messages add column agent_uuid text;
  alter table messages add column agent_cost real;
  create index messages_agent_session on messages(agent_session);`,
  `alter table sessions add column computer_mode text not null default 'do';`,
  // Store checkpoint progress and pause history across restarts.
  `create table progress_notes (
    id integer primary key autoincrement,
    session_id text not null references sessions(id) on delete cascade,
    message_id text not null,
    step integer not null,
    done text not null,
    left_to_do text not null,
    closer text not null,
    verdict text not null,
    confidence real not null,
    created_at integer not null
  );
  create index progress_notes_session on progress_notes(session_id);
  create table stuck_pauses (
    id integer primary key autoincrement,
    session_id text not null references sessions(id) on delete cascade,
    message_id text not null,
    signal text not null,
    step integer not null,
    reason text not null,
    created_at integer not null,
    resumed_at integer
  );
  create index stuck_pauses_message on stuck_pauses(message_id);`,
  MEMORY_RECORDS_MIGRATION,
  // Usage totals must survive chat deletion, so usage_runs deliberately has no session foreign key.
  `create table usage_runs (
    id integer primary key autoincrement,
    session_id text not null,
    message_id text,
    auth text,
    model text,
    started_at integer not null,
    ended_at integer not null,
    cost real not null default 0
  );
  create index usage_runs_ended on usage_runs(ended_at);
  create table usage_samples (
    id integer primary key autoincrement,
    win text not null,
    percent real not null,
    resets_at integer,
    at integer not null,
    source text not null
  );
  create index usage_samples_win on usage_samples(win, at);
  create table usage_pauses (
    message_id text primary key references messages(id) on delete cascade,
    session_id text not null,
    win text,
    resets_at integer,
    resume_at integer not null,
    created_at integer not null
  );
  insert into usage_runs (session_id, message_id, model, started_at, ended_at, cost)
    select session_id, id, model, created_at, created_at, coalesce(json_extract(usage, '$.cost'), 0)
      from messages where role = 'assistant' and usage is not null and json_valid(usage);`,
  // Bots and jobs (see jobsDb.ts): every chat becomes a finished job owned by the primary bot.
  BOTS_AND_JOBS_MIGRATION,
  RECONCILER_MIGRATION,
  // Rules (agent/rules.ts): the computer and browser switches of each chat become the primary bot's modules.
  BOT_MODULES_MIGRATION,
  PROGRESS_NOTES_MIGRATION,
  // Workers (services/Team.ts): bots' posts in a job's shared thread, and each bot's own threads.
  WORKERS_MIGRATION,
  // Existing threads start read.
  `alter table sessions add column read_at integer;
  alter table sessions add column activity_at integer;
  update sessions set read_at = cast(strftime('%s', 'now') as integer) * 1000;`,
  // Reuse paid video transcripts across attachment copies.
  `alter table attachments add column video text;
  alter table attachments add column transcript text;
  alter table jobs add column approves_for_user text;`,
  SCHEDULES_MIGRATION,
  // Standing approval follows the primary bot. Job-specific approval takes precedence.
  `alter table bots add column approves_for_user text;`,
  SKILLS_MIGRATION,
  // Watches (main/watching.ts): schedules whose runs are checks the app makes, waking a bot only on a change.
  WATCHES_MIGRATION,
  // Avoid scanning all messages on every sidebar refresh or reconciler tick.
  `create index if not exists messages_streaming on messages(session_id) where status = 'streaming';
  create index if not exists attachments_path on attachments(path);
  alter table messages add column about_job_id text;`,
  `alter table messages add column requested_mode text;`,
  `alter table skills add column template_id text;`,
  `alter table sessions add column effort text;`,
  GROUPS_MIGRATION,
  GROUP_SKILLS_MIGRATION,
  GROUP_MEMORY_MIGRATION,
  // Look up delivered tasks without scanning every ordinary chat message.
  `create index messages_delivered on messages(session_id, id)
     where role = 'user' and (author_bot_id is not null or post_kind is not null) and via_session_id is null;`,
  // Keep user handovers and the result of each report across restarts. Source turns
  // identify retries of delegation without comparing unrelated conversations.
  `alter table messages add column switched_mode text;
   alter table messages add column report_outcome text;
   alter table messages add column source_turn_id text;
   create index messages_source_turn on messages(source_turn_id) where source_turn_id is not null;`,
  `alter table sessions add column worker_run text;`
]

interface SessionRow {
  id: string
  title: string
  model: string | null
  effort: string | null
  system_prompt: string | null
  root_id: string
  forked_from_session_id: string | null
  computer_mode: string
  pinned_at: number | null
  created_at: number
  updated_at: number
  bot_id: string | null
  job_id: string | null
  kind: string
  read_at: number | null
  activity_at: number | null
  group_settings: string | null
  group_run: string | null
}

interface ListedRow extends SessionRow {
  streaming: number
  last_reply: string | null
  limit_paused: number
}

interface MessageRow {
  id: string
  session_id: string
  parent_id: string | null
  active_child_id: string | null
  role: string
  content: string
  status: string
  line_count: number
  model: string | null
  error: string | null
  usage: string | null
  created_at: number
  author_bot_id: string | null
  former_author: string | null
  post_kind: string | null
  post_to: string | null
  post_state: string | null
  requested_mode: ComputerMode | null
  switched_mode: ComputerMode | null
  report_outcome: MessageStatus | null
}

interface AttachmentRow {
  id: string
  message_id: string | null
  name: string
  mime: string
  size: number
  kind: string
  path: string
  created_at: number
  analysis: string | null
  video: string | null
}

export interface StoredAttachment extends Attachment {
  path: string
}

/** A message as an exported log has it (logExport.ts): where it ran in the agent runtime, and its files on disk. */
export interface LoggedMessage extends Message {
  agentSession: string | null
  agentUuid: string | null
  /** The conversation the user sent it to, when that isn't this thread (the primary's). */
  viaSessionId: string | null
  files: StoredAttachment[]
}

const toSession = (r: SessionRow): Session => ({
  id: r.id,
  title: r.title,
  model: r.model,
  effort: EFFORTS.find((e) => e === r.effort) ?? null,
  systemPrompt: r.system_prompt,
  rootId: r.root_id,
  forkedFromSessionId: r.forked_from_session_id,
  computerMode: r.computer_mode === 'teach' ? 'teach' : 'do',
  pinnedAt: r.pinned_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  botId: r.bot_id,
  jobId: r.job_id,
  kind: r.kind === 'primary' || r.kind === 'worker' || r.kind === 'group' ? r.kind : 'shared',
  ...(r.kind === 'group' ? {
    group: {
      ...JSON.parse(r.group_settings!) as Omit<GroupInfo, 'run'>,
      run: parseJson<GroupRun | null>(r.group_run, null)
    }
  } : {})
})

const toListed = (r: ListedRow): ListedSession => ({
  ...toSession(r),
  state: {
    readAt: r.read_at,
    activityAt: r.activity_at,
    streaming: r.streaming === 1,
    lastReply: (r.last_reply as MessageStatus | null) ?? null,
    limitPaused: r.limit_paused === 1
  }
})

/** How a reply ending makes its thread unread: an interrupted one (the app quit) doesn't. */
const ENDED: ReadonlySet<MessageStatus> = new Set(['complete', 'stopped', 'paused', 'error'])

/** News must sort after the last read, including within the same millisecond. */
const NEWS_AT = 'activity_at = max(?, coalesce(read_at, 0) + 1)'

const toAttachment = (r: AttachmentRow): StoredAttachment => ({
  id: r.id,
  messageId: r.message_id,
  name: r.name,
  mime: r.mime,
  size: r.size,
  kind: r.kind as AttachmentKind,
  path: r.path,
  createdAt: r.created_at,
  analysis: parseJson<AudioAnalysis | null>(r.analysis, null),
  video: parseJson<VideoInfo | null>(r.video, null)
})

const publicAttachment = ({ path: _path, ...a }: StoredAttachment): Attachment => a


export type { NewMessage }

const POST_KINDS = ['task', 'message', 'report', 'topic', 'rollover'] as const
const POST_STATES = ['held', 'declined', 'stopped', 'steered'] as const
const postOf = (r: MessageRow): Post | null => {
  const kind = POST_KINDS.find((k) => k === r.post_kind)
  if (!kind) return null
  return {
    kind, to: r.post_to, state: POST_STATES.find((s) => s === r.post_state) ?? null,
    ...(r.report_outcome ? { outcome: r.report_outcome } : {}),
    ...(r.switched_mode ? { switchedMode: r.switched_mode } : {})
  }
}

export const BUSY_TIMEOUT_MS = 3000

export const makeDb = (file: string) => {
  const db = new DatabaseSync(file)
  // SQLite can roll back automatically. Preserve the original error if rollback fails.
  const rollback = () => {
    if (!db.isTransaction) return
    try {
      db.exec('rollback')
    } catch {}
  }
  const statements = new Map<string, StatementSync>()
  const prepare = (sql: string) => {
    let statement = statements.get(sql)
    if (!statement) statements.set(sql, (statement = db.prepare(sql)))
    return statement
  }
  const all = <T>(sql: string, ...params: SQLInputValue[]) => prepare(sql).all(...params) as unknown as T[]
  const one = <T>(sql: string, ...params: SQLInputValue[]) => prepare(sql).get(...params) as unknown as T | undefined
  /** insertMessage updates the cached branch in place. Other path changes and rollbacks invalidate it. */
  const pathCache = new Map<string, { rootId: string; ids: string[] }>()
  const MOVES_PATH = /active_child_id|parent_id|delete\s+from\s+(messages|sessions)/i
  const unmatchedTurns = new Set<string>()
  const run = (sql: string, ...params: SQLInputValue[]) => {
    // A new row changes no conversation by itself (a message's parent is set to show it apart).
    if (MOVES_PATH.test(sql) && !/^\s*insert\s/i.test(sql)) pathCache.clear()
    if (/delete\s+from\s+(jobs|messages|sessions)/i.test(sql)) unmatchedTurns.clear()
    return prepare(sql).run(...params)
  }

  // Re-entrant: nested calls join the outer transaction (SQLite has no nested BEGIN).
  const transaction = <A>(f: () => A): A => {
    if (db.isTransaction) return f()
    db.exec('begin immediate')
    try {
      const result = f()
      db.exec('commit')
      return result
    } catch (e) {
      rollback()
      pathCache.clear()
      unmatchedTurns.clear()
      throw e
    }
  }

  try {
    // Wait for other writers, including during initialization. Zero deleted data on purge.
    db.exec(`pragma busy_timeout = ${BUSY_TIMEOUT_MS}; pragma journal_mode = wal; pragma foreign_keys = on;
             pragma synchronous = normal; pragma secure_delete = on;`)
    const version = () => one<{ user_version: number }>('pragma user_version')!.user_version
    if (version() < MIGRATIONS.length) {
      // Read the version again under the write lock in case another process just upgraded.
      transaction(() => {
        const start = version()
        if (start >= MIGRATIONS.length) return
        for (const sql of MIGRATIONS.slice(start)) db.exec(sql)
        db.exec(`pragma user_version = ${MIGRATIONS.length}`)
      })
    }
  } catch (e) {
    db.close()
    throw e
  }

  // Transcripts can be large. Only transcriptOf needs to read them into JavaScript.
  const attachmentColumns = 'a.id, a.message_id, a.name, a.mime, a.size, a.kind, a.path, a.created_at, a.analysis, a.video'
  const attachmentsFor = (messageIds: readonly string[]): Map<string, StoredAttachment[]> => {
    if (messageIds.length === 0) return new Map()
    const rows = all<AttachmentRow>(
      `select ${attachmentColumns} from attachments a where message_id in (select value from json_each(?)) order by created_at`,
      JSON.stringify(messageIds)
    )
    return groupBy(rows, (r) => r.message_id!, toAttachment)
  }

  const pendingLines = (ids: string[]): Map<string, string[]> => {
    if (ids.length === 0) return new Map()
    const rows = all<{ message_id: string; text: string }>(
      'select message_id, text from message_lines where message_id in (select value from json_each(?)) order by message_id, idx',
      JSON.stringify(ids)
    )
    return groupBy(rows, (r) => r.message_id, (r) => r.text)
  }

  const joinLines = (r: { content: string; line_count: number }, lines: string[] | undefined) => {
    if (!lines?.length) return r.content
    // Lines in the row already (a continued reply); with none, its content is empty.
    const folded = r.line_count - lines.length
    return (folded > 0 ? [r.content, ...lines] : lines).join('\n')
  }

  const foldLines = (messageId: string) => {
    const lines = pendingLines([messageId]).get(messageId)
    if (!lines) return
    const row = one<{ content: string; line_count: number }>('select content, line_count from messages where id = ?', messageId)
    if (row) run('update messages set content = ? where id = ?', joinLines(row, lines), messageId)
    run('delete from message_lines where message_id = ?', messageId)
  }

  const toMessages = (rows: MessageRow[], atts = attachmentsFor(rows.map((r) => r.id))): Message[] => {
    const lines = pendingLines(rows.filter((r) => r.line_count > 0 && r.role === 'assistant').map((r) => r.id))
    return rows.map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      parentId: r.parent_id,
      activeChildId: r.active_child_id,
      role: r.role as Role,
      content: joinLines(r, lines.get(r.id)),
      status: r.status as MessageStatus,
      lineCount: r.line_count,
      model: r.model,
      error: r.error,
      createdAt: r.created_at,
      attachments: (atts.get(r.id) ?? []).map(publicAttachment),
      usage: parseJson<Usage | null>(r.usage, null),
      authorBotId: r.author_bot_id,
      ...(r.former_author ? { formerAuthor: r.former_author } : {}),
      ...(r.requested_mode ? { requestedMode: r.requested_mode } : {}),
      post: postOf(r)
    }))
  }

  const getSession = (id: string): Session | undefined => {
    const row = one<SessionRow>('select * from sessions where id = ?', id)
    return row ? toSession(row) : undefined
  }

  const getMessage = (id: string): Message | undefined => {
    const row = one<MessageRow>('select * from messages where id = ?', id)
    return row ? toMessages([row])[0] : undefined
  }

  const insertMessage = (m: NewMessage): Message => {
    const id = randomUUID()
    const now = Date.now()
    run(
      `insert into messages (id, session_id, parent_id, role, content, status, line_count, model, created_at, author_bot_id, post_kind, post_to, post_state, requested_mode, switched_mode, report_outcome, source_turn_id, about_job_id)
       values (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      m.sessionId,
      m.parentId,
      m.role,
      m.content,
      m.status,
      m.model ?? null,
      now,
      m.authorBotId ?? null,
      m.post?.kind ?? null,
      m.post?.to ?? null,
      m.post?.state ?? null,
      m.requestedMode ?? null,
      m.post?.switchedMode ?? null,
      m.post?.outcome ?? null,
      m.sourceTurnId ?? null,
      m.aboutJobId ?? null
    )
    const parent = prepare('update messages set active_child_id = ? where id = ? and session_id = ?').run(id, m.parentId, m.sessionId)
    if (!parent.changes) throw new Error('Message parent not found in this session')
    // A visible parent now ends in this child. Edits off the active branch leave it intact.
    const cached = pathCache.get(m.sessionId)
    if (cached) {
      const at = m.parentId === cached.rootId ? 0 : cached.ids.lastIndexOf(m.parentId) + 1
      if (at || m.parentId === cached.rootId) {
        cached.ids.length = at
        cached.ids.push(id)
      }
    }
    run('update sessions set updated_at = ? where id = ?', now, m.sessionId)
    if (m.post?.kind === 'report') run(`update sessions set ${NEWS_AT} where id = ?`, now, m.sessionId)
    // Only the author trigger can have changed a fresh message. It has no files or lines yet.
    return toMessages([one<MessageRow>('select * from messages where id = ?', id)!], new Map())[0]!
  }

  const createSession = (input: {
    title: string
    model: string | null
    systemPrompt: string | null
    forkedFromSessionId: string | null
  }): Session =>
    transaction(() => {
      const id = randomUUID()
      const rootId = randomUUID()
      const now = Date.now()
      run(
        `insert into sessions (id, title, model, system_prompt, root_id, forked_from_session_id, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.title,
        input.model,
        input.systemPrompt,
        rootId,
        input.forkedFromSessionId,
        now,
        now
      )
      run(
        `insert into messages (id, session_id, parent_id, role, content, status, created_at)
         values (?, ?, null, 'root', '', 'complete', ?)`,
        rootId,
        id,
        now
      )
      return getSession(id)!
    })

  let dataVersion: number | undefined
  /** Follow active children from the root, stopping at cycles and session boundaries. */
  const activeIds = (session: Session): readonly string[] => {
    // Only commits from other connections change this value. Local writes maintain the cache.
    const version = one<{ data_version: number }>('pragma data_version')!.data_version
    if (version !== dataVersion) {
      pathCache.clear()
      dataVersion = version
    }
    const cached = pathCache.get(session.id)
    if (cached && cached.rootId === session.rootId) return cached.ids
    const ids = walkActive(session)
    pathCache.set(session.id, { rootId: session.rootId, ids })
    return ids
  }

  const walkActive = (session: Session): string[] => {
    const rows = all<{ id: string; n: number }>(
      `with recursive walk(id, n) as (
         select active_child_id, 1 from messages where id = ? and session_id = ? and active_child_id is not null
         union all
         select m.active_child_id, w.n + 1 from walk w join messages m on m.id = w.id
         where m.session_id = ? and m.active_child_id is not null and w.n < (select count(*) from messages where session_id = ?)
       )
       select w.id, w.n from walk w join messages m on m.id = w.id and m.session_id = ? order by w.n`,
      session.rootId,
      session.id,
      session.id,
      session.id,
      session.id
    )
    const ids: string[] = []
    const seen = new Set<string>()
    for (const [i, r] of rows.entries()) {
      if (r.n !== i + 1 || seen.has(r.id)) break
      seen.add(r.id)
      ids.push(r.id)
    }
    return ids
  }

  const activeLeaf = (session: Session): string => activeIds(session).at(-1) ?? session.rootId

  /** Path nodes for `ids` (consecutive messages of the visible conversation), with their siblings. */
  const pathNodes = (session: Session, ids: readonly string[]): PathNode[] => {
    if (ids.length === 0) return []
    const rows = new Map(
      all<MessageRow>('select * from messages where id in (select value from json_each(?))', JSON.stringify(ids)).map((r) => [r.id, r])
    )
    const messages = toMessages(ids.flatMap((id) => rows.get(id) ?? []))
    const parents = [...new Set(messages.flatMap((m) => (m.parentId ? [m.parentId] : [])))]
    const children = groupBy(
      all<{ id: string; parent_id: string }>(
        // Without the parent index SQLite scans the whole session even for a two-message tail.
        'select id, parent_id from messages indexed by messages_parent where parent_id in (select value from json_each(?)) and session_id = ? order by seq',
        JSON.stringify(parents),
        session.id
      ),
      (c) => c.parent_id,
      (c) => c.id
    )
    return messages.map((message) => {
      const siblingIds = message.parentId ? (children.get(message.parentId) ?? [message.id]) : [message.id]
      return { message, siblingIds, siblingIndex: siblingIds.indexOf(message.id) }
    })
  }

  const activePath = (session: Session): PathNode[] => pathNodes(session, activeIds(session))

  /** Show delivered turns, never duplicate shared posts. Group questions appear
   * once, with only this bot's contributions. None of these rows enter the
   * direct branch. Keep the original IDs for streaming and approval cards. */
  const botActivity = (chat: Session): PathNode[] => {
    if (!chat.botId || chat.jobId || chat.kind === 'group') return []
    const turns = all<{ id: string; session_id: string; question: string | null }>(
      `select m.id, m.session_id, null as question
         from messages m indexed by messages_delivered join sessions s on s.id = m.session_id
        where s.bot_id = ? and s.job_id is not null and m.role = 'user'
          and (m.author_bot_id is not null or m.post_kind is not null) and m.via_session_id is null
       union all
       select m.id, m.session_id,
              (select q.id from messages q where q.session_id = m.session_id and q.role = 'user' and q.seq < m.seq order by q.seq desc limit 1)
         from messages m join sessions s on s.id = m.session_id
        where m.author_bot_id = ? and s.kind = 'group' and m.role = 'assistant' and m.post_kind is null
          and (m.status <> 'complete' or m.content <> '')`,
      chat.botId, chat.botId
    )
    const sources = new Map<string, NonNullable<PathNode['source']>>()
    const selected = new Set<string>()
    for (const [id, rows] of groupBy(turns, (r) => r.session_id, (r) => r)) {
      const session = getSession(id)
      if (!session) continue
      const group = session.kind === 'group'
      sources.set(id, { title: session.title, kind: group ? 'group' : 'job' })
      const wanted = new Map(rows.map((r) => [r.id, r.question]))
      const ids = activeIds(session)
      for (const [i, mid] of ids.entries()) {
        if (!wanted.has(mid)) continue
        selected.add(mid)
        const question = wanted.get(mid)
        if (question) selected.add(question)
        // A queued or steered turn may have another request after it.
        if (!group && ids[i + 1]) selected.add(ids[i + 1]!)
      }
    }
    if (!selected.size) return []
    // Fetch all sources together, including any pending lines and attachments.
    const rows = all<MessageRow>(
      `select * from messages where id in (select value from json_each(?))
        and ((role = 'assistant' and post_kind is null) or role = 'user') order by created_at, seq`, JSON.stringify([...selected])
    )
    return toMessages(rows).flatMap((message) => {
      const source = sources.get(message.sessionId)!
      if (source.kind === 'job' && message.role === 'user' && !message.authorBotId && !message.post) return []
      return [{ message, source, siblingIndex: 0, siblingIds: [message.id] }]
    })
  }

  const activeTail = (session: Session, count: number): PathNode[] => count > 0 ? pathNodes(session, activeIds(session).slice(-count)) : []

  /** The last `count` messages of `messageId`'s lineage (the node included, the root not), root first. */
  const recentLineage = (messageId: string, count: number): Message[] => {
    if (count <= 0) return []
    const rows = all<MessageRow & { n: number }>(
      `with recursive up(id, parent_id, role, n) as (
         select id, parent_id, role, 0 from messages where id = ?
         union all
         select m.id, m.parent_id, m.role, u.n + 1 from up u join messages m on m.id = u.parent_id
         where u.role != 'root' and u.n + 1 < ?
       )
       select m.*, u.n from up u join messages m on m.id = u.id where u.role != 'root' order by u.n desc`,
      messageId,
      count
    )
    return toMessages(rows)
  }

  const lineage = (messageId: string) => recentLineage(messageId, 1_000_001)

  /** Read increasingly long suffixes, oldest first. Once `enough` succeeds it must also hold for every longer suffix. */
  const lineageUntil = (messageId: string, enough: (end: readonly Message[]) => boolean): Message[] => {
    for (let count = 16; ; count *= 8) {
      const end = recentLineage(messageId, count)
      if (end.length < count || enough(end)) return end
    }
  }

  const activate = (messageId: string) => {
    run(
      `with recursive up(id, parent_id) as (
         select id, parent_id from messages where id = ?
         union all
         select m.id, m.parent_id from up join messages m on m.id = up.parent_id
       )
       update messages set active_child_id = up.id from up where messages.id = up.parent_id and messages.active_child_id is not up.id`,
      messageId
    )
  }

  /** Another row for attachment `id`, bound to `messageId`: branches and forks keep their files apart. */
  const copyAttachment = (id: string, messageId: string) =>
    run(
      `insert into attachments (id, message_id, name, mime, size, kind, path, created_at, analysis, video, transcript)
       select ?, ?, name, mime, size, kind, path, created_at, analysis, video, transcript from attachments where id = ?`,
      randomUUID(),
      messageId,
      id
    )

  /** Of `paths` and agent `sessions`, those nothing in chat.db refers to any more. */
  const unreferenced = (paths: string[], sessions: string[] = []) => ({
    files: paths.filter((p) => !one('select 1 from attachments where path = ?', p)),
    agentSessions: sessions.filter((s) => !one('select 1 from messages where agent_session = ?', s))
  })

  const forkSession = (sessionId: string, messageId: string): Session =>
    transaction(() => {
      const source = getSession(sessionId)!
      if (source.kind === 'group') throw new Error('Group discussions cannot be forked into jobs.')
      const path = lineage(messageId)
      if (path.length && path.at(-1)!.sessionId !== sessionId) throw new Error('Message belongs to another session')
      const fork = createSession({
        title: `${source.title} (fork)`,
        model: source.model,
        systemPrompt: source.systemPrompt,
        forkedFromSessionId: source.id
      })
      run('update sessions set computer_mode = ?, effort = ? where id = ?', source.computerMode, source.effort, fork.id)
      let parentId = fork.rootId
      const stored = attachmentsFor(path.map((m) => m.id))
      for (const m of path) {
        const copy = insertMessage({
          sessionId: fork.id,
          parentId,
          role: m.role,
          content: m.content,
          status: m.status === 'streaming' ? 'interrupted' : m.status,
          model: m.model,
          authorBotId: m.authorBotId,
          requestedMode: m.requestedMode,
          post: m.post
        })
        run(
          `update messages set line_count = ?, error = ?, usage = ?,
             tail_partial = (select tail_partial from messages where id = ?) where id = ?`,
          m.lineCount,
          m.error,
          m.usage ? JSON.stringify(m.usage) : null,
          m.id,
          copy.id
        )
        for (const a of stored.get(m.id) ?? []) copyAttachment(a.id, copy.id)
        parentId = copy.id
      }
      return getSession(fork.id)!
    })

  const memory = makeMemoryStore({ all, one, run, transaction, exec: (sql) => db.exec(sql) })

  /** Deletes a session; returns the attachment files and agent sessions nothing else refers to. */
  const deleteSession = (id: string): { files: string[]; agentSessions: string[] } =>
    transaction(() => {
      if (getSession(id)?.group?.run?.status === 'running') throw new Error('Stop the discussion before removing this group.')
      const paths = all<{ path: string }>(
        `select distinct a.path from attachments a join messages m on m.id = a.message_id where m.session_id = ?`,
        id
      ).map((r) => r.path)
      const agentSessions = all<{ s: string }>(
        'select distinct agent_session as s from messages where session_id = ? and agent_session is not null',
        id
      ).map((r) => r.s)
      run('delete from sessions where id = ?', id)
      return unreferenced(paths, agentSessions)
    })

  const jobs = makeJobsDb({ all, one, run, transaction, getSession, createSession, forkSession, deleteSession, activeLeaf, activeIds, pathNodes, insertMessage, getMessage, unmatchedTurns })
  const { removeMember, ...groups } = makeGroupsDb({ all, one, run, transaction, getSession, createSession, newTopic: jobs.newTopic })

  return {
    ...jobs,
    ...groups,
    botActivity,
    deleteBot: (id: string) => transaction(() => {
      const removed = jobs.deleteBot(id)
      if (removed) removeMember(id)
      return removed
    }),
    transaction,
    /** Threads, each with where it stands; the primary's conversation is primarySession(). */
    listSessions: (): ListedSession[] =>
      all<ListedRow>(
        `select s.*,
           exists (select 1 from messages m where m.session_id = s.id and m.status = 'streaming') as streaming,
           (select m.status from messages m where m.session_id = s.id and m.role = 'assistant' and m.post_kind is null
              order by m.seq desc limit 1) as last_reply,
           exists (select 1 from usage_pauses p where p.session_id = s.id) as limit_paused
         from sessions s where s.kind != 'primary' order by s.updated_at desc`
      ).map(toListed),
    markRead: (id: string) => {
      // Never before news already there, even news from this same millisecond.
      run('update sessions set read_at = max(?, coalesce(activity_at, 0)) where id = ?', Date.now(), id)
    },
    /** Remove empty drafts from older versions and any jobs left without a thread. */
    pruneEmptySessions: (): number =>
      transaction(() => {
        const gone = Number(
          run(
            `delete from sessions where kind not in ('primary', 'group') and (job_id is not null or bot_id is null) and not exists (
               select 1 from messages m where m.session_id = sessions.id and m.role != 'root')`
          ).changes
        )
        jobs.pruneOrphanJobs()
        return gone
      }),
    getSession,
    createSession,
    updateSession: (
      id: string,
      patch: {
        title?: string
        model?: string | null
        effort?: Effort | null
        systemPrompt?: string | null
        computerMode?: ComputerMode
        pinned?: boolean
      }
    ) => transaction(() => {
      const session = getSession(id)
      if (session?.kind === 'group') throw new Error('Use group settings to change this discussion.')
      // Keep the primary composer's bot default, and remember an explicit selection
      // separately so only that selection bypasses the computer shortcut on handoff.
      if (session?.kind === 'primary' && session.botId && patch.effort) jobs.updateBot(session.botId, { effort: patch.effort })
      // Neither pinning nor unpinning touches updated_at, so the chat keeps its date group.
      if (patch.pinned === true) run('update sessions set pinned_at = coalesce(pinned_at, ?) where id = ?', Date.now(), id)
      if (patch.pinned === false) run('update sessions set pinned_at = null where id = ?', id)
      if (patch.computerMode !== undefined) run('update sessions set computer_mode = ? where id = ?', patch.computerMode, id)
      if (patch.title !== undefined) run('update sessions set title = ? where id = ?', patch.title, id)
      if (patch.effort !== undefined) run('update sessions set effort = ? where id = ?', patch.effort, id)
      if (patch.model !== undefined) run('update sessions set model = ? where id = ?', patch.model, id)
      if (patch.systemPrompt !== undefined)
        run('update sessions set system_prompt = ? where id = ?', patch.systemPrompt, id)
    }),
    retitle: (id: string, expected: string, title: string): boolean =>
      Number(run('update sessions set title = ? where id = ? and title = ?', title, id, expected).changes) > 0,
    deleteSession,
    forkSession,
    /** Every message of a thread, every branch, oldest first, as an exported log has them. */
    threadLog: (sessionId: string): LoggedMessage[] => {
      const rows = all<MessageRow & { agent_session: string | null; agent_uuid: string | null; via_session_id: string | null }>(
        `select * from messages where session_id = ? and role != 'root' order by seq`,
        sessionId
      )
      const files = attachmentsFor(rows.map((r) => r.id))
      const messages = toMessages(rows, files)
      return rows.map((r, i) => ({
        ...messages[i]!,
        agentSession: r.agent_session,
        agentUuid: r.agent_uuid,
        viaSessionId: r.via_session_id,
        files: files.get(r.id) ?? []
      }))
    },
    /** A job's threads: its shared ones first, then the bots' own, each in the order they were made. */
    jobThreads: (jobId: string): Session[] =>
      all<SessionRow>(`select * from sessions where job_id = ? order by kind != 'shared', created_at, rowid`, jobId).map(toSession),
    workerThreads: (): Session[] =>
      all<SessionRow>(`select * from sessions where kind = 'worker' and job_id is not null and bot_id is not null order by updated_at desc`).map(toSession),
    streamingIds: (sessionId: string): string[] =>
      all<{ id: string }>(`select id from messages where session_id = ? and status = 'streaming'`, sessionId).map((r) => r.id),
    getMessage,
    /** Return only missing lines. A caught-up window should never read the full reply. */
    linesSince: (messageId: string, fromIndex: number): { lines: string[]; status: MessageStatus } | undefined => {
      const row = one<{ line_count: number; status: MessageStatus }>(
        'select line_count, status from messages where id = ?',
        messageId
      )
      if (!row) return undefined
      const { status } = row
      const from = Math.max(0, fromIndex)
      if (row.line_count === 0 || from >= row.line_count) return { lines: [], status }
      const pending = all<{ idx: number; text: string }>(
        'select idx, text from message_lines where message_id = ? and idx >= ? and idx < ? order by idx',
        messageId,
        from,
        row.line_count
      )
      if (pending.length === row.line_count - from && (pending[0]?.idx ?? from) === from) return { lines: pending.map((l) => l.text), status }
      const folded = one<{ content: string }>('select content from messages where id = ?', messageId)
      if (!folded) return undefined
      const lines = folded.content.split('\n').slice(from, row.line_count - pending.length)
      for (const line of pending) lines.push(line.text)
      return { lines, status }
    },
    insertMessage: (m: NewMessage) => transaction(() => insertMessage(m)),
    activePath,
    activeLeaf,
    activeTail,
    lineage,
    recentLineage,
    lineageUntil,
    activate,
    /** Durable append of one complete line; returns the line's index. */
    appendLine: (messageId: string, text: string): number =>
      transaction(() => {
        const row = one<{ line_count: number }>('update messages set line_count = line_count + 1 where id = ? returning line_count', messageId)
        if (!row) return 0
        run('insert into message_lines (message_id, idx, text) values (?, ?, ?)', messageId, row.line_count - 1, text)
        return row.line_count - 1
      }),
    lineCount: (messageId: string): number => one<{ line_count: number }>('select line_count from messages where id = ?', messageId)?.line_count ?? 0,
    setStatus: (messageId: string, status: MessageStatus, error: string | null = null, tailPartial = false) =>
      transaction(() => {
        if (status !== 'streaming') foldLines(messageId)
        run('update messages set status = ?, error = ?, tail_partial = ? where id = ?', status, error, tailPartial ? 1 : 0, messageId)
        if (ENDED.has(status))
          run(`update sessions set ${NEWS_AT} where id = (select session_id from messages where id = ? and role = 'assistant')`, Date.now(), messageId)
      }),
    setUsage: (messageId: string, usage: Usage) => {
      run('update messages set usage = ? where id = ?', JSON.stringify(usage), messageId)
    },
    setModel: (messageId: string, model: string) => {
      run('update messages set model = ? where id = ?', model, messageId)
    },
    /** Where a reply is in the agent's sessions, or null for a reply that never ran there. */
    agentPoint: (messageId: string): { session: string; uuid: string | null } | null => {
      const row = one<{ agent_session: string | null; agent_uuid: string | null }>('select agent_session, agent_uuid from messages where id = ?', messageId)
      return row?.agent_session ? { session: row.agent_session, uuid: row.agent_uuid } : null
    },
    /** Keep checkpoints only for same-session continuations. Return the old session for deletion if now unreferenced. */
    claimAgentSession: (messageId: string, session: string): string | null =>
      transaction(() => {
        const before = one<{ agent_session: string | null }>('select agent_session from messages where id = ?', messageId)?.agent_session ?? null
        run(
          'update messages set agent_uuid = case when agent_session = ? then agent_uuid end, agent_session = ? where id = ?',
          session,
          session,
          messageId
        )
        return before && before !== session && !one('select 1 from messages where agent_session = ?', before) ? before : null
      }),
    checkpoint: (messageId: string, uuid: string) => {
      run('update messages set agent_uuid = ? where id = ?', uuid, messageId)
    },
    setAgentCost: (messageId: string, cost: number) => {
      run('update messages set agent_cost = ? where id = ?', cost, messageId)
    },
    /** Replies that never reached their first checkpoint do not require the next turn to fork. */
    agentTip: (session: string): string | null =>
      one<{ id: string }>(
        `select id from messages where agent_session = ? and (agent_uuid is not null or status = 'streaming') order by seq desc limit 1`,
        session
      )?.id ?? null,
    agentCost: (session: string): number =>
      one<{ cost: number | null }>('select max(agent_cost) as cost from messages where agent_session = ?', session)?.cost ?? 0,
    /** Remove and return the unfinished last line so Continue can complete it. */
    reopenTail: (messageId: string): string | null =>
      transaction(() => {
        foldLines(messageId)
        const row = one<{ content: string; line_count: number; tail_partial: number }>(
          'select content, line_count, tail_partial from messages where id = ?',
          messageId
        )
        if (!row || row.tail_partial !== 1 || row.line_count === 0) return null
        const lines = row.content.split('\n')
        const tail = lines.pop() ?? ''
        run('update messages set content = ?, line_count = ?, tail_partial = 0 where id = ?', lines.join('\n'), row.line_count - 1, messageId)
        return tail
      }),
    markInterrupted: (): number =>
      transaction(() => {
        // A discussion may also be between speakers. Never resume paid work on startup.
        run(`update sessions set group_run = json_set(group_run, '$.status', 'interrupted', '$.reason', 'Discussion interrupted')
             where kind = 'group' and json_extract(group_run, '$.status') = 'running'`)
        for (const { message_id } of all<{ message_id: string }>('select distinct message_id from message_lines')) foldLines(message_id)
        return Number(run(`update messages set status = 'interrupted' where status = 'streaming'`).changes)
      }),
    insertAttachment: (a: Omit<StoredAttachment, 'id' | 'messageId' | 'createdAt' | 'analysis' | 'video'> & { video?: VideoInfo | null }): StoredAttachment => {
      const id = randomUUID()
      const now = Date.now()
      const video = a.video ?? null
      run(
        `insert into attachments (id, message_id, name, mime, size, kind, path, created_at, video)
         values (?, null, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        a.name,
        a.mime,
        a.size,
        a.kind,
        a.path,
        now,
        video ? JSON.stringify(video) : null
      )
      return { ...a, id, messageId: null, createdAt: now, analysis: null, video }
    },
    getAttachment: (id: string): StoredAttachment | undefined => {
      const row = one<AttachmentRow>(`select ${attachmentColumns} from attachments a where id = ?`, id)
      return row ? toAttachment(row) : undefined
    },
    /** Pending uploads are bound to a message when it is sent. Edits copy rows so branches stay independent. */
    bindAttachments: (ids: readonly string[], messageId: string) =>
      transaction(() => {
        for (const id of ids) {
          const a = one<{ message_id: string | null }>('select message_id from attachments where id = ?', id)
          if (!a) continue
          if (a.message_id === null) {
            run('update attachments set message_id = ? where id = ?', messageId, id)
          } else if (a.message_id !== messageId) {
            copyAttachment(id, messageId)
          }
        }
      }),
    storedAttachmentsFor: (messageIds: readonly string[]) => attachmentsFor(messageIds),
    setAnalysis: (id: string, analysis: AudioAnalysis) => {
      run('update attachments set analysis = ? where id = ?', JSON.stringify(analysis), id)
    },
    /** The latest video called `name` sent in a chat (names are matched without case). */
    videoNamed: (sessionId: string, name: string): StoredAttachment | undefined => {
      const row = one<AttachmentRow>(
        `select ${attachmentColumns} from attachments a join messages m on m.id = a.message_id
          where m.session_id = ? and a.kind = 'video' and lower(a.name) = lower(?) order by a.created_at desc limit 1`,
        sessionId,
        name
      )
      return row ? toAttachment(row) : undefined
    },
    /** A video's transcript, made before for this file (under any of its attachment rows). */
    transcriptOf: (path: string): string | null =>
      one<{ transcript: string }>('select transcript from attachments where path = ? and transcript is not null limit 1', path)?.transcript ?? null,
    setTranscript: (path: string, transcript: string) => {
      run('update attachments set transcript = ? where path = ?', transcript, path)
    },
    /** Removes a pending (unsent) attachment and reports whether its file is now unreferenced. */
    discardAttachment: (id: string): string | null =>
      transaction(() => {
        const a = one<{ path: string }>('delete from attachments where id = ? and message_id is null returning path', id)
        return a && !one('select 1 from attachments where path = ?', a.path) ? a.path : null
      }),
    /** Pending uploads older than the cutoff were abandoned; returns their unreferenced files. */
    pruneOrphanAttachments: (olderThan: number): string[] =>
      transaction(() => {
        const rows = all<{ path: string }>('delete from attachments where message_id is null and created_at < ? returning path', olderThan)
        return unreferenced(rows.map((r) => r.path)).files
      }),
    ...memory,
    ...stuckStore(run, all, memory.writeCheckpointNote),
    ...usageRows({ all, one, run }),
    ...makeReconcilerDb({ all, one, run, transaction, getSession, activePath }),
    ...makeSchedulesDb({ all, one, run, transaction }),
    ...makeSkillsDb({ all, one, run }),
    ...makeGroupMemoryDb({ all, one, run, transaction }),
    close: () => db.close()
  }
}

export type DbApi = ReturnType<typeof makeDb>

/** `use` maps thrown errors to DbError. `require` also maps missing rows to NotFound. */
export class Db extends Context.Service<
  Db,
  {
    readonly use: <A>(f: (db: DbApi) => A) => Effect.Effect<A, DbError>
    readonly require: <A>(what: string, f: (db: DbApi) => A | undefined) => Effect.Effect<A, DbError | NotFound>
  }
>()('chat-v2/Db') {
  static readonly layer = (file: string) =>
    Layer.effect(
      Db,
      Effect.acquireRelease(
        Effect.try({ try: () => makeDb(file), catch: (cause) => new DbError({ message: `Could not open database: ${errorMessage(cause)}`, cause }) }),
        (db) => Effect.sync(() => db.close())
      ).pipe(
        Effect.map((api) => {
          const use = <A>(f: (db: DbApi) => A) =>
            Effect.try({ try: () => f(api), catch: (cause) => new DbError({ message: errorMessage(cause), cause }) })
          return Db.of({
            use,
            require: (what, f) =>
              use(f).pipe(Effect.flatMap((a) => a === undefined ? Effect.fail(new NotFound({ message: `${what} not found` })) : Effect.succeed(a)))
          })
        })
      )
    )
}
