import type { CoreKind } from '@shared/core'
import type { WindowInfo } from '../computer/platform/types'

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
  readonly signal: AbortSignal
  /** Corrections cannot transfer an active session to a different primary bot. */
  bindOwner(botId: string): boolean
  textDelta(delta: string): void
  activity(label: string | null): void
  stop(): void
}

export type CoreExecutor = (attempt: CoreAttempt) => Promise<void>
