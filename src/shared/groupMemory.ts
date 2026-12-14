export const GROUP_NOTE_LIMIT = 1_000

export interface GroupNote {
  id: string
  revision: number
  body: string
  deleted: boolean
  createdAt: number
  /** The user turn that led to an accepted suggestion. */
  sourceId: string | null
}

export interface GroupSuggestion {
  id: string
  body: string
  sourceId: string
  createdAt: number
}

export interface GroupMemory {
  notes: GroupNote[]
  /** Recent revisions, including deletions, newest first. */
  history: GroupNote[]
  suggestions: GroupSuggestion[]
  suggestionsEnabled: boolean
  sharedFactIds: number[]
}

export type GroupMemoryChange =
  | { type: 'save'; body: string; id?: string; revision?: number }
  | { type: 'delete' | 'restore'; id: string; revision: number }
  /** Each version count comes from the corresponding profile record the user reviewed. */
  | { type: 'share'; factIds: number[]; versions: number[] }
  | { type: 'suggestions'; enabled: boolean }
  | { type: 'accept'; id: string; body?: string }
  | { type: 'dismiss'; id: string }
