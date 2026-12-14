// The wire between Tomo on the computer and a device using it over remote access (main/remote.ts
// and the page's lib/web.ts): one WebSocket per open page, JSON messages both ways.
//
// The computer is the only source of truth. Everything main tells the windows goes into one log in
// the order it happened (main/syncLog.ts), each entry numbered; every device hears the same entries
// in the same order. A device says which number it saw last when it connects, and the computer
// sends what came after. A restart, missing history or large backlog requires a snapshot.
//
// Calls have monotonically increasing IDs per page. Retried reads can run afresh. A repeated
// write gets its original answer or an explicit error if the answer is no longer available.

import type { IpcResult } from './types'

/** UTF-8 bytes in a complete client WebSocket message, including its JSON envelope. */
export const MAX_CALL_BYTES = 8 * 1024 * 1024

export type ClientMessage =
  /**
   * First on every connection: who this page is, and the last entry it saw (seq 0 and no epoch:
   * none). `done`: every call of this page numbered below it has had its answer, which the computer
   * need not keep for a resend any more.
   */
  | { t: 'hello'; client: string; epoch: string | null; seq: number; done?: number; earlyWelcome?: boolean }
  | { t: 'call'; id: number; channel: string; args: unknown[] }
  | { t: 'ping' }
  /** The answer to the computer's ping, acknowledging calls as in hello. */
  | { t: 'pong'; done?: number }

export type ServerMessage =
  /**
   * With earlyWelcome, the page can flush queued calls before downloading any replay.
   * A reset means the page needs a snapshot instead.
   */
  | { t: 'welcome'; epoch: string; seq: number; reset: null | 'restarted' | 'behind'; device: string; replaying?: boolean }
  /** Replay finished, including gaps left by the caller's own events. */
  | { t: 'caughtUp'; seq: number }
  /** An entry of the log: what main sent the windows on `channel`. */
  | { t: 'ev'; seq: number; channel: string; payload: unknown }
  | { t: 'ret'; id: number; result: IpcResult<unknown> }
  | { t: 'ping' }
  | { t: 'pong' }

/** The page's connection, for what it shows (a "Reconnecting" pill). */
export type Connection = 'connecting' | 'online' | 'offline'

/** How often each side speaks when there is nothing else to say. */
export const HEARTBEAT_MS = 15_000
/** Silence this long means the other side is gone, though the socket may look open (a phone that slept). */
export const SILENCE_MS = 40_000
