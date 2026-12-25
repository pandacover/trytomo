// One JSONL file per session. A checkpoint UUID selects a branch via parentUuid. Forks copy only that chain.
import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'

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

// Cache parsed prefixes across turns. Reparse the file if it shrinks or gets replaced.
const recent = new Map<string, { size: number; mtimeMs: number; ino: number; entries: Entry[] }>()
const RECENT_FILES = 16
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
  const byId = new Map<string, Entry>()
  for (const e of entries) byId.set(e.uuid, e)
  let cur = at ? byId.get(at) : entries[entries.length - 1]
  if (!cur) throw Object.assign(new Error(`No message ${at} in the session to resume from.`), { code: 'no_checkpoint' })
  const chain: Entry[] = []
  while (cur) {
    if (chain.length >= byId.size) throw Object.assign(new Error(`Cycle at message ${cur.uuid} in the session.`), { code: 'no_checkpoint' })
    chain.push(cur)
    if (!cur.parentUuid) break
    const parent = byId.get(cur.parentUuid)
    // A chain with a hole would send the model half a conversation as if it were all of it.
    if (!parent) throw Object.assign(new Error(`The session is missing message ${cur.parentUuid}, which ${at ?? 'its newest message'} follows.`), { code: 'no_checkpoint' })
    cur = parent
  }
  return chain.reverse()
}

export const INTERRUPTED_RUNNING =
  'This tool call had started when the reply stopped (the app quit or crashed) and its result was lost, so it may or may not have taken effect. Check whether it did before running it again.'

/** How many tool results with images (screenshots) a model call carries the images of. */
export const KEEP_IMAGES = 4
export const IMAGE_OMITTED = '[screenshot omitted — taken earlier]'

export const hasImage = (i: Item) => i.type === 'function_call_output' && Array.isArray(i.output) && (i.output as Item[]).some((p) => p.type === 'input_image')

// Remove old screenshots in batches to keep the prompt prefix cacheable. Preserve originals for export.
export const withRecentImages = (items: Item[], keep = KEEP_IMAGES, userImages?: ReadonlySet<Item>): Item[] => {
  // A user observation can move to a matching tool receipt during compaction.
  // It still sits outside the rolling window of tool screenshots.
  const counts = (part: Item) => part.type === 'input_image' && !userImages?.has(part)
  const at: number[] = []
  for (const [n, item] of items.entries()) {
    if (item.type === 'function_call_output' && Array.isArray(item.output) && item.output.some(counts)) at.push(n)
  }
  const drop = Math.floor((at.length - keep) / keep) * keep
  if (drop <= 0) return items
  const out = items.slice()
  for (let n = 0; n < drop; n++) {
    const i = at[n]!
    const parts = items[i]!.output as Item[]
    out[i] = { ...items[i]!, output: parts.map((p) => (counts(p) ? { type: 'input_text', text: IMAGE_OMITTED } : p)) }
  }
  return out
}

// Repair missing tool results and skip orphan outputs before replaying the session.
// A request may compact this list before the image cutoff. Its items still
// belong to the journal and may be part of a live WebSocket prefix.
export const inputOf = (
  chain: Entry[],
  compact?: (context: Item[], userImages: Set<Item>) => void,
  optimizeImages?: (context: Item[], userImages: ReadonlySet<Item>) => void
): Item[] => {
  const started = new Set<string>()
  const outputs = new Set<string>()
  for (const e of chain) {
    if (e.running) for (const id of e.running) started.add(id)
    for (const i of e.items) if (i.type === 'function_call_output') outputs.add(i.call_id as string)
  }
  const calls = new Set<string>()
  const out: Item[] = []
  for (const e of chain) {
    for (const i of e.items) {
      const id = i.call_id as string
      if (i.type === 'function_call_output' && !calls.has(id)) continue
      if (i.type === 'function_call') calls.add(id)
      out.push(i)
    }
    // A parallel batch can finish out of order. Repair every missing result, even if the
    // last call succeeded. All calls from one response belong to the same assistant entry.
    if (e.kind !== 'assistant') continue
    for (const i of e.items) {
      const id = i.call_id as string
      if (i.type !== 'function_call' || outputs.has(id)) continue
      out.push({ type: 'function_call_output', call_id: id, output: started.has(id) ? INTERRUPTED_RUNNING : 'The user stopped the reply before this tool call ran.' })
      outputs.add(id)
    }
  }
  if (!compact) return withRecentImages(out)
  const userImages = new Set<Item>()
  compact(out, userImages)
  const context = withRecentImages(out, KEEP_IMAGES, userImages)
  optimizeImages?.(context, userImages)
  return context
}

export const TURNS_LEFT_OUT = "Earlier turns of this conversation were left out here to fit the model's context window."

// Trim at user turns so calls stay with their results. Keep at least the final turn.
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

const endsMidLine = (file: string) => {
  const size = statSync(file, { throwIfNoEntry: false })?.size
  return !!size && readFrom(file, size - 1, size)[0] !== 0x0a
}

/** Appends entries to a session file, one write at a time, in order. */
export class SessionWriter {
  private chain: Promise<void> = Promise.resolve()
  private failed: Error | null = null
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
    // Don't append descendants of a missing entry. Persist the journal before an action runs.
    const flush = entries.some((e) => e.running?.length)
    this.chain = this.chain
      .then(() => (this.failed ? undefined : appendFile(this.file, text, { flush })))
      .catch((e) => {
        this.failed ??= e as Error
      })
  }

  async flush() {
    await this.chain
    if (this.failed) throw this.failed
  }
}
