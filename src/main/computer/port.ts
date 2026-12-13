import { STOP_SHORTCUT } from '@shared/computer'
import type { TeachTarget } from './interaction'

/** What the notch says; `waiting` when the reply waits on the user (an approval, a Show-me step). */
export interface Activity {
  readonly text: string
  readonly waiting: boolean
  readonly approval?: { readonly id: string; readonly title: string; readonly detail: string }
}

/** The wait id prevents a late button press from answering the next request. */
export type OverlayAnswer =
  | { readonly kind: 'done' | 'cant_find' | 'hand_over'; readonly id: string }
  | { readonly kind: 'approve' | 'deny'; readonly id: string }

export interface OverlayPort {
  /** Spotlight bounds use input space. The activity notch appears only while Tomo lacks focus. */
  readonly show: (acting: boolean, teach: TeachTarget | null, activity: Activity | null) => void
  /** Content protection on every Tomo window, so none of them appears in screenshots. */
  readonly protect: (on: boolean) => void
  readonly onAnswer: (listener: (answer: OverlayAnswer) => void) => void
  /** Whether the pointer is on one of the overlay's own controls now (so a click there isn't a click on the app). */
  readonly pointerOnControl?: () => boolean
  /** Holds the global Stop shortcut (on) or lets it go (off). Held only while a computer reply runs. */
  readonly stopKey: (on: boolean) => void
  readonly hasStopKey?: () => boolean
  /** Called when the user presses the Stop shortcut, or Stop in the notch. */
  readonly onStopKey: (listener: () => void) => void
  readonly dispose: () => void
}

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * A MacBook's camera housing at the top centre of its built-in screen (DIPs), which the notch
 * wraps around. Electron doesn't report it, so it is read from the screen: notched ones have a
 * taller menu bar (about 37 pt where others have 24) and are about 1.54:1 where the others are
 * 1.6:1, which still tells when the menu bar is hidden.
 */
export const cameraHousing = (d: { internal: boolean; bounds: Rect; workArea: Rect }, platform: string = process.platform) => {
  if (platform !== 'darwin' || !d.internal) return null
  const bar = d.workArea.y - d.bounds.y
  if (bar < 30 && d.bounds.width / d.bounds.height >= 1.58) return null
  return { width: 200, height: Math.max(bar, 32) }
}

export const overlayEnabled = (platform: string = process.platform, linuxOverlay = process.env.CHAT_V2_LINUX_OVERLAY) =>
  platform !== 'linux' || linuxOverlay === '1'

/** A refused registration leaves us free to retry on a later run. Never unregister another app's key. */
export const stopBinding = (
  shortcuts: { register(key: string, press: () => void): boolean; unregister(key: string): void },
  press: () => void,
  changed?: (active: boolean) => void
) => {
  let active = false
  const stopKey = (on: boolean) => {
    if (active === on) return
    if (!on) shortcuts.unregister(STOP_SHORTCUT)
    try {
      active = on && shortcuts.register(STOP_SHORTCUT, press)
    } catch {
      active = false
    }
    changed?.(active)
  }
  return { stopKey, hasStopKey: () => active }
}

export const noOverlay: OverlayPort = {
  show: () => {},
  protect: () => {},
  onAnswer: () => {},
  stopKey: () => {},
  onStopKey: () => {},
  dispose: () => {}
}
