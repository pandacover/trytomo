import type { Action, Expectation, Verification } from '../../../src/main/computer/desktop'

// Experimental only. The fixture identifies a disposable public query independently
// of the model's actions. A matching string alone says nothing about the recipient.
export function canContinue(
  previous: Action, check: Expectation | undefined, proof: Verification,
  remaining: Action[], candidate: { query: string } | undefined
): boolean {
  const [next] = remaining
  if (remaining.length !== 1 || next?.kind !== 'type_text' || next.text !== candidate?.query ||
      !next.text.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(next.text)) return false

  if (!check?.application?.trim() || check.role !== 'text_field' || !check.focused || !check.editable ||
      check.enabled === false || check.focus != null || check.value != null || check.selected != null) return false
  if (previous.kind === 'press_keys') {
    if (check.mode !== 'transition' || !['cmd+space', 'win+s'].includes(previous.keys.join('+'))) return false
  } else if (previous.kind !== 'click' || previous.button !== 'left' || previous.count !== 1 ||
             check.mode !== 'same') return false

  // Accept only the two partial reports produced at these native early exits.
  // Neither verifier has reached the role comparison or editability check yet.
  if (proof.verified !== false || proof.outcome !== 'unknown' || proof.reason !== 'unavailable' ||
      proof.role != null || proof.editable != null || proof.selected != null ||
      proof.focus != null || proof.value != null || proof.controlTypeId != null) return false

  if (proof.stage === 'baseline_window' && proof.detail === 'missing') {
    // Even the app and password checks are absent. This is the risky hypothesis.
    return check.window == null && proof.sameWindow == null && proof.transitioned == null &&
      proof.application == null && proof.window == null && proof.password == null &&
      proof.enabled == null && proof.hasKeyboardFocus == null &&
      (proof.baselineDetail == null || proof.baselineDetail === 'missing' || proof.baselineDetail === 'unsupported')
  }

  return proof.stage === 'role' && proof.detail === 'unsupported' &&
    proof.baselineStage == null && proof.baselineDetail == null &&
    (check.mode === 'transition'
      ? proof.transitioned === true && proof.sameWindow == null
      : proof.sameWindow === true && proof.transitioned == null) &&
    proof.application === 'match' && (check.window == null ? proof.window == null : proof.window === 'match') &&
    proof.password === false && proof.enabled === true && proof.hasKeyboardFocus === true
}
