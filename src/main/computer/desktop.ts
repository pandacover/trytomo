import { z } from 'zod'
import type { PointerPath } from './paths'

export type Action =
  | { kind: 'look_at_screen' }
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

/** Exact postconditions for continuing a sequence of desktop inputs. */
export interface Expectation {
  window?: string
  focus?: string
  value?: string
}

// Only these comparisons and fixed accessibility metadata may leave the
// verifier. Strip unknown fields, including anything added by a native helper.
const comparison = z.enum(['match', 'mismatch', 'unavailable', 'empty']).nullish()
export const verification = z.object({
  verified: z.boolean(),
  reason: z.enum([
    'matched', 'window_changed', 'window_mismatch', 'focus_mismatch', 'value_mismatch',
    'disabled', 'password', 'no_keyboard_focus', 'unavailable', 'timeout', 'missing_check'
  ]),
  window: comparison,
  focus: comparison,
  value: comparison,
  controlTypeId: z.number().int().min(50000).max(50040).nullish(),
  enabled: z.boolean().nullish(),
  hasKeyboardFocus: z.boolean().nullish()
})
export type Verification = z.infer<typeof verification>

export type DesktopPlatform = 'windows' | 'macos'

export function desktopPlatform(host = process.platform, wsl = process.env.WSL_DISTRO_NAME): DesktopPlatform {
  if (host === 'darwin') return 'macos'
  if (host === 'win32' || (host === 'linux' && wsl)) return 'windows'
  throw new Error('Tomo supports Windows (including WSL) and macOS.')
}

export interface Desktop {
  readonly platform: DesktopPlatform
  perform(action: Action, signal: AbortSignal): Promise<Frame | void>
  /** Wait for the app to process the last input before verifying or capturing. */
  waitForUpdate?(signal: AbortSignal): Promise<void>
  verify?(expect: Expectation, signal: AbortSignal): Promise<Verification>
  close(): Promise<void>
}
