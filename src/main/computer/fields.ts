import { z } from 'zod'
import type { Expectation, Verification } from './desktop'

// NUL can truncate a native string. Reject malformed Unicode before JSON
// decoding or platform conversions can change the intended name or value.
const literal = z.string().refine(s => !/[\0\uD800-\uDFFF]/u.test(s), 'Invalid field text.')
const exact = literal.regex(/\S/)
export const inspectField = z.strictObject({
  application: exact,
  window: exact,
  name: exact,
  section: exact.optional().describe('Exact accessible name of an enclosing section, if known.'),
  expected_value: literal.describe('Exact current non-sensitive text. Use "" for an empty field.')
})
export const inspectFieldAt = inspectField.partial({ application: true, window: true, name: true }).extend({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative()
})
export const writeField = z.strictObject({
  token: z.string().min(1),
  text: literal.describe('Entire replacement value. Use "" only to intentionally clear the field.')
})
export const fillField = inspectField.extend({
  kind: z.literal('fill_field'),
  text: writeField.shape.text
})

// A missing focus comparison can be irrelevant to a separately addressed
// edit. Never use it to bypass contradictory evidence, an invalid reply or
// a prerequisite (such as a selection) that the field cannot establish.
export function canResolveField(next: z.infer<typeof fillField>, check: Expectation, proof: Verification) {
  if (proof.outcome !== 'unknown' || proof.reason === 'missing_check' ||
      check.mode === 'observe' || proof.stage === 'response' || proof.stage === 'transport' ||
      proof.stage === 'expectation' || proof.detail === 'mismatch' ||
      proof.password || proof.enabled === false || proof.hasKeyboardFocus === false ||
      proof.editable === false || proof.sameWindow === false || proof.transitioned === false) return false
  for (const key of ['application', 'window', 'focus', 'role', 'value'] as const)
    if (proof[key] === 'mismatch' || proof[key] === 'empty') return false
  return (check.application === undefined || check.application === next.application) &&
    (check.window === undefined || check.window === next.window) &&
    (check.focus === undefined || check.focus === next.name) &&
    (check.role === undefined || check.role === 'text_field') &&
    (check.value === undefined || check.value === next.expected_value) &&
    // A partial selection comparison may describe another control. The
    // independent field lookup cannot establish the requested selection.
    check.selected === undefined &&
    check.enabled !== false && check.editable !== false && check.focused !== false
}

export type FieldRequest =
  | ({ kind: 'inspect_field', token: string } & z.infer<typeof inspectField>)
  | ({ kind: 'inspect_field_at', token: string } & z.infer<typeof inspectFieldAt>)
  | ({ kind: 'write_field' } & z.infer<typeof writeField>)

const result = z.strictObject({
  status: z.enum([
    'ready', 'written', 'not_found', 'ambiguous', 'incomplete', 'protected',
    'not_editable', 'value_mismatch', 'stale', 'uncertain'
  ]),
  method: z.enum(['direct', 'keyboard']).optional(),
  evidence: z.enum(['unchanged', 'changed']).optional()
}).refine(r => (!r.method || r.status === 'written' || r.status === 'uncertain') &&
  (!r.evidence || r.status === 'uncertain'))
export type FieldResult = z.infer<typeof result>

// Only fixed status codes leave the helper. After dispatch, losing the reply
// or receiving an inconsistent one cannot establish that nothing changed.
export function fieldResult(kind: FieldRequest['kind'], raw: unknown): FieldResult {
  const parsed = result.safeParse(raw)
  if (kind !== 'write_field') {
    if (!parsed.success || ['written', 'uncertain'].includes(parsed.data.status)) return { status: 'incomplete' }
  } else if (!parsed.success || parsed.data.status === 'ready') return { status: 'uncertain' }
  return parsed.data
}
