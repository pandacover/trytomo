/**
 * One log of what main tells the places Tomo is open, in the order it happened (see @shared/sync).
 * Each entry gets the next number, at once, in the call that publishes it: no two places can hear
 * two entries in different orders. The log keeps the latest entries, up to a count and a size, so a
 * device that dropped off can be sent what it missed.
 *
 * An entry can name the client whose call it echoes (`origin`): that client already shows the
 * change, and is not sent it, now or in a catch-up.
 *
 * No Electron here: tests drive it directly.
 */
import { randomBytes } from 'node:crypto'

export interface Entry {
  readonly seq: number
  readonly channel: string
  readonly payload: unknown
  readonly origin: string | undefined
  /** The entry as it goes on the wire, made once for every device. */
  readonly line: string
}

export type Listener = (entry: Entry) => void

export interface SyncLog {
  /** New for every start of the app: numbers from another run mean nothing to this one. */
  readonly epoch: string
  /** The last number given out (0 before the first). */
  readonly seq: () => number
  readonly publish: (channel: string, payload: unknown, origin?: string) => Entry
  /**
   * What came after `seq`, for a client that saw up to it in `epoch`; entries it made itself left
   * out. `restarted` when its epoch isn't this one, `behind` when the log no longer reaches back.
   */
  readonly since: (epoch: string | null, seq: number, client: string) => Entry[] | 'restarted' | 'behind'
  /** Hears every entry as it's published, in order. */
  readonly listen: (listener: Listener) => () => void
  /**
   * Whether to keep entries for catching up (remote access on). Off, entries are only numbered and
   * nothing is kept: a page back after that is told it's behind, and reloads.
   */
  readonly keep: (on: boolean) => void
}

export interface SyncLogOptions {
  readonly maxEntries?: number
  readonly maxBytes?: number
  readonly epoch?: string
  /** Keeps entries from the start (tests); the app turns keeping on with remote access. */
  readonly keep?: boolean
}

/** A streamed reply is one entry a line: thousands make a long hour's work. */
const MAX_ENTRIES = 5000
const MAX_BYTES = 16 * 1024 * 1024

export const makeSyncLog = (options: SyncLogOptions = {}): SyncLog => {
  const maxEntries = options.maxEntries ?? MAX_ENTRIES
  const maxBytes = options.maxBytes ?? MAX_BYTES
  const epoch = options.epoch ?? randomBytes(6).toString('hex')
  const entries: Entry[] = []
  let bytes = 0
  let last = 0
  const listeners = new Set<Listener>()
  let keeping = options.keep ?? true

  const publish = (channel: string, payload: unknown, origin?: string): Entry => {
    const seq = ++last
    // Nobody to tell and nothing to keep (remote access off, the usual case): no work.
    if (!keeping && listeners.size === 0) return { seq, channel, payload, origin, line: '' }
    const entry: Entry = { seq, channel, payload, origin, line: JSON.stringify({ t: 'ev', seq, channel, payload }) }
    if (keeping) {
      entries.push(entry)
      bytes += entry.line.length
    }
    while (entries.length > maxEntries || (bytes > maxBytes && entries.length > 1)) bytes -= entries.shift()!.line.length
    for (const l of listeners) l(entry)
    return entry
  }

  const since = (from: string | null, seq: number, client: string): Entry[] | 'restarted' | 'behind' => {
    // A page that never connected has seen nothing, and has nothing to catch up on: it loads what it shows itself.
    if (from === null) return []
    if (from !== epoch || seq > last) return 'restarted'
    if (seq === last) return []
    const first = entries[0]?.seq ?? last + 1
    // It needs seq + 1 onwards; the log must still hold that one.
    if (seq + 1 < first) return 'behind'
    return entries.slice(seq + 1 - first).filter((e) => e.origin !== client)
  }

  return {
    epoch,
    seq: () => last,
    publish,
    since,
    listen: (l) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
    keep: (on) => {
      keeping = on
      if (!on) {
        entries.length = 0
        bytes = 0
      }
    }
  }
}
