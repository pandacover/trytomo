import type { Mode } from './tools'

const HAND_OVER = /\b(just do it|do it (for me|yourself)|you do it|go ahead and do it)\b/i
const LEARN =
  /\b(show me (how|where)|teach me|walk me through|talk me through|guide me|how (do|can|could|should|would) i|i want to learn|help me learn|let me do it|i('ll| will) do it myself)\b|^\s*how to\b/i
const REQUEST = /\b(can|could|would|will) you\b|\bplease\b|\bfor me\b/i
const CARRY_ON = /^\s*(ok(ay)?|next|done|go on|continue|got it|yes|yep|sure|i did it|did it|and|then|now|also|what now|what next|what's next)\b/i

export const handsOver = (text: string) => HAND_OVER.test(text)

/** Follow-ups and plain questions retain the previous mode. Other ambiguous requests default to acting. */
export const decideMode = (text: string, previous: Mode): Mode => {
  if (handsOver(text)) return 'do'
  if (LEARN.test(text)) return 'teach'
  if (REQUEST.test(text)) return 'do'
  if (CARRY_ON.test(text) || text.trim().endsWith('?')) return previous
  return 'do'
}
