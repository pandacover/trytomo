// A record keeps its ID across versions. Each version is visible from its opening revision
// until replaced or hidden. Purge deletes all versions. Triggers index only live records in FTS5.
import type { JobNoteKind, MemoryRecord, MemoryRecordType, MemoryRevision, MemoryScope, MemoryVersion, MemoryWriter } from '@shared/types'
import type { ReconcilePlan } from '../reconciler'
import { type Sql, groupBy, parseJson } from './sql'

/** At most this many profile records are live; past it, new ones are dropped until some go. */
export const MEMORY_LIMIT = 150
/** Notes one job may keep; a bot that writes more is told to fold them into fewer. */
export const JOB_NOTE_LIMIT = 200

// Keep legacy fact IDs and revision ranges, including hidden facts.
// Released migrations are immutable. Append new ones to Db.MIGRATIONS.
export const MEMORY_RECORDS_MIGRATION = `
  alter table memory_revisions add column writer text not null default 'user';
  update memory_revisions set writer = 'extractor' where kind = 'learned';
  create table memory_records (
    id integer primary key autoincrement,
    type text not null,
    title text not null default '',
    aliases text not null default '[]',
    scope text not null,
    scope_id text,
    created_at integer not null
  );
  create index memory_records_scope on memory_records(scope, scope_id);
  create table memory_versions (
    id integer primary key autoincrement,
    record_id integer not null references memory_records(id) on delete cascade,
    body text not null,
    added_rev integer not null,
    removed_rev integer,
    writer text not null,
    source_job_id text,
    source_session_id text,
    created_at integer not null
  );
  create index memory_versions_record on memory_versions(record_id);
  create index memory_versions_added on memory_versions(added_rev);
  create index memory_versions_removed on memory_versions(removed_rev);
  create table memory_links (
    from_record integer not null references memory_records(id) on delete cascade,
    to_record integer not null references memory_records(id) on delete cascade,
    primary key (from_record, to_record)
  ) without rowid;
  create index memory_links_to on memory_links(to_record);
  create view memory_current as
    select r.id, r.type, r.title, r.aliases, r.scope, r.scope_id, r.created_at,
           v.id as version_id, v.body, v.writer, v.source_job_id, v.source_session_id, v.created_at as updated_at
      from memory_records r join memory_versions v on v.record_id = r.id and v.removed_rev is null;
  create virtual table memory_search using fts5(title, aliases, body, tokenize = 'unicode61 remove_diacritics 2');
  create trigger memory_versions_added after insert on memory_versions begin
    delete from memory_search where rowid = new.record_id;
    insert into memory_search (rowid, title, aliases, body)
      select id, title, (select group_concat(value, ' ') from json_each(memory_current.aliases)), body from memory_current where id = new.record_id;
  end;
  create trigger memory_versions_closed after update of removed_rev on memory_versions begin
    delete from memory_search where rowid = new.record_id;
    insert into memory_search (rowid, title, aliases, body)
      select id, title, (select group_concat(value, ' ') from json_each(memory_current.aliases)), body from memory_current where id = new.record_id;
  end;
  create trigger memory_records_renamed after update of title, aliases on memory_records begin
    delete from memory_search where rowid = new.id;
    insert into memory_search (rowid, title, aliases, body)
      select id, title, (select group_concat(value, ' ') from json_each(memory_current.aliases)), body from memory_current where id = new.id;
  end;
  create trigger memory_records_deleted after delete on memory_records begin
    delete from memory_search where rowid = old.id;
  end;
  insert into memory_records (id, type, title, aliases, scope, scope_id, created_at)
    select id, 'person', '', '[]', 'profile', null, created_at from memory_facts;
  insert into memory_versions (record_id, body, added_rev, removed_rev, writer, source_job_id, source_session_id, created_at)
    select f.id, f.fact, f.added_rev, f.removed_rev, coalesce(r.writer, 'user'), null, r.session_id, f.created_at
      from memory_facts f left join memory_revisions r on r.rev = f.added_rev order by f.id;
  drop table memory_facts;`

export type NewFact = string | { fact: string; type?: MemoryRecordType; title?: string; aliases?: string[] }

export interface MemoryChange {
  add: NewFact[]
  update: Array<{ id: number; fact: string }>
  remove: number[]
}

/** Where a change came from. The writer defaults to the extractor for 'learned', else the user. */
export interface MemoryOrigin {
  kind: MemoryRevision['kind']
  writer?: MemoryWriter
  sessionId?: string | null
  jobId?: string | null
  note?: string | null
}

export interface RecallHit {
  id: number
  scope: MemoryScope
  scopeId: string | null
  type: string
  title: string
  aliases: string[]
  body: string
  updatedAt: number
  sourceSessionId: string | null
}

export interface RecallScope {
  botId?: string | null
  jobId?: string | null
  limit?: number
}

/** Kinds of job note there is one of per job, rewritten in place; the others pile up. */
export const SINGLE_NOTES: readonly JobNoteKind[] = ['state', 'left', 'files']
export const NOTE_KINDS: readonly JobNoteKind[] = ['decision', 'state', 'left', 'files', 'progress']

interface SqlHelpers extends Sql {
  exec: (sql: string) => void
}

const FOREVER = Number.MAX_SAFE_INTEGER

export const sameText = (a: string, b: string) => textKey(a) === textKey(b)
const textKey = (text: string) => text.trim().toLowerCase().replace(/[.!]+$/, '')

const LINK = /\[\[([^[\]\n]{1,80})\]\]/g
export const linkNames = (body: string) => [...body.matchAll(LINK)].map((m) => m[1]!.trim()).filter(Boolean)

/** Quote words to disable FTS syntax. Search prefixes for words of at least three letters. */
export const ftsQuery = (text: string): string | null => {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, 16)
  if (words.length === 0) return null
  return words.map((w) => (w.length >= 3 ? `"${w}"*` : `"${w}"`)).join(' OR ')
}

interface CurrentRow {
  id: number
  type: string
  title: string
  aliases: string
  scope: string
  scope_id: string | null
  created_at: number
  body: string
  writer: string
  source_job_id: string | null
  source_session_id: string | null
  updated_at: number
  versions: number
}

const COLUMNS = `r.id, r.type, r.title, r.aliases, r.scope, r.scope_id, r.created_at, v.body, v.writer,
  v.source_job_id, v.source_session_id, v.created_at as updated_at,
  (select count(*) from memory_versions w where w.record_id = r.id) as versions`

const parseAliases = (raw: string): string[] => {
  const list = parseJson<unknown>(raw, [])
  return Array.isArray(list) ? list.filter((a): a is string => typeof a === 'string') : []
}

/** One record to write: a new version of `id`, or a new record without one. */
interface Put {
  id?: number
  body: string
  type?: string
  title?: string
  aliases?: string[]
  scope?: MemoryScope
  scopeId?: string | null
  /** The source to record instead of the change's (a restore keeps the original's). */
  source?: { jobId: string | null; sessionId: string | null }
}

export const makeMemoryStore = ({ all, one, run, transaction, exec }: SqlHelpers) => {
  const toRecords = (rows: CurrentRow[]): MemoryRecord[] => {
    const links = groupBy(
      rows.length === 0
        ? []
        : all<{ from_record: number; to_record: number; title: string; body: string | null }>(
            `select l.from_record, l.to_record, r.title, c.body from memory_links l
               join memory_records r on r.id = l.to_record left join memory_current c on c.id = l.to_record
              where l.from_record in (select value from json_each(?))`,
            JSON.stringify(rows.map((r) => r.id))
          ),
      (l) => l.from_record,
      (l) => ({ id: l.to_record, title: l.title || (l.body ?? '') })
    )
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      aliases: parseAliases(r.aliases),
      scope: r.scope as MemoryScope,
      scopeId: r.scope_id,
      body: r.body,
      links: links.get(r.id) ?? [],
      versions: r.versions,
      writer: r.writer as MemoryWriter,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }))
  }

  const rowsAt = (scope: MemoryScope, scopeId: string | null, rev: number) =>
    all<CurrentRow>(
      `select ${COLUMNS} from memory_records r join memory_versions v on v.record_id = r.id
        where r.scope = ? and r.scope_id is ? and v.added_rev <= ? and (v.removed_rev is null or v.removed_rev > ?)
        order by r.id`,
      scope,
      scopeId,
      rev,
      rev
    )

  const records = (scope: MemoryScope = 'profile', scopeId: string | null = null, rev = FOREVER): MemoryRecord[] =>
    toRecords(rowsAt(scope, scopeId, rev))

  const profile = (rev?: number) => records('profile', null, rev)

  const getRecord = (id: number): MemoryRecord | undefined => {
    const row = one<CurrentRow>(`select ${COLUMNS} from memory_records r join memory_versions v on v.record_id = r.id and v.removed_rev is null where r.id = ?`, id)
    return row ? toRecords([row])[0] : undefined
  }

  const memoryRev = (): number => one<{ rev: number | null }>('select max(rev) as rev from memory_revisions')?.rev ?? 0

  const writerOf = (o: MemoryOrigin): MemoryWriter => o.writer ?? (o.kind === 'learned' ? 'extractor' : 'user')

  const revision = (o: MemoryOrigin) =>
    Number(
      run(
        'insert into memory_revisions (kind, writer, session_id, note, created_at) values (?, ?, ?, ?, ?)',
        o.kind,
        writerOf(o),
        o.sessionId ?? null,
        o.note ?? null,
        Date.now()
      ).lastInsertRowid
    )

  const close = (recordId: number, rev: number) =>
    run('update memory_versions set removed_rev = ? where record_id = ? and removed_rev is null', rev, recordId)

  /** Points a record's [[links]] at the records they name: in its own scope, or the profile. */
  const relink = (recordId: number) => {
    run('delete from memory_links where from_record = ?', recordId)
    const r = one<{ scope: string; scope_id: string | null; body: string }>('select scope, scope_id, body from memory_current where id = ?', recordId)
    const names = new Set(linkNames(r?.body ?? '').map((n) => n.toLowerCase()))
    if (!r || names.size === 0) return
    const candidates = all<{ id: number; title: string; aliases: string; scope: string }>(
      `select id, title, aliases, scope from memory_records
        where id != ? and ((scope = ? and scope_id is ?) or scope = 'profile') order by scope = 'profile', id`,
      recordId,
      r.scope,
      r.scope_id
    )
    for (const name of names) {
      const target = candidates.find((c) => c.title.toLowerCase() === name || parseAliases(c.aliases).some((a) => a.toLowerCase() === name))
      if (target) run('insert or ignore into memory_links (from_record, to_record) values (?, ?)', recordId, target.id)
    }
  }

  /** A new name can resolve existing links in the same scope, or everywhere for a profile record. */
  const relinkNamed = (renamed: number[]) =>
    all<{ id: number }>(
      `select c.id from memory_current c where c.body like '%[[%' and exists (
         select 1 from memory_records r where r.id in (select value from json_each(?))
           and (r.scope = 'profile' or (r.scope = c.scope and r.scope_id is c.scope_id)))`,
      JSON.stringify(renamed)
    ).map((r) => r.id)

  const apply = (puts: Put[], closes: number[], origin: MemoryOrigin): { rev: number; ids: number[] } => {
    const rev = revision(origin)
    const now = Date.now()
    for (const id of closes) close(id, rev)
    const renamed: number[] = []
    const ids = puts.map((p) => {
      let id = p.id
      if (id === undefined) {
        id = Number(
          run(
            'insert into memory_records (type, title, aliases, scope, scope_id, created_at) values (?, ?, ?, ?, ?, ?)',
            p.type ?? 'person',
            p.title ?? '',
            JSON.stringify(p.aliases ?? []),
            p.scope ?? 'profile',
            p.scopeId ?? null,
            now
          ).lastInsertRowid
        )
        if (p.title || (p.aliases?.length ?? 0) > 0) renamed.push(id)
      } else if (p.title !== undefined || p.aliases !== undefined) {
        const changed = run(
          `update memory_records set title = coalesce(?, title), aliases = coalesce(?, aliases)
            where id = ? and (title != coalesce(?, title) or aliases != coalesce(?, aliases))`,
          p.title ?? null,
          p.aliases ? JSON.stringify(p.aliases) : null,
          id,
          p.title ?? null,
          p.aliases ? JSON.stringify(p.aliases) : null
        ).changes
        if (Number(changed) > 0) renamed.push(id)
      }
      close(id, rev)
      run(
        `insert into memory_versions (record_id, body, added_rev, writer, source_job_id, source_session_id, created_at)
         values (?, ?, ?, ?, ?, ?, ?)`,
        id,
        p.body,
        rev,
        writerOf(origin),
        p.source ? p.source.jobId : (origin.jobId ?? null),
        p.source ? p.source.sessionId : (origin.sessionId ?? null),
        now
      )
      return id
    })
    for (const id of new Set([...ids, ...(renamed.length ? relinkNamed(renamed) : [])])) relink(id)
    return { rev, ids }
  }

  /** Skip live duplicates and revive hidden matches under their original IDs. A no-op creates no revision. */
  const changeMemory = (change: MemoryChange, origin: MemoryOrigin): { rev: number; added: string[]; removed: string[] } | null =>
    transaction(() => {
      const live = profile()
      const byId = new Map(live.map((r) => [r.id, r]))
      const closes = new Set<number>()
      for (const id of change.remove) if (byId.has(id)) closes.add(id)
      const updates: Put[] = []
      const touched = new Set(closes)
      const seen = new Set<string>()
      for (const u of change.update) {
        const old = byId.get(u.id)
        if (!old || touched.has(u.id) || sameText(old.body, u.fact)) continue
        touched.add(u.id)
        updates.push({ id: u.id, body: u.fact })
        seen.add(textKey(u.fact))
      }
      for (const r of live) if (!touched.has(r.id)) seen.add(textKey(r.body))
      // Hidden records by their last text: a fact learned again comes back under its old id.
      const hidden = new Map(
        all<{ id: number; body: string }>(
          `select r.id, v.body from memory_records r join memory_versions v on v.record_id = r.id
            where r.scope = 'profile' and v.id = (select max(w.id) from memory_versions w where w.record_id = r.id)
              and v.removed_rev is not null`
        ).map((h) => [textKey(h.body), h.id])
      )
      const adds: Put[] = []
      for (const a of change.add) {
        const fact = typeof a === 'string' ? a : a.fact
        if (seen.has(textKey(fact))) continue
        seen.add(textKey(fact))
        const back = hidden.get(textKey(fact))
        if (back !== undefined) adds.push({ id: back, body: fact })
        else if (typeof a === 'string') adds.push({ body: fact })
        else adds.push({ body: fact, type: a.type ?? 'person', title: a.title ?? '', aliases: a.aliases ?? [] })
      }
      const room = Math.max(0, MEMORY_LIMIT - (live.length - closes.size))
      const added = adds.slice(0, room)
      if (added.length === 0 && updates.length === 0 && closes.size === 0) return null
      const { rev } = apply([...updates, ...added], [...closes], origin)
      return {
        rev,
        added: [...updates, ...added].map((p) => p.body),
        removed: [...[...closes, ...updates.map((u) => u.id!)].map((id) => byId.get(id)!.body)]
      }
    })

  const clearMemory = () => changeMemory({ add: [], update: [], remove: profile().map((r) => r.id) }, { kind: 'cleared' })

  /** Every bot's playbook as it is now, or was at `rev`: long-term memory's other scope besides the profile. */
  const playbookRowsAt = (rev: number) =>
    all<CurrentRow>(
      `select ${COLUMNS} from memory_records r join memory_versions v on v.record_id = r.id
        where r.scope = 'bot' and v.added_rev <= ? and (v.removed_rev is null or v.removed_rev > ?)
        order by r.id`,
      rev,
      rev
    )

  /** Restore profile and playbooks as a new revision. Purged records cannot be restored. */
  const restoreMemory = (rev: number) =>
    transaction(() => {
      const target = [...rowsAt('profile', null, rev), ...playbookRowsAt(rev)]
      const live = new Map([...profile(), ...toRecords(playbookRowsAt(FOREVER))].map((r) => [r.id, r]))
      const wanted = new Set(target.map((t) => t.id))
      const closes = [...live.keys()].filter((id) => !wanted.has(id))
      const puts: Put[] = target
        .filter((t) => !live.has(t.id) || !sameText(live.get(t.id)!.body, t.body))
        .map((t) => ({ id: t.id, body: t.body, source: { jobId: t.source_job_id, sessionId: t.source_session_id } }))
      if (closes.length === 0 && puts.length === 0) return null
      const saved = apply(puts, closes, { kind: 'restored', writer: 'user', note: `Restored version ${rev}` })
      return {
        rev: saved.rev,
        added: puts.map((p) => p.body),
        removed: [...closes, ...puts.flatMap((p) => (live.has(p.id!) ? [p.id!] : []))].map((id) => live.get(id)!.body)
      }
    })

  /** Squeezes deleted text out of the search index, the freed pages and the write-ahead log. */
  const scrub = () => {
    exec(`insert into memory_search (memory_search) values ('optimize')`)
    exec('pragma wal_checkpoint(truncate)')
  }

  /** SQLite secure_delete zeros deleted rows. Also scrub the FTS index and WAL. */
  const destroy = <A>(f: () => A): A => {
    const result = transaction(f)
    scrub()
    return result
  }

  /** Purge removes every version. Record the deletion in history without retaining its text. */
  const purgeRecord = (id: number): boolean =>
    destroy(() => {
      const r = one<{ scope: string }>('select scope from memory_records where id = ?', id)
      if (!r) return false
      run('delete from memory_records where id = ?', id)
      if (r.scope === 'profile' || r.scope === 'bot') revision({ kind: 'purged', writer: 'user', note: 'Deleted a record and its history' })
      return true
    })

  const recordVersions = (id: number): MemoryVersion[] =>
    all<{
      id: number
      record_id: number
      body: string
      added_rev: number
      removed_rev: number | null
      writer: string
      source_job_id: string | null
      source_session_id: string | null
      source_title: string | null
      created_at: number
    }>(
      `select v.*, s.title as source_title from memory_versions v left join sessions s on s.id = v.source_session_id
        where v.record_id = ? order by v.id desc`,
      id
    ).map((v) => ({
      id: v.id,
      recordId: v.record_id,
      body: v.body,
      addedRev: v.added_rev,
      removedRev: v.removed_rev,
      writer: v.writer as MemoryWriter,
      sourceJobId: v.source_job_id,
      sourceSessionId: v.source_session_id,
      sourceTitle: v.source_title,
      createdAt: v.created_at
    }))

  /** Profile and playbook history excludes job notes and archived records. */
  const memoryHistory = (limit = 100): MemoryRevision[] => {
    const revs = all<{ rev: number; kind: string; writer: string; session_id: string | null; note: string | null; created_at: number }>(
      `select * from memory_revisions where kind not in ('noted', 'archived') order by rev desc limit ?`,
      limit
    )
    if (revs.length === 0) return []
    const oldest = revs.at(-1)!.rev
    const versions = all<{ body: string; added_rev: number; removed_rev: number | null; scope: string; bot: string | null }>(
      `select v.body, v.added_rev, v.removed_rev, r.scope, b.name as bot from memory_versions v join memory_records r on r.id = v.record_id
         left join bots b on r.scope = 'bot' and b.id = r.scope_id
        where r.scope in ('profile', 'bot') and (v.added_rev >= ? or v.removed_rev >= ?) order by r.scope = 'bot', v.record_id, v.id`,
      oldest,
      oldest
    ).map((v) => (v.scope === 'bot' ? { ...v, body: `${v.bot ?? 'A bot'}’s playbook: ${v.body}` } : v))
    const added = groupBy(versions, (v) => v.added_rev, (v) => v.body)
    const removed = groupBy(versions, (v) => v.removed_rev, (v) => v.body)
    return revs.map((r) => ({
      rev: r.rev,
      kind: r.kind as MemoryRevision['kind'],
      writer: r.writer as MemoryWriter,
      sessionId: r.session_id,
      note: r.note,
      createdAt: r.created_at,
      added: added.get(r.rev) ?? [],
      removed: removed.get(r.rev) ?? []
    }))
  }

  /** Singleton notes gain versions. Decisions and progress notes get separate records. Unchanged notes return a null revision. */
  const writeNote = (
    jobId: string,
    note: { kind: JobNoteKind; text: string; title?: string },
    origin: { sessionId?: string | null; writer?: MemoryWriter } = {}
  ): { id: number; rev: number | null; replaced: boolean } =>
    transaction(() => {
      const existing = SINGLE_NOTES.includes(note.kind)
        ? one<{ id: number; body: string }>(`select id, body from memory_current where scope = 'job' and scope_id = ? and type = ?`, jobId, note.kind)
        : undefined
      if (existing && existing.body === note.text) return { id: existing.id, rev: null, replaced: false }
      if (!existing) {
        const count = one<{ n: number }>(`select count(*) as n from memory_current where scope = 'job' and scope_id = ?`, jobId)?.n ?? 0
        if (count >= JOB_NOTE_LIMIT) throw new Error(`This job already has ${JOB_NOTE_LIMIT} notes. Fold some into the state note instead.`)
      }
      const put: Put = existing
        ? { id: existing.id, body: note.text, ...(note.title !== undefined ? { title: note.title } : {}) }
        : { body: note.text, type: note.kind, title: note.title ?? '', scope: 'job', scopeId: jobId }
      const saved = apply([put], [], { kind: 'noted', writer: origin.writer ?? 'bot', sessionId: origin.sessionId ?? null, jobId })
      return { id: saved.ids[0]!, rev: saved.rev, replaced: !!existing }
    })

  /** Keep only the latest matching checkpoints in prompts. Hidden notes remain in history. */
  const writeCheckpointNote = (
    jobId: string,
    note: { title: string; text: string },
    origin: { sessionId: string | null; note: string | null },
    opts: { prefix: string; keep: number }
  ): { id: number; rev: number } =>
    transaction(() => {
      const older = all<{ id: number }>(
        `select id from memory_current where scope = 'job' and scope_id = ? and type = 'progress' and substr(title, 1, ?) = ? order by id desc`,
        jobId,
        opts.prefix.length,
        opts.prefix
      ).map((r) => r.id)
      const closes = older.slice(Math.max(0, opts.keep - 1))
      const count = one<{ n: number }>(`select count(*) as n from memory_current where scope = 'job' and scope_id = ?`, jobId)?.n ?? 0
      if (count - closes.length >= JOB_NOTE_LIMIT) throw new Error(`This job already has ${JOB_NOTE_LIMIT} notes.`)
      const saved = apply([{ body: note.text, type: 'progress', title: note.title, scope: 'job', scopeId: jobId }], closes, {
        kind: 'noted',
        writer: 'bot',
        sessionId: origin.sessionId,
        jobId,
        note: origin.note
      })
      return { id: saved.ids[0]!, rev: saved.rev }
    })

  const jobNotes = (jobId: string) => records('job', jobId)

  const archive = (
    type: 'job' | 'conversation',
    scopeId: string,
    summary: string,
    opts: { title: string; aliases?: string[]; sessionId?: string | null; jobId?: string | null; writer?: MemoryWriter }
  ): { id: number; rev: number | null } =>
    transaction(() => {
      const existing = one<{ id: number }>(`select id from memory_records where scope = 'archive' and type = ? and scope_id = ?`, type, scopeId)
      const now = existing ? getRecord(existing.id) : undefined
      if (now && now.body === summary && now.title === opts.title && (!opts.aliases || JSON.stringify(now.aliases) === JSON.stringify(opts.aliases)))
        return { id: now.id, rev: null }
      const saved = apply(
        [{ ...(existing ? { id: existing.id } : {}), body: summary, type, title: opts.title, aliases: opts.aliases ?? [], scope: 'archive', scopeId }],
        [],
        { kind: 'archived', writer: opts.writer ?? 'archiver', sessionId: opts.sessionId ?? null, jobId: type === 'job' ? scopeId : (opts.jobId ?? null) }
      )
      return { id: saved.ids[0]!, rev: saved.rev }
    })

  /** Rearchiving a job adds a version. Summaries are available through recall only. */
  const archiveJob = (jobId: string, summary: string, opts: { title: string; aliases?: string[]; sessionId?: string | null; writer?: MemoryWriter }) =>
    archive('job', jobId, summary, opts)

  const archiveConversation = (sessionId: string, summary: string, opts: { title: string; aliases?: string[]; jobId?: string | null; writer?: MemoryWriter }) =>
    archive('conversation', sessionId, summary, { ...opts, sessionId })

  /** Each conversation segment is searchable only by the originating bot. */
  const archiveChat = (botId: string, record: { title: string; body: string }, opts: { sessionId: string | null }): { id: number; rev: number } =>
    transaction(() => {
      const saved = apply([{ body: record.body, type: 'chat', title: record.title, aliases: [], scope: 'archive', scopeId: botId }], [], {
        kind: 'archived',
        writer: 'archiver',
        sessionId: opts.sessionId
      })
      return { id: saved.ids[0]!, rev: saved.rev }
    })

  const forgetJob = (jobId: string): number =>
    destroy(() =>
      Number(
        run(`delete from memory_records where (scope = 'job' and scope_id = ?) or (scope = 'archive' and type = 'job' and scope_id = ?)`, jobId, jobId).changes
      )
    )

  /** Search the shared profile and archive, plus the current bot’s playbook, private chats and job notes. */
  const recall = (query: string, scope: RecallScope = {}): RecallHit[] => {
    const match = ftsQuery(query)
    if (!match) return []
    return all<{
      id: number
      scope: string
      scope_id: string | null
      type: string
      title: string
      aliases: string
      body: string
      updated_at: number
      source_session_id: string | null
    }>(
      `select c.id, c.scope, c.scope_id, c.type, c.title, c.aliases, c.body, c.updated_at, c.source_session_id
         from memory_search join memory_current c on c.id = memory_search.rowid
        where memory_search match ?
          and (c.scope = 'profile' or (c.scope = 'archive' and (c.type != 'chat' or c.scope_id = ?))
               or (c.scope = 'bot' and c.scope_id = ?) or (c.scope = 'job' and c.scope_id = ?))
        order by bm25(memory_search, 4.0, 4.0, 1.0) limit ?`,
      match,
      scope.botId ?? null,
      scope.botId ?? null,
      scope.jobId ?? null,
      Math.max(1, Math.min(50, scope.limit ?? 8))
    ).map((r) => ({
      id: r.id,
      scope: r.scope as MemoryScope,
      scopeId: r.scope_id,
      type: r.type,
      title: r.title,
      aliases: parseAliases(r.aliases),
      body: r.body,
      updatedAt: r.updated_at,
      sourceSessionId: r.source_session_id
    }))
  }

  /** Apply one revision, skipping records changed since planning and additions beyond the profile limit. */
  const reconcile = (plan: ReconcilePlan, note: string): { rev: number | null; added: string[]; removed: string[]; applied: string[]; skipped: number } =>
    transaction(() => {
      const current = (id: number) => one<{ scope: string; body: string }>(`select scope, body from memory_current where id = ?`, id)
      const unchanged = (id: number, base: string) => {
        const r = current(id)
        return !!r && (r.scope === 'profile' || r.scope === 'bot') && r.body === base
      }
      let skipped = 0
      let room = Math.max(0, MEMORY_LIMIT - profile().length)
      const puts: Put[] = []
      const closes: number[] = []
      const removed: string[] = []
      const applied: string[] = []
      for (const change of plan.changes) {
        const adds = change.puts.filter((p) => p.id === undefined && p.scope === 'profile').length
        const fresh =
          change.puts.every((p) => p.id === undefined || unchanged(p.id, p.base ?? '')) && change.closes.every((c) => unchanged(c.id, c.base))
        if (!fresh || adds > room) {
          skipped++
          continue
        }
        room -= adds
        applied.push(change.what)
        for (const p of change.puts) {
          if (p.base !== undefined) removed.push(p.base)
          puts.push({
            ...(p.id !== undefined ? { id: p.id } : { type: p.type ?? 'person', title: p.title ?? '', aliases: [], scope: p.scope, scopeId: p.scopeId }),
            body: p.body,
            source: { jobId: p.jobId, sessionId: p.sessionId }
          })
        }
        for (const c of change.closes) {
          closes.push(c.id)
          removed.push(c.base)
        }
      }
      if (puts.length === 0 && closes.length === 0) return { rev: null, added: [], removed: [], applied: [], skipped }
      const saved = apply(puts, closes, { kind: 'reconciled', writer: 'reconciler', note })
      return { rev: saved.rev, added: puts.map((p) => p.body), removed, applied, skipped }
    })

  const playbooks = () => groupBy(toRecords(playbookRowsAt(FOREVER)), (r) => r.scopeId ?? '', (r) => r)

  return {
    records,
    profile,
    reconcile,
    playbooks,
    getRecord,
    memoryRev,
    changeMemory,
    clearMemory,
    restoreMemory,
    purgeRecord,
    recordVersions,
    memoryHistory,
    writeNote,
    writeCheckpointNote,
    jobNotes,
    archiveJob,
    archiveConversation,
    archiveChat,
    forgetJob,
    recall,
    /** Pin the revision on first use to keep the system prompt stable for the chat. */
    sessionMemoryRev: (sessionId: string): number => {
      const row = one<{ memory_rev: number | null }>('select memory_rev from sessions where id = ?', sessionId)
      if (row?.memory_rev != null) return row.memory_rev
      const rev = memoryRev()
      run('update sessions set memory_rev = ? where id = ?', rev, sessionId)
      return rev
    }
  }
}
