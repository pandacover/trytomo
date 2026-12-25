import { z } from 'zod'
import type { FieldRequest, FieldResult } from './fields'
import type { NativeCommand, NativeFailure } from './native-failure'
import type { PointerPath } from './paths'

export type Action =
  /** Passive samples are host-only. Preserve the model's coordinate, click and field references. */
  | { kind: 'look_at_screen'; for_field?: boolean; checkClicks?: boolean; passive?: boolean }
  | { kind: 'move_mouse'; x: number; y: number }
  | { kind: 'click'; x: number; y: number; button: 'left' | 'right' | 'middle'; count: number }
  | { kind: 'type_text'; text: string }
  | { kind: 'press_keys'; keys: string[] }
  | { kind: 'scroll'; x: number; y: number; direction: 'up' | 'down' | 'left' | 'right'; amount: number }
  | { kind: 'drag'; from_x: number; from_y: number; x: number; y: number }
  | PointerPath

export interface Frame {
  width: number
  height: number
  mimeType: 'image/png' | 'image/jpeg'
  data: string
}

/** Resuming suspended input requires exact agreement, including small target changes. */
export function sameFrame(reference: Frame, current: Frame | void): boolean {
  return !!current && !!current.data && current.width === reference.width && current.height === reference.height &&
    current.mimeType === reference.mimeType && current.data === reference.data
}

const roles = [
  'text_field', 'button', 'checkbox', 'radio_button', 'combo_box',
  'list', 'list_item', 'menu', 'menu_item', 'tab', 'link'
] as const

/** Checks describe the destination after the input. Observe ends the batch. */
export const expectation = z.strictObject({
  mode: z.enum(['same', 'transition', 'observe']).optional(),
  application: z.string().regex(/\S/).optional(),
  window: z.string().min(1).optional(),
  focus: z.string().min(1).optional(),
  value: z.string().optional(),
  role: z.enum(roles).optional(),
  editable: z.boolean().optional(),
  focused: z.boolean().optional(),
  selected: z.boolean().optional(),
  enabled: z.boolean().optional()
}, { error: 'Unsupported expectation.' })
  .refine(({ mode, ...checks }) => {
    const hasChecks = Object.values(checks).some(v => v !== undefined)
    return mode === 'observe' ? !hasChecks : hasChecks
  }, 'Specify at least one check or use observe alone.')
  .refine(e => e.mode !== 'transition' || e.application || e.window?.trim(),
    'Identify the transition destination by application or window.')
  .refine(e => e.value === undefined || e.focus || e.role === 'text_field',
    'A value requires focus or the text_field role.')
export type Expectation = z.infer<typeof expectation>

// Only these comparisons and fixed accessibility metadata may leave the
// verifier. Strip unknown fields, including anything added by a native helper.
const comparison = z.enum(['match', 'mismatch', 'unavailable', 'empty']).nullish()

// These describe where a check stopped. They never establish a match. Discard
// unrecognized diagnostic codes independently of the underlying evidence.
const stage = z.enum([
  'expectation', 'transport', 'response', 'worker', 'foreground', 'focused_element',
  'process_id', 'runtime_id', 'focus_window', 'baseline_window', 'same_window',
  'transition', 'application', 'window_title', 'enabled', 'password', 'keyboard_focus',
  'role', 'editable', 'selected', 'focus_name', 'value', 'target_identity'
]).nullish().catch(undefined)
const detail = z.enum([
  'missing', 'unsupported', 'invalid', 'exception', 'timeout', 'mismatch', 'changed', 'unchanged', 'busy'
]).nullish().catch(undefined)
export const verification = z.object({
  verified: z.boolean(),
  outcome: z.enum(['confirmed', 'contradicted', 'unknown']),
  reason: z.enum([
    'matched', 'window_changed', 'window_mismatch', 'focus_mismatch', 'value_mismatch',
    'application_mismatch', 'role_mismatch', 'editable_mismatch', 'selected_mismatch',
    'focused_mismatch', 'enabled_mismatch', 'target_changed', 'unchanged',
    'disabled', 'password', 'no_keyboard_focus', 'unavailable', 'timeout', 'missing_check'
  ]),
  stage, detail, baselineStage: stage, baselineDetail: detail,
  sameWindow: z.boolean().nullish(),
  transitioned: z.boolean().nullish(),
  application: comparison,
  role: comparison,
  window: comparison,
  focus: comparison,
  value: comparison,
  editable: z.boolean().nullish(),
  selected: z.boolean().nullish(),
  controlTypeId: z.number().int().min(50000).max(50040).nullish(),
  password: z.boolean().nullish(),
  enabled: z.boolean().nullish(),
  hasKeyboardFocus: z.boolean().nullish()
})
export type Verification = z.infer<typeof verification>

export type Baseline = 'same' | 'transition'
export type StrokePosition = 'first' | 'next' | 'last'

// Only a legacy exact title can authorize a different window without explicit
// transition intent. A new predicate without a mode defaults to the same window.
export function baselineFor(check?: Expectation): Baseline | undefined {
  if (!check || check.mode === 'observe') return
  if (check.mode) return check.mode
  if (check.window !== undefined && check.application === undefined && check.role === undefined &&
      check.editable === undefined && check.selected === undefined &&
      check.enabled === undefined && check.focused === undefined) return
  return 'same'
}

function matches(check: Expectation, proof: Verification) {
  if (check.mode === 'observe' || proof.password !== false ||
      proof.enabled !== true || proof.hasKeyboardFocus !== true ||
      check.enabled === false || check.focused === false) return false
  const baseline = baselineFor(check)
  if (baseline === 'transition' && proof.transitioned !== true) return false
  if (baseline === 'same' && proof.sameWindow !== true) return false
  for (const key of ['window', 'application', 'focus', 'value', 'role'] as const) {
    if ((check[key] !== undefined || proof[key] != null) && proof[key] !== 'match') return false
  }
  return (check.editable === undefined || proof.editable === check.editable) &&
    (check.selected === undefined || proof.selected === check.selected)
}

export function unknownVerification(
  stage: 'expectation' | 'transport' | 'response' = 'response',
  detail: 'missing' | 'unsupported' | 'timeout' | 'exception' | 'invalid' = 'invalid'
): Verification {
  const reason = stage === 'expectation' ? 'missing_check' : detail === 'timeout' ? 'timeout' : 'unavailable'
  return { verified: false, outcome: 'unknown', reason, stage, detail }
}

/** An incomplete or inconsistent helper reply never authorizes another input. */
export function normalizeVerification(raw: unknown, check: Expectation): Verification {
  const parsed = verification.safeParse(raw)
  if (!parsed.success) return unknownVerification()
  const result = parsed.data
  const outcome = result.reason === 'matched' ? 'confirmed'
    : ['unavailable', 'timeout', 'missing_check'].includes(result.reason) ? 'unknown' : 'contradicted'
  if (result.outcome !== outcome || result.verified !== (outcome === 'confirmed')) return unknownVerification()
  if (result.verified && (!expectation.safeParse(check).success || !matches(check, result))) return unknownVerification()
  return result
}

export type DesktopPlatform = 'windows' | 'macos'

export function desktopPlatform(host = process.platform, wsl = process.env.WSL_DISTRO_NAME): DesktopPlatform {
  if (host === 'darwin') return 'macos'
  if (host === 'win32' || (host === 'linux' && wsl)) return 'windows'
  throw new Error('Tomo supports Windows (including WSL) and macOS.')
}

/** Host observations in milliseconds since spawning this helper. Missing means unobserved. */
export interface NativeShutdown {
  closeStartMs?: number
  stdinEndMs?: number
  stdinFinishMs?: number
  eofMs?: number
  readErrorMs?: number
  cleanupStartMs?: number
  cleanupEndMs?: number
  exitMs?: number
  exitCode?: number | null
  stdoutEndMs?: number
  stderrEndMs?: number
  closeMs?: number
  timeoutMs?: number
  termination?: 'already_exited' | 'requested' | 'failed'
}

export interface Desktop {
  readonly platform: DesktopPlatform
  /** One local comparison with the last authorized screenshot. No input or new coordinate binding. */
  checkClick?(x: number, y: number, signal: AbortSignal): Promise<boolean>
  /** Validate every sampled point against native window geometry without posting input. */
  preflightStrokes?(strokes: PointerPath[], signal: AbortSignal): Promise<void>
  /** Capture focus before input only when the check needs a comparison. */
  perform(action: Action, signal: AbortSignal, baseline?: Baseline, stroke?: StrokePosition): Promise<Frame | void>
  /** Wait for the app to process the last input before verifying or capturing. */
  waitForUpdate?(signal: AbortSignal): Promise<void>
  verify?(expect: Expectation, signal: AbortSignal): Promise<Verification>
  /** On-demand comparison or single-use replacement, independent of keyboard focus. */
  field?(request: FieldRequest, signal: AbortSignal): Promise<FieldResult>
  /** Native mouse-up submission. A closed helper alone gives no delivery evidence. */
  onDragRelease?(report: (outcome: 'posted' | 'failed', nativeStopToReleaseMs: number | null) => void): void
  /** Local, allowlisted failure evidence. Never substitutes for a command result. */
  onNativeFailure?(report: (command: NativeCommand, failure: NativeFailure) => void): void
  close(report?: (snapshot: NativeShutdown) => void): Promise<void>
}
