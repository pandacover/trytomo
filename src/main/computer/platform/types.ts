// Everything computer use can do to the computer. Coordinates are in the platform's input space:
// physical pixels on Windows (the host is per-monitor DPI aware), points on macOS, X screen pixels on Linux. Screenshots
// report the screen rect they cover so the model's image coordinates can be mapped back.
import { basename, extname } from 'node:path'

export interface ScreenRect {
  x: number
  y: number
  width: number
  height: number
}

export interface WindowInfo {
  /** Native window identity, when available. Titles can change during typing. */
  id?: string
  screen?: ScreenRect
  bounds?: ScreenRect
  title: string
  process: string
  /** Windows: the target runs elevated and the host does not, so input will be dropped. */
  blocked?: boolean
  /** A modal dialog or sheet blocks normal controls in this window. */
  modal?: boolean
}

export interface Screenshot {
  /** Base64. */
  data: string
  mime: 'image/jpeg' | 'image/png'
  imageWidth: number
  imageHeight: number
  /** The rect captured, in input space: the monitor, or the region asked for. */
  screen: ScreenRect
  window: WindowInfo
  /** The pointer, in input space, where the platform reads it with the capture (it is drawn into the image). */
  cursor?: { x: number; y: number }
}

export interface ShotOptions {
  /** Optional local timing only. No image or window metadata crosses this callback. */
  onEncode?: (ms: number) => void
  /** Capture only this rect (input space) instead of the target window's monitor. */
  region?: ScreenRect
  /** Shrink the image to fit this height too (the width always fits `maxWidth`). Never enlarged. */
  maxHeight?: number
  /** Exclude the synthetic pointer for change detection. */
  cursor?: boolean
}

/** Modifier keys held during a click. `cmd` is Command on macOS, Ctrl on Windows, Super on Linux (as in key combos). */
export type Modifier = 'ctrl' | 'shift' | 'alt' | 'cmd'

export interface UiElement {
  /** The adapter can press this uniquely identified control without moving the pointer. */
  canPress?: boolean
  /** Only on the unique target of a native panel read. Recheck the same scope before pressing. */
  panelId?: string
  nativeId?: string
  id: number
  type: string
  name: string
  x: number
  y: number
  width: number
  height: number
  disabled?: boolean
  /** A protected field, even when its accessible label is empty. */
  sensitive?: boolean
  /** The control's text or value (fields, combo boxes, sliders), cut short by the platform. Never for password fields. */
  value?: string
  valueTruncated?: boolean
  /** Check boxes and toggles. */
  checked?: boolean | 'mixed'
  /** List items, tabs and radio buttons, where selection is reported. */
  selected?: boolean
  /** Menus, combo boxes, tree items: absent when the control can't expand. */
  expanded?: boolean
}

export class ElementLookupError extends Error {
  constructor(readonly reason: 'stale_reference' | 'timeout', message: string) {
    super(message)
  }
}

export interface FocusedControl {
  id?: string
  /** Native identity of the focused editing context, kept local to a history command. */
  scopeId?: string
  type: string
  name: string
  value?: string
  valueTruncated?: boolean
}

export interface SearchQuery {
  name?: string | undefined
  contains?: string | undefined
  extensions?: ReadonlyArray<string> | undefined
  kind?: 'file' | 'folder' | 'any' | undefined
  modifiedWithinDays?: number | undefined
  limit?: number | undefined
}

/** Partial hits remain useful, but an incomplete scan cannot prove a file is absent. */
export type FileHits = ReadonlyArray<FileHit> & { partial?: string }

export interface FileHit {
  path: string
  name: string
  kind: 'file' | 'folder'
  ext: string
  /** ISO time, when the index knows it. */
  modified: string | null
  size: number | null
}

/** A search hit at `path`; a folder has no extension or size. */
export const fileHit = (path: string, folder: boolean, modified: string | null, size: number | null): FileHit => ({
  path,
  name: basename(path),
  kind: folder ? 'folder' : 'file',
  ext: folder ? '' : extname(path).slice(1).toLowerCase(),
  modified,
  size: folder ? null : size
})

/** The parts of a key combo split on "+", where "+" alone and a trailing "++" press the plus key. */
export const comboParts = (s: string): string[] => (s === '+' ? ['+'] : s.endsWith('++') ? [...s.slice(0, -2).split('+'), '+'] : s.split('+'))

export const lookupReasons = [
  'ambiguous', 'stale_hit', 'provider_failed', 'missing_identity', 'budget_exhausted', 'unsafe_ancestor', 'target_changed'
] as const
export type LookupReason = typeof lookupReasons[number]

/** Only fixed categories and durations may cross the native diagnostics boundary. */
export const nativePhases = ['focus', 'lookup', 'window', 'hover', 'check', 'down', 'up', 'helper'] as const
export const nativeCauses = [...lookupReasons, 'missing_window', 'owner', 'geometry', 'obscured', 'pointer',
  'held', 'cancelled', 'timeout', 'helper_failed', 'replacement', 'modal', 'interval'] as const
export interface NativeStep {
  phase: typeof nativePhases[number]
  path?: 'ax' | 'pixel'
  cause?: typeof nativeCauses[number]
  ordinal?: number
  elapsedMs: number
}

/** Native confirmation that the press never started. Other errors cannot make that guarantee. */
export class DesktopInputError extends Error {
  constructor(readonly reason: LookupReason, readonly moved?: { x: number; y: number }) {
    super(reason)
  }
}

/** Cursor movement can be confirmed even when a press cannot be ruled out.
 * Keep this separate from DesktopInputError so dispatch locks equivalent retries. */
export class UncertainClickError extends Error {
  constructor(readonly moved?: { x: number; y: number }) {
    super('The click may have been delivered. Check the screen before continuing.')
  }
}

export interface DesktopTarget extends ScreenRect {
  type: string
  name: string
  nativeId?: string
  hitId?: string
  enabled?: boolean
  /** InlinePalette denotes a native-verified row of swatches with a collapsed picker. */
  ancestors?: readonly { type: string; name: string }[]
  actions?: readonly string[]
  panel?: string
  /** The native resolver verified a passive document-sized event wrapper. */
  documentMount?: boolean
  /** An owned, non-activating point. The adapter binds hitId to its window, position and
   * native geometry and rechecks those before each press. No named control is required. */
  pointOnly?: boolean
  selectedTool?: string
  /** Explicit false means the adapter checked sibling sheets as well as ancestors. */
  modal?: boolean
}

/** A click-only hitId stays inside the dispatcher and native adapter. */
export interface PointHit {
  window: WindowInfo
  control: DesktopTarget | null
  reason?: LookupReason
}

export interface KeyCheck {
  focusId: string
  /** Recheck the same document or editing container even when the focused ID is reused. */
  scopeId?: string
  expectedForm?: readonly UiElement[]
  editorEvidence?: readonly UiElement[]
  point?: { x: number; y: number }
  hitId?: string
}

export interface PathSample {
  x: number
  y: number
  /** Milliseconds since button down. */
  ms: number
}

/** One direct surface hit or a retained surface and tool for grouped paths. */
export type PathGuard = { hitId: string; surface?: never; tool?: never; canvas?: never } | {
  hitId?: never
  surface: number
  tool: number
  /** Bind a nested canvas and the selected tool to the native pre-press check. */
  canvas?: { hitId: string; brush: UiElement }
}

export interface Platform {
  readonly name: 'windows' | 'macos' | 'linux'
  /** False where controls can't be read: ui_elements isn't offered there. Absent means true. */
  readonly controls?: boolean
  /** Remember the app the user was in before Tomo's window came to the front. */
  remember(): Promise<WindowInfo>
  /** If Tomo has focus, give it back to the remembered app. */
  restoreFocus(): Promise<WindowInfo>
  foreground(): Promise<WindowInfo>
  /** Actual owner of keyboard input. Unlike foreground, do not look behind Tomo. */
  actualForeground?(): Promise<WindowInfo>
  windows(): Promise<ReadonlyArray<WindowInfo & { minimized?: boolean }>>
  focusWindow(title: string): Promise<WindowInfo>
  screenshot(maxWidth: number, opts?: ShotOptions): Promise<Screenshot>
  cursor(): Promise<{ x: number; y: number }>
  /** Sample the primary button and pointer together. Never infer a past click from a later position. */
  pressed?(): Promise<{ x: number; y: number } | null>
  move(x: number, y: number): Promise<void>
  /**
   * Hold modifiers for 1–3 clicks and always release them. When hitId is provided,
   * recheck the exact native hit after hover and before button down.
   */
  click(x: number, y: number, button: 'left' | 'right' | 'middle', count: number, modifiers?: ReadonlyArray<Modifier>, hitId?: string, expectedForm?: readonly UiElement[], editorEvidence?: readonly UiElement[], record?: (step: NativeStep) => void): Promise<void>
  drag(x1: number, y1: number, x2: number, y2: number): Promise<void>
  /** The native adapter checks the exact surface hit and selected toolbar item immediately before each grouped press. */
  readonly checksPathSurface?: boolean
  /** Verify a drawing canvas inside a retained document without sending input. */
  verifyCanvasStroke?(x: number, y: number, surface: number, brush: UiElement): Promise<string | null>
  /** One continuous press. Adapter checks the live window and cursor, releasing before settlement even on interruption. */
  pointerPath?(points: readonly PathSample[], target: WindowInfo, signal: AbortSignal, guard?: PathGuard): Promise<void>
  scroll(x: number, y: number, dy: number, dx: number): Promise<void>
  readonly typeChunkSize?: number
  /** If true, the native helper checks this target inside every typing chunk. */
  readonly checksTypingTarget?: boolean
  type(text: string, expected?: { window: WindowInfo; field: FocusedControl | null }): Promise<void>
  keys(combo: string, check?: KeyCheck): Promise<void>
  /**
   * `panelFor` requests the enclosing form or panel of a unique native ID.
   * Check modals and truncation across the window first. Without a proven
   * boundary return the full list. Approval reads always omit this option.
   * `truncated`: the time budget or `max` cut the search short. Element ids are never reused
   * while the app runs: an id from an older list is the same control, or it fails as stale.
   */
  uiTree(max: number, opts?: { window?: string; name?: string; editorContext?: boolean; panelFor?: string }): Promise<{ window: WindowInfo; elements: ReadonlyArray<UiElement>; truncated?: boolean }>
  /**
   * `uiTree`'s `window` (part of a window title, or an app name) picks a window other than the
   * active one. True where that works; absent means only the active window can be read.
   */
  readonly otherWindows?: boolean
  /** The control with keyboard focus in the target app, where it's cheap to read (absent: unknown). */
  focused?(purpose?: 'history'): Promise<FocusedControl | null>
  /** Revalidate and press the element directly instead of clicking its bounding box. */
  prefersNativeInvoke?(element: UiElement): boolean
  /** For a named action, recheck the resolved control in the native operation. */
  invoke(id: number, expected?: UiElement): Promise<string>
  /**
   * Put text in an element. A text field's text is replaced: "set" (UI Automation, focus didn't
   * move) or "replaced" (selected all and typed over). Other elements: "typed" at the caret.
   */
  setValue(id: number, text: string, expectedEmpty?: UiElement): Promise<string>
  /** Refresh one control, keeping the existing id. */
  elementState?(id: number): Promise<UiElement | null>
  elementRect(id: number): Promise<ScreenRect>
  /** The interactive control under a point (input space), if there is a sensible one. */
  elementAt(x: number, y: number): Promise<ScreenRect | null>
  /**
   * For the user's Point: the app window and control under a point (input space), looking past
   * Tomo's own windows, since the Point overlay covers the screen then. A fallback search
   * stops after about `budgetMs`. With purpose 'click', also check for a labelled
   * target that needs a native recheck. An unsupported observation returns null.
   */
  pointAt?(x: number, y: number, budgetMs?: number, purpose?: 'click', record?: (step: NativeStep) => void): Promise<PointHit | null>
  search(q: SearchQuery): Promise<FileHits>
  open(target: string): Promise<void>
  reveal(path: string): Promise<void>
  /**
   * Stop the input action in progress (typing, a drag, a multi-click) at its next safe point and
   * fail the platform calls queued before this one; those calls reject with an Error named
   * "Cancelled". Calls made afterwards run normally. Absent means the platform can't interrupt.
   */
  cancel?(): Promise<void>
  dispose(): void
}
