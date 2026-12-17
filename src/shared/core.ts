// Local-only Phase 1 API. Events replace the current view. Ignore older sequence numbers.
export type CoreKind = 'desktop' | 'chat' | 'background'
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
}

export interface CoreSnapshot {
  enabled: boolean
  seq: number
  runs: CoreRun[]
}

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
}

export interface CoreApi {
  snapshot(): Promise<CoreSnapshot>
  onEvent(listener: (snapshot: CoreSnapshot) => void): () => void
  command(input: CoreCommand): Promise<CoreReceipt>
  orbBounds(width: number, height: number): void
  orbHits(rects: { x: number; y: number; width: number; height: number }[]): void
  openCompanion(): void
}
