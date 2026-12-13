// The wire between Tomo on the computer and a device using it over remote access (main/remote.ts
// and the page's lib/web.ts): one WebSocket per open page, JSON messages both ways.
//
// The computer is the only source of truth. Everything main tells the windows goes into one log in
// the order it happened (main/syncLog.ts), each entry numbered; every device hears the same entries
// in the same order. A device says which number it saw last when it connects, and the computer
// sends what came after: a dropped connection catches up instead of reloading. Only when the
// computer restarted (a new `epoch`) or the device was gone longer than the log reaches back does
// it reload what it shows.
//
// Calls ride the same socket, in the order the page made them. Each has an id; a call resent after
// a drop with an id the computer already ran gets the first run's answer, not a second run.

import type { IpcResult } from './types'

export type ClientMessage =
  /**
   * First on every connection: who this page is, and the last entry it saw (seq 0 and no epoch:
   * none). `done`: every call of this page numbered below it has had its answer, which the computer
   * need not keep for a resend any more.
   */
  | { t: 'hello'; client: string; epoch: string | null; seq: number; done?: number }
  | { t: 'call'; id: number; channel: string; args: unknown[] }
  | { t: 'ping' }
  /** The answer to the computer's ping, acknowledging calls as in hello. */
  | { t: 'pong'; done?: number }

export type ServerMessage =
  /**
   * The answer to hello, before anything else. `reset` says the page couldn't be caught up and
   * must reload what it shows: the computer restarted, or the page was gone too long.
   */
  | { t: 'welcome'; epoch: string; seq: number; reset: null | 'restarted' | 'behind'; device: string }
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
