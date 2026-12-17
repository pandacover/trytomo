// Optional driver hooks. A host may supply its own monitor.
export type Signal = 'same_result' | 'same_call' | 'same_error' | 'alternating' | 'repeated_text' | 'no_progress'

export interface Pause {
  signal: Signal
  /** For the user, in plain words: what was noticed. */
  reason: string
  step: number
}

/** How the watch stops a reply that isn't at a tool call (the driver interrupts the query). */
export interface WatchControl {
  stop(p: Pause): void
}

/** The answer to a tool result reported from a PostToolUse hook: words for the model, and whether to stop. */
export interface HookAnswer {
  context: string | null
  stop: Pause | null
}

export interface Watch {
  /** A model call: one per assistant message id. */
  step(id: string): void
  call(id: string, name: string, input: unknown): void
  /** A tool's result from a hook, which can answer with a nudge or stop the reply. */
  hook(id: string, name: string, input: unknown, output: unknown, isError: boolean): HookAnswer
  /** A tool's result from the message stream; ignored when its hook already reported it. */
  result(id: string, output: unknown, isError: boolean): void
  /** The runtime skipped this planned call without dispatching it. */
  skipped?(id: string): void
  text(delta: string): void
  readonly paused: Pause | null
  /** The reply ended: a judge still reading is cancelled. */
  end(): void
}
