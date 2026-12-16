import { lookupReasons } from './platform/types'

// Older exported traces can still contain approval and inspection reasons.
export const decisionReasons = [...lookupReasons, 'routine', 'approval_required', 'access_denied',
  'approval_denied', 'stopped', 'uncertain_delivery', 'repeat_blocked'] as const
export type DecisionReason = typeof decisionReasons[number]
export type Decision = {
  reason: DecisionReason
  platform: 'windows' | 'macos' | 'linux'
  outcome: 'allowed' | 'approved' | 'blocked' | 'uncertain'
  inspections: 0 | 1
  elapsedMs: number
}
