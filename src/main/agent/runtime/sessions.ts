// Sessions on disk: one `<id>.jsonl` per session, one entry per line. Each entry holds the
// Responses API items it added to the conversation (the user's message, a model call's output, tool
// results) and points at the entry before it, so a session is a tree: resuming at an entry reads its
// chain back to the start, and a fork copies that chain into a new file. An entry's uuid is the
// uuid of the message the query emitted for it, which the app keeps as its checkpoint.
import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'

/** A Responses API input item, as the API takes it back. */
export type Item = Record<string, unknown> & { type: string }

export interface Entry {
  uuid: string
  parentUuid: string | null
  kind: 'user' | 'assistant' | 'tools'
  items: Item[]
  /** The session's running cost in dollars after this entry. */
  cost: number
  /** A model call that failed: what the user was told (no items). Kept so a reply that ended on it can be resumed there. */
  error?: string
  /** Tool calls in a 'tools' entry whose result was an error, by call id. */
  failed?: string[]
  /**
   * Tool calls about to run, by call id: written (and flushed) before a call that can change things
   * starts, so a crash before its result is saved leaves a record that it may have run.
   */
  running?: string[]
  /** Deferred tools loaded so far (ToolSearch), by name. */
  loaded?: string[]
  at: string
}

export const sessionFile = (dir: string, id: string) => join(dir, `${id}.jsonl`)

const parseEntries = (text: string, out: Entry[]) => {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const e = JSON.parse(line) as Entry
      if (e && typeof e.uuid === 'string' && Array.isArray(e.items)) out.push(e)
    } catch {
      // A line cut short by a crash: the entries before it still count.
    }
  }
  return out
}

/**
 * Sessions read lately, by file: their entries and how many bytes of the file they came from.
 * A session's file only grows (entries are appended), and every turn of a chat resumes it, so
 * a turn reads only what was appended since, not the whole conversation again: in a long chat
 * with tool output that was megabytes parsed per message. A file that shrank or changed in
 * another way is read whole.
 */
const recent = new Map<string, { size: number; mtimeMs: number; ino: number; entries: Entry[] }>()
const RECENT_FILES = 16
/** And at most this many bytes of them: a computer-use session's screenshots run to tens of MB. */
const RECENT_BYTES = 64 * 1024 * 1024

const trimRecent = () => {
  let bytes = 0
  for (const r of recent.values()) bytes += r.size
  // The newest read stays, whatever its size: the next turn of that chat reads only what it added.
  while (recent.size > 1 && (recent.size > RECENT_FILES || bytes > RECENT_BYTES)) {
    const [oldest, r] = recent.entries().next().value!
    recent.delete(oldest)
    bytes -= r.size
  }
}

export const readEntries = (file: string): Entry[] => {
  let st: { size: number; mtimeMs: number; ino: number }
  try {
    st = statSync(file)
  } catch {
    recent.delete(file)
    return []
  }
  const known = recent.get(file)
  recent.delete(file)
  let entries: Entry[]
  if (known && known.ino === st.ino && known.size === st.size && known.mtimeMs === st.mtimeMs) entries = known.entries
  else if (known && known.ino === st.ino && st.size > known.size) {
    // Only up to the last complete line: one still being written is read next time.
    const tail = readFrom(file, known.size, st.size)
    const end = tail.lastIndexOf(0x0a) + 1
    entries = parseEntries(tail.subarray(0, end).toString('utf8'), known.entries.slice())
    st = { ...st, size: known.size + end }
  } else {
    const all = readFileSync(file)
    const end = all.lastIndexOf(0x0a) + 1
    // A last line with no newline (cut off by a crash) still counts if it parses, as before.
    entries = parseEntries(all.toString('utf8'), [])
    if (end < all.length) return entries
    st = { ...st, size: end }
  }
  recent.set(file, { ...st, entries })
  trimRecent()
  return entries.slice()
}

const readFrom = (file: string, from: number, to: number) => {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(to - from)
    let read = 0
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, from + read)
      if (n === 0) break
      read += n
    }
    return buf.subarray(0, read)
  } finally {
    closeSync(fd)
  }
}

/** The entries from the start of the session to `at` (the newest entry when absent), oldest first. */
export const chainOf = (entries: Entry[], at?: string): Entry[] => {
  if (entries.length === 0) return []
  const byId = new Map(entries.map((e) => [e.uuid, e]))
  let cur = at ? byId.get(at) : entries[entries.length - 1]
  if (!cur) throw Object.assign(new Error(`No message ${at} in the session to resume from.`), { code: 'no_checkpoint' })
  const chain: Entry[] = []
  const seen = new Set<string>()
  while (cur && !seen.has(cur.uuid)) {
    seen.add(cur.uuid)
    chain.push(cur)
    if (!cur.parentUuid) break
    const parent = byId.get(cur.parentUuid)
    // A chain with a hole would send the model half a conversation as if it were all of it.
    if (!parent) throw Object.assign(new Error(`The session is missing message ${cur.parentUuid}, which ${at ?? 'its newest message'} follows.`), { code: 'no_checkpoint' })
    cur = parent
  }
  return chain.reverse()
}

/** What the model is told of a call that had started when the reply stopped (the app quit or crashed) and has no result. */
export const INTERRUPTED_RUNNING =
  'This tool call had started when the reply stopped (the app quit or crashed) and its result was lost, so it may or may not have taken effect. Check whether it did before running it again.'

/** How many tool results with images (screenshots) a model call carries the images of. */
export const KEEP_IMAGES = 4
/** What an older tool result's image is replaced with. */
export const IMAGE_OMITTED = '[screenshot omitted — taken earlier]'

const hasImage = (i: Item) => i.type === 'function_call_output' && Array.isArray(i.output) && (i.output as Item[]).some((p) => p.type === 'input_image')

/**
 * The images of all but the newest tool results that have them are left out (the text stays).
 * Every call carries the whole conversation, so 200 screenshots kept made each request 51 MB. They
 * go in steps of `keep`, so the start of the prompt, which the cache reuses, changes once every
 * `keep` new images rather than with each: between `keep` and 2 × `keep` - 1 images are kept. The
 * session file keeps them all (a log export shows them).
 */
export const withRecentImages = (items: Item[], keep = KEEP_IMAGES): Item[] => {
  const at = items.flatMap((i, n) => (hasImage(i) ? [n] : []))
  const drop = Math.floor((at.length - keep) / keep) * keep
  if (drop <= 0) return items
  const dropped = new Set(at.slice(0, drop))
  return items.map((i, n) =>
    dropped.has(n) ? { ...i, output: (i.output as Item[]).map((p) => (p.type === 'input_image' ? { type: 'input_text', text: IMAGE_OMITTED } : p)) } : i
  )
}

/**
 * The conversation a chain holds, ready to send: a tool call whose result never came (the reply
 * stopped in between) gets one saying so, and a result with no call is dropped, since the API
 * refuses both. Older screenshots are left out (withRecentImages).
 */
export const inputOf = (chain: Entry[]): Item[] => {
  const items = chain.flatMap((e) => e.items)
  const started = new Set(chain.flatMap((e) => e.running ?? []))
  const calls = new Set(items.filter((i) => i.type === 'function_call').map((i) => i.call_id as string))
  const outputs = new Set(items.filter((i) => i.type === 'function_call_output').map((i) => i.call_id as string))
  const out: Item[] = []
  for (const [n, i] of items.entries()) {
    if (i.type === 'function_call_output' && !calls.has(i.call_id as string)) continue
    out.push(i)
    if (i.type !== 'function_call' || outputs.has(i.call_id as string)) continue
    // Answer it after the calls next to it, where its result would have come.
    const next = items[n + 1]
    if (next?.type === 'function_call') continue
    for (const c of items.slice(0, n + 1).reverse()) {
      if (c.type !== 'function_call') break
      if (outputs.has(c.call_id as string)) continue
      out.push({ type: 'function_call_output', call_id: c.call_id, output: started.has(c.call_id as string) ? INTERRUPTED_RUNNING : 'The user stopped the reply before this tool call ran.' })
      outputs.add(c.call_id as string)
    }
  }
  return withRecentImages(out)
}

/** Told to the model in place of the turns left out to fit its context window. */
export const TURNS_LEFT_OUT = "Earlier turns of this conversation were left out here to fit the model's context window."

/**
 * The newest whole turns of `items` (each starts at a user message) that come to at most `keep` (a
 * fraction) of its size, after a note saying earlier ones were left out; at least the last turn.
 * A tool call and its result are in the same turn, so they stay together. Null when there is only
 * one turn, and nothing to leave out.
 */
export const newestTurns = (items: Item[], keep: number): Item[] | null => {
  const starts = items.flatMap((i, n) => (n > 0 && i.type === 'message' && i.role === 'user' ? [n] : []))
  if (starts.length === 0) return null
  const sizes = items.map((i) => JSON.stringify(i).length)
  const total = sizes.reduce((a, b) => a + b, 0)
  let cut = starts.at(-1)!
  let before = 0
  let from = 0
  for (const s of starts) {
    for (; from < s; from++) before += sizes[from]!
    if (total - before <= keep * total) {
      cut = s
      break
    }
  }
  const kept = items.slice(cut)
  const calls = new Set(kept.filter((i) => i.type === 'function_call').map((i) => i.call_id))
  return [
    { type: 'message', role: 'developer', content: [{ type: 'input_text', text: TURNS_LEFT_OUT }] },
    ...kept.filter((i) => i.type !== 'function_call_output' || calls.has(i.call_id))
  ]
}

/** Whether `file` ends partway through a line (a write cut short by a crash). */
const endsMidLine = (file: string) => {
  let fd: number
  try {
    fd = openSync(file, 'r')
  } catch {
    return false
  }
  try {
    const size = statSync(file).size
    if (size === 0) return false
    const last = Buffer.alloc(1)
    readSync(fd, last, 0, 1, size - 1)
    return last[0] !== 0x0a
  } finally {
    closeSync(fd)
  }
}

/** Appends entries to a session file, one write at a time, in order. */
export class SessionWriter {
  private chain: Promise<void> = Promise.resolve()
  private failed: Error | null = null
  /** Whether the file's end was checked: a line a crash cut short is ended before the first entry. */
  private checked = false
  constructor(readonly file: string) {}

  static create(dir: string, id: string) {
    mkdirSync(dir, { recursive: true })
    return new SessionWriter(sessionFile(dir, id))
  }

  write(entries: Entry[]) {
    if (entries.length === 0) return
    let text = entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
    if (!this.checked) {
      this.checked = true
      // Appended onto a partial line, the first entry would be unreadable along with it.
      if (endsMidLine(this.file)) text = `\n${text}`
    }
    this.chain = this.chain
      .then(() => appendFile(this.file, text))
      .catch((e) => {
        this.failed ??= e as Error
      })
  }

  /** Waits for every write so far; throws if one failed. */
  async flush() {
    await this.chain
    if (this.failed) throw this.failed
  }
}
