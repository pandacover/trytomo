import type { Mode } from './tools'

// A handoff is a request, not a phrase mentioned in a question, quote or refusal.
const HAND_OVER = /^(?:(?:ok(?:ay)?|yes|please|actually|now|then|go ahead|can you|could you|would you|will you)[\s,!.]+)*(?:just do it(?: for me)?|you do it|go ahead and do it|do it (?:for me|yourself)|do it)(?:,? please)?[.!?\s]*$/i
const LEARN =
  /\b(show me (how|where)|teach me|walk me through|talk me through|guide me|how (do|can|could|should|would) i|i want to learn|help me learn|let me do it|i('ll| will) do it myself)\b|^\s*how to\b/i
const REQUEST = /\b(can|could|would|will) you\b|\bplease\b|\bfor me\b/i
const CARRY_ON = /^\s*(?:please\s+)?(ok(ay)?|next|done|go on|continue|got it|yes|yep|sure|i did it|did it|and|then|now|also|what now|what next|what's next)\b/i
const MENTION = /\b(?:just do it|do it (?:for me|yourself)|you do it)\b/i
const REFUSAL = /\b(?:do not|don't|never|not to)\b.*\bdo it\b/i

export const handsOver = (text: string) => {
  const t = text.trim()
  if (REFUSAL.test(t.replaceAll('’', "'"))) return false
  const request = t.replace(/^(?:show me how|walk me through it|teach me)[, ]+then\s+/i, '')
  return HAND_OVER.test(request)
}

/** Follow-ups and plain questions retain the previous mode. Other ambiguous requests default to acting. */
export const decideMode = (text: string, previous: Mode): Mode => {
  if (handsOver(text)) return 'do'
  if (LEARN.test(text) || REFUSAL.test(text.replaceAll('’', "'"))) return 'teach'
  if (MENTION.test(text) || CARRY_ON.test(text)) return previous
  if (REQUEST.test(text)) return 'do'
  return text.trim().endsWith('?') ? previous : 'do'
}
