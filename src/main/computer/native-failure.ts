import { z } from 'zod'
import { verification } from './desktop'

export const nativeCommand = z.enum([
  'look_at_screen', 'move_mouse', 'click', 'type_text', 'press_keys', 'scroll', 'drag',
  'pointer_path', 'inspect_field', 'inspect_field_at', 'write_field', 'check_click',
  'preflight_strokes', 'waitForUpdate', 'verify'
])
export type NativeCommand = z.infer<typeof nativeCommand>

// Untrusted helper output. Discard unknown facts independently and keep the
// original error on the command's normal rejection path, outside diagnostics.
const count = z.number().int().nonnegative().optional().catch(undefined)
export const nativeFailure = z.object({
  stage: z.enum([
    'transport', 'command', 'baseline', 'drawing_target', 'recheck', 'validate', 'position',
    'down', 'sample', 'release', 'capture', 'input', 'wait', 'verify', 'field'
  ]).catch('command'),
  reason: z.enum([
    'unavailable', 'missing', 'changed', 'conflict', 'invalid', 'outside', 'window_changed',
    'bounds_changed', 'display_changed', 'covered', 'own_controls', 'rejected', 'event_creation',
    'permission', 'busy', 'cancelled', 'timeout', 'failed'
  ]).catch('failed'),
  baselineStage: verification.shape.stage,
  baselineDetail: verification.shape.detail,
  recheckStage: verification.shape.stage,
  recheckDetail: verification.shape.detail,
  activeMatchesFrame: z.boolean().optional().catch(undefined),
  focusRoot: z.enum(['same', 'zero', 'conflict', 'missing']).optional().catch(undefined),
  // Zero-based offsets within this command. Counts describe submitted events,
  // not changes in the receiving application.
  pathIndex: count, sampleIndex: count, moves: count, downs: count, completedPaths: count,
  release: z.enum(['posted', 'failed', 'not_attempted']).optional().catch(undefined)
})
export type NativeFailure = z.infer<typeof nativeFailure>
