import type { CoreKind, CoreOutcome } from '@shared/core'
import type { WindowInfo } from '../computer/platform/types'
import type { DesktopMemory } from './recovery'

/** One invocation per revision. Cancellation closes the gate before the next invocation starts. */
export interface CoreAttempt {
  readonly sessionId: string
  readonly turnId: string
  readonly revision: number
  readonly kind: CoreKind
  readonly text: string
  readonly corrections: readonly string[]
  readonly attachmentIds: readonly string[]
  readonly targetWindow?: WindowInfo
  /** Main process only. Shared across revisions of this task, never sent over IPC. */
  readonly memory?: DesktopMemory
  report?(outcome: CoreOutcome): void
  readonly signal: AbortSignal
  /** Corrections cannot transfer an active session to a different primary bot. */
  bindOwner(botId: string): boolean
  textDelta(delta: string): void
  activity(label: string | null): void
  stop(): void
}

export type CoreExecutor = (attempt: CoreAttempt) => Promise<void>
