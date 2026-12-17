// Local-only Phase 1 API. Only apply text increments to their exact base sequence.
export type CoreKind = 'desktop' | 'chat' | 'background'
/** Counts from local tools in this revision. No field values or screenshots. */
export interface CoreOutcome {
  state: 'verified' | 'read' | 'unverified' | 'partial' | 'blocked' | 'denied' | 'failed' | 'uncertain'
  observations: number
  verified: number
  unverified: number
  blocked: number
  failed: number
  skipped: number
}
export interface CoreRun {
  sessionId: string
  turnId: string
  revision: number
  kind: CoreKind
  status: 'running' | 'correcting' | 'stopping' | 'stopped' | 'complete' | 'error'
  text: string
  answer: string
  activity: string | null
  error: string | null
  startedAt: number
  correction: string | null
  outcome?: CoreOutcome
}

export interface CoreSnapshot {
  enabled: boolean
  seq: number
  runs: CoreRun[]
}

export type CoreEvent = CoreSnapshot | { seq: number; from: number; append: [string, string][] }

export type CoreCommand = { version: 1; commandId: string } & (
  | { kind: 'start'; mode: CoreKind; text: string; attachmentIds?: string[] }
  | { kind: 'correct'; sessionId: string; expectedRevision: number; text: string }
  | { kind: 'stop'; sessionId: string }
)

export interface CoreReceipt {
  commandId: string
  status: 'accepted' | 'duplicate' | 'conflict' | 'denied'
  sessionId?: string
  revision?: number
  reason?: string
  releaseUncertain?: boolean
}

export interface CoreApi {
  snapshot(): Promise<CoreSnapshot>
  onEvent(listener: (event: CoreEvent) => void): () => void
  command(input: CoreCommand): Promise<CoreReceipt>
  orbBounds(width: number, height: number): void
  orbHits(rects: { x: number; y: number; width: number; height: number }[], stopSession?: string): void
  onRearm(listener: () => void): () => void
  removePoint(id: string): void
  retryRelease(): Promise<boolean>
  openCompanion(): void
}
