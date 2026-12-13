// Number events synchronously for ordered replay. Skip the caller’s own optimistic changes on live delivery and reconnect.
import { randomBytes } from 'node:crypto'

export interface Entry {
  readonly seq: number
  readonly channel: string
  readonly payload: unknown
  readonly origin: string | undefined
  /** The entry as it goes on the wire, made once for every device. */
  readonly line: string
  readonly bytes: number
}

export type Listener = (entry: Entry) => void

export interface SyncLog {
  /** New for every start of the app: numbers from another run mean nothing to this one. */
  readonly epoch: string
  readonly seq: () => number
  readonly publish: (channel: string, payload: unknown, origin?: string) => Entry
  /**
   * What came after `seq`, for a client that saw up to it in `epoch`; entries it made itself left
   * out. `restarted` when its epoch isn't this one, `behind` when the log no longer reaches back.
   */
  readonly since: (epoch: string | null, seq: number, client: string) => Entry[] | 'restarted' | 'behind'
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
    if (!keeping && listeners.size === 0) return { seq, channel, payload, origin, line: '', bytes: 0 }
    const line = JSON.stringify({ t: 'ev', seq, channel, payload })
    const entry: Entry = { seq, channel, payload, origin, line, bytes: Buffer.byteLength(line) }
    if (keeping) {
      entries.push(entry)
      bytes += entry.bytes
      while (entries.length && (entries.length > maxEntries || bytes > maxBytes)) bytes -= entries.shift()!.bytes
    }
    for (const l of listeners) l(entry)
    return entry
  }

  const since = (from: string | null, seq: number, client: string): Entry[] | 'restarted' | 'behind' => {
    // A page that never connected has seen nothing, and has nothing to catch up on: it loads what it shows itself.
    if (from === null) return []
    if (from !== epoch || seq > last) return 'restarted'
    const start = entries.length - (last - seq)
    if (start < 0 || !Number.isSafeInteger(start)) return 'behind'
    const missed: Entry[] = []
    for (let i = start; i < entries.length; i++) {
      const entry = entries[i]!
      if (entry.origin !== client) missed.push(entry)
    }
    return missed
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
