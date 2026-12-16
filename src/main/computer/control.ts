import { containsPath, movedBeyondClick, sameControl, samplePath, selectedShape, selectedTool, type PathInput } from './paths'
import { isConsequential } from './actionRisk'
import { canvasPattern } from './platform/editorPatterns'
import { Data, Effect } from 'effect'
import type { ComputerTrace } from './trace'
import { activationKey, makeDispatch, type Approval, type Input, type Delivery, type DispatchFailure } from './dispatch'
import { DesktopInputError } from './platform/types'
import type { FileHits, FocusedControl, Modifier, PathGuard, PathSample, Platform, ScreenRect, Screenshot, SearchQuery, ShotOptions, UiElement, WindowInfo } from './platform/types'

export class ControlError extends Data.TaggedError('ControlError')<{ readonly message: string; readonly decision?: DispatchFailure }> {}

export class UserTookOver extends Data.TaggedError('UserTookOver')<{}> {}

export class Stopped extends Data.TaggedError('Stopped')<{}> {}

type Ctl<A> = Effect.Effect<A, ControlError>
type ElementTarget = number | ((window: WindowInfo) => Ctl<UiElement>)
type Act<A> = Effect.Effect<A, ControlError | UserTookOver | Stopped>

const TAKEOVER_PX = 28
/** Ignore pointer drift immediately after the user clicks an approval or finishes a lesson step. */
export const ANSWER_GRACE_MS = 2000
/** Screenshots are scaled to this width: ~35% fewer image tokens than 1280, and clicks go by element id. */
export const SHOT_WIDTH = 1024
/** A zoomed region fits in this box, at most at the screen's own pixel density (never enlarged). */
export const ZOOM_WIDTH = 1024
export const ZOOM_HEIGHT = 768
const ZOOM_MIN = 8
/** Bound the amount typed between focus, takeover and Stop checks. */
export const TYPE_CHUNK = 16
const MAX_NAMES = 2000

export const whenAborted = (signal: AbortSignal): Effect.Effect<void> =>
  signal.aborted
    ? Effect.void
    : Effect.callback<void>((resume) => {
        const on = () => resume(Effect.void)
        signal.addEventListener('abort', on, { once: true })
        return Effect.sync(() => signal.removeEventListener('abort', on))
      })

export const centre = (r: ScreenRect) => ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) })

/** Windows turns tabs and line feeds into key presses that can change focus.
 * Start a fresh target check before any more text, keeping surrogate pairs intact. */
export const typeChunks = (text: string, size = TYPE_CHUNK, splitKeys = false): string[] => {
  const out: string[] = []
  let part = '', count = 0
  for (const char of text) {
    part += char
    if (++count >= size || (splitKeys && (char === '\n' || char === '\t'))) {
      out.push(part)
      part = ''
      count = 0
    }
  }
  if (part) out.push(part)
  return out
}

export const sameWindow = (a: WindowInfo, b: WindowInfo) =>
  a.process === b.process && (a.id || b.id ? a.id === b.id : a.title === b.title)

export const sameField = (a: FocusedControl, b: FocusedControl) =>
  a.id || b.id ? a.id === b.id : a.type === b.type && a.name === b.name

export const sameRect = (a: ScreenRect, b: ScreenRect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/** Shared input checks and coordinate mapping for a platform. */
type ProtectCapture = (signal: AbortSignal, shoot: () => Promise<Screenshot>) => Promise<Screenshot>

export const makeControl = (p: Platform, protect: ProtectCapture = (_, shoot) => shoot()) => {
  let trace: ComputerTrace | undefined
  const takeShot = (signal: AbortSignal, width: number, options?: ShotOptions) => {
    const timing = trace
    return protect(signal, () => timing
      ? timing.capture(onEncode => p.screenshot(width, { ...options, onEncode }))
      : p.screenshot(width, options))
  }
  let shot: Pick<Screenshot, 'imageWidth' | 'imageHeight' | 'screen' | 'window'> | null = null
  // Recheck the last verified postcondition after any intervening approval.
  type Recheck = (window: WindowInfo) => Effect.Effect<boolean>
  let verified: Recheck | null = null
  type KeyboardCheck = (window: WindowInfo, field: FocusedControl | null) => boolean
  let keyboardCheck: KeyboardCheck | undefined
  let leftAt: { x: number; y: number } | null = null
  let graceUntil = 0
  const leave = (at: { x: number; y: number }) => {
    leftAt = Date.now() < graceUntil ? null : at
  }
  /** The user is pointing at the screen (Point): the overlay takes every click, so no input meanwhile. */
  let held = false
  let paused = false
  let mayAct = () => true
  let mayInspect = () => true
  let generation = 0
  let inputCount = 0
  let authorizeInput = makeDispatch(p, () => Effect.succeed(false))
  const interrupt = () => {
    generation++
    void p.cancel?.().catch(() => undefined)
  }
  const guarded = <A>(window: WindowInfo, op: Input, send: (delivery: Delivery) => Promise<A>): Act<A> => {
    const start = generation
    const active = () => generation === start && mayInspect() && mayAct() && !gate.signal.aborted && !held && !paused
    return authorizeInput(window, op, active, async delivery => {
      const initial = leftAt
      if (initial) {
        const now = await p.cursor()
        if (Math.hypot(now.x - initial.x, now.y - initial.y) > TAKEOVER_PX) {
          paused = true
          shot = null
          throw new DesktopInputError('target_changed')
        }
      }
      if (!active()) throw new DesktopInputError('target_changed')
      inputCount++
      // Record the start of dispatch only once the adapter confirms it wasn't a rejected hover.
      const timing = trace
      const dispatched = timing && performance.now()
      try {
        const result = await send(delivery)
        timing?.input(false, 'desktop', dispatched)
        return result
      } catch (e) {
        if (e instanceof DesktopInputError) {
          inputCount--
          shot = null
          const at = op.kind === 'click' ? op : delivery.point
          if (active() && at && e.moved?.x === at.x && e.moved.y === at.y) leave(e.moved)
        } else timing?.input(false, 'desktop', dispatched)
        throw e
      }
    }).pipe(Effect.mapError((decision): ControlError | UserTookOver => paused
      ? new UserTookOver()
      : new ControlError({ message: decision.message, decision })))
  }
  const names = new Map<number, string>()
  let gate = new AbortController()

  const checkpoint: Effect.Effect<void, Stopped> = Effect.suspend(() => (gate.signal.aborted ? Effect.fail(new Stopped()) : Effect.void))

  const whenStopped: Effect.Effect<void> = Effect.suspend(() => whenAborted(gate.signal))

  const lift = <A>(f: (signal: AbortSignal) => Promise<A>): Ctl<A> =>
    Effect.tryPromise({
      try: f,
      catch: (e) => new ControlError({ message: e instanceof Error ? e.message : String(e) })
    })

  const dispatch = <A>(f: () => Promise<A>) => lift(() => {
    inputCount++
    trace?.input(gate.signal.aborted)
    return f()
  })

  const checkInput = Effect.gen(function* () {
    yield* checkpoint
    if (!mayAct()) return yield* new ControlError({ message: 'Switched to Show me. Guide the user instead.' })
    if (held || paused) {
      paused = true
      return yield* new UserTookOver()
    }
  })
  const pointer = Effect.gen(function* () {
    yield* checkInput
    const at = leftAt
    if (at) {
      const now = yield* lift(() => p.cursor())
      if (Math.hypot(now.x - at.x, now.y - at.y) > TAKEOVER_PX) {
        paused = true
        shot = null
        return yield* new UserTookOver()
      }
    }
    yield* checkInput
  })
  const checkFrame = (fg: WindowInfo) => Effect.suspend(() => {
    if (shot && (!sameWindow(shot.window, fg) ||
      (shot.window.displayId != null && shot.window.displayId !== fg.displayId) ||
      (fg.screen && !sameRect(shot.window.screen ?? shot.screen, fg.screen)) ||
      (shot.window.bounds && fg.bounds && !sameRect(shot.window.bounds, fg.bounds)))) {
      shot = null
      trace?.stale()
      return Effect.fail(new ControlError({ message: 'The active window or display changed. Call look_at_screen again before acting.' }))
    }
    return Effect.void
  })

  const focused = () => p.controls !== false && p.focused && mayInspect() ? lift(() => p.focused!()).pipe(Effect.orElseSucceed(() => null)) : Effect.succeed(null)
  const preflight = Effect.gen(function* () {
    yield* pointer
    const fg = yield* lift(() => p.restoreFocus())
    if (fg.blocked) return yield* new ControlError({
      message: `"${fg.title || fg.process}" is running as administrator, so Windows blocks Tomo's input to it. Tell the user; they can run Tomo as administrator to allow it.`
    })
    yield* checkFrame(fg)
    const prior = verified
    verified = null
    if (prior && (!mayInspect() || !(yield* prior(fg)))) {
      shot = null
      trace?.stale()
      return yield* new ControlError({ message: 'The verified target changed. No input was sent. Check the screen again.' })
    }
    yield* checkInput
    return fg
  })
  const recheckKeyboard = (window: WindowInfo) => Effect.gen(function* () {
    const check = keyboardCheck
    if (!check) return null
    const field = yield* focused()
    if (check !== keyboardCheck || !check(window, field)) {
      trace?.stale()
      shot = null
      return yield* new ControlError({ message: 'Keyboard focus or screen access changed. No input was sent. Inspect the field again.' })
    }
    yield* checkInput
    return field
  })
  const keyPreflight = preflight.pipe(Effect.tap(recheckKeyboard))
  const confirmEntry = (window: WindowInfo, field: FocusedControl | null, expectedText?: string) => Effect.gen(function* () {
    yield* pointer
    const current = yield* lift(() => p.actualForeground?.() ?? p.foreground())
    const now = field && (yield* focused())
    if (!sameWindow(window, current) || current.blocked || (field && (!now || !sameField(field, now)))) {
      shot = null
      return yield* new ControlError({ message: 'Focus changed during entry. Some text may have been entered. Check the field before continuing.' })
    }
    if (expectedText != null && (!now || now.valueTruncated || now.value !== expectedText || expectedText.endsWith('…')))
      return yield* new ControlError({ message: 'Could not verify the completed field. Enter was not pressed. Inspect the field before continuing.' })
    yield* checkInput
  })

  const act = <A>(f: () => Promise<A>, cursorAfter?: { x: number; y: number }): Act<A> =>
    preflight.pipe(
      Effect.andThen(dispatch(f)),
      Effect.tap(() => Effect.sync(() => cursorAfter && leave(cursorAfter)))
    )

  const resolveElement = (target: ElementTarget) => Effect.gen(function* () {
    const window = yield* preflight
    if (typeof target === 'number') return { id: target, live: null, window }
    if (!mayInspect()) return yield* new ControlError({ message: 'Screen access is required for a named target.' })
    const live = yield* target(window)
    return { id: live.id, live: { ...live }, window }
  })

  const needShot = Effect.suspend(() =>
    shot ? Effect.succeed(shot) : Effect.fail(new ControlError({ message: 'Call look_at_screen first so coordinates have a frame of reference.' }))
  )

  const toScreen = (x: number, y: number) => needShot.pipe(Effect.flatMap((s) => {
    if (!(x >= 0 && x < s.imageWidth && y >= 0 && y < s.imageHeight))
      return Effect.fail(new ControlError({ message: `Point outside the ${s.imageWidth}x${s.imageHeight} screenshot. Use coordinates inside this frame.` }))
    return Effect.succeed({
      x: s.screen.x + Math.min(s.screen.width - 1, Math.round(x * s.screen.width / s.imageWidth)),
      y: s.screen.y + Math.min(s.screen.height - 1, Math.round(y * s.screen.height / s.imageHeight))
    })
  }))

  // Native buttons can fire on release anywhere inside their bounds. Refuse
  // gestures that start over an activation control, even for a long drag.
  const checkPress = (w: WindowInfo, points: readonly { x: number; y: number }[], stroke = false): Ctl<PathGuard | undefined> => Effect.gen(function* () {
    const { x, y } = points[0]!
    if (!mayInspect()) return yield* new ControlError({ message: 'Screen access required to check the gesture.' })
    if (w.blocked || w.modal || (w.bounds && !containsPath(w.bounds, points)))
      return yield* new ControlError({ message: 'The gesture must stay inside the active, unobstructed window.' })
    if (!p.pointAt && p.controls === false) return
    const activator = (el: { type: string }) => /^(button|splitbutton|menuitem|link|hyperlink|popupbutton|menubutton|togglebutton|checkbox|radiobutton|sheet|dialog|systemdialog)$/i.test(el.type)
    const current = (win: WindowInfo) => !win.blocked && sameWindow(w, win) &&
      (!win.bounds || (containsPath(win.bounds, points) && (!w.bounds || sameRect(w.bounds, win.bounds))))
    if (p.pointAt) {
      // Teaching lookups may look through overlays. A successful native
      // lookup can identify the owning window without naming a control.
      const hit = yield* lift(() => p.pointAt!(x, y, 1500, 'click'))
      const target = hit?.control
      const owned = hit && current(hit.window) && !hit.window.modal
      if (owned && !hit.reason) {
        if (!target) return
        if (target.enabled !== false && !target.modal && containsPath(target, [{ x, y }]) &&
            !activator(target) && !target.ancestors?.some(activator) && !isConsequential(target.name)) {
          if (!target.actions?.length || (target.type !== 'Canvas' &&
              !target.actions.some(a => /^(?:ax)?(?:press|invoke|click|open|toggle|activate|confirm|other)$/i.test(a) || isConsequential(a)))) return
          // A direct canvas hit is enough for one gesture. A toolbar lookup
          // is only needed for grouped paths or the fallback below.
          const inDocument = w.bounds && hit.window.bounds && target.ancestors?.some(a => a.type === 'Document')
          const canvas = !!(w.id && target.hitId && target.nativeId && target.enabled && target.modal === false &&
            target.type === 'Canvas' && canvasPattern.test(target.name) && containsPath(target, points) &&
            inDocument && target.actions.length === 1 && /^(invoke|press)$/i.test(target.actions[0]!))
          if (canvas) return stroke && p.checksPathSurface ? { hitId: target.hitId! } : undefined
        }
      }
      if ((stroke || (p.pointerPath && w.bounds && shot)) && p.verifyCanvasStroke && p.checksPathSurface && w.id && owned &&
          !target && hit.reason === 'unsafe_ancestor') {
        const tree = yield* lift(() => p.uiTree(400))
        // A tree-wide modal flag can come from an inline color row. Only
        // the native verifier can rule out a dialog over the actual hit.
        if (!tree.truncated && current(tree.window)) {
          const documents = tree.elements.filter(e => e.type === 'Document' && !e.disabled && e.nativeId && containsPath(e, points))
          const tools = tree.elements.filter(e => !e.disabled && (selectedTool(e) || selectedShape(e)))
          const area = documents[0], brush = tools[0]
          if (area && brush?.nativeId && documents.length === 1 && tools.length === 1 && (stroke || selectedShape(brush))) {
            const hitId = yield* lift(() => p.verifyCanvasStroke!(x, y, area.id, brush))
            if (hitId) return { surface: area.id, tool: brush.id, canvas: { hitId, brush } }
          }
        }
      }
    } else {
      const t = yield* lift(() => p.uiTree(400))
      if (!t.truncated && !t.window.modal && current(t.window) &&
          !t.elements.some(e => containsPath(e, [{ x, y }]) && (e.disabled || activator(e) || isConsequential(e.name)))) return
    }
    return yield* new ControlError({ message: 'Cannot rule out activating a control. Use a verified click for a button.' })
  })

  let pathRelease: Promise<void> | null = null
  type PathProgress = { attempted: number; completed: number }
  const sendStroke = (samples: PathSample[], win: WindowInfo, signal: AbortSignal, guard: PathGuard | undefined, progress: PathProgress): Act<void> =>
    Effect.gen(function* () {
      // A racing Stop must wait for the native release before ownership can change.
      yield* dispatch(() => {
        progress.attempted++
        return p.pointerPath!(samples, win, signal, guard)
      }).pipe(
        Effect.uninterruptible,
        Effect.catch((e): Act<void> => {
          if (/pointer takeover/i.test(e.message)) {
            paused = true
            return Effect.fail(new UserTookOver())
          }
          return Effect.fail(new ControlError({ message: e.message + ' Check for partial strokes before continuing.' }))
        })
      )
      progress.completed++
      leftAt = samples.at(-1)!
    })

  const drawPath = (input: PathInput, cancelled: AbortSignal, progress: PathProgress): Act<void> => Effect.gen(function* () {
    const { paths, surface, tool } = input
    const frame = yield* needShot
    if (!p.pointerPath || !frame.window.id || !frame.window.bounds || !mayInspect())
      return yield* new ControlError({ message: 'A continuous path needs screen access and a known window frame. Take a fresh look or use an individual drag.' })
    if (paths.reduce((n, a) => n + a.points.length, 0) > 128 || paths.reduce((n, a) => n + a.duration_ms, 0) > 4000)
      return yield* new ControlError({ message: 'A path group is limited to 128 points and 4000 ms.' })
    const guarded = paths.length > 1 || surface != null || tool != null
    if (guarded && (!surface || !tool || surface === tool || !p.elementState || !p.checksPathSurface))
      return yield* new ControlError({ message: 'Cannot verify the surface and selected tool. Use one stroke at a time.' })

    // Validate the entire group before moving the mouse, even the last point.
    const strokes = []
    for (const { points, duration_ms } of paths) {
      const mapped = yield* Effect.forEach(points, ({ x, y }) => toScreen(x, y))
      // Segments are straight and the frame is convex. Check every vertex,
      // then let samplePath measure movement over the whole stroke, including loops.
      if (!containsPath(frame.window.bounds, mapped))
        return yield* new ControlError({ message: 'A path point is outside the active window. Check the screenshot coordinates.' })
      const samples = samplePath(mapped, duration_ms)
      if (!samples.length)
        return yield* new ControlError({ message: 'A stroke must move at least 8 native pixels from its start. It may return to the starting point.' })
      strokes.push(samples)
    }
    const signal = AbortSignal.any([cancelled, gate.signal, AbortSignal.timeout(6500)])
    let prior: { area: UiElement; brush: UiElement } | undefined
    for (const [i, samples] of strokes.entries()) {
      // Never restore a different window over a popup that opened between strokes.
      const win = !i ? yield* preflight : yield* lift(() => p.actualForeground?.() ?? p.foreground())
      yield* checkFrame(win)
      if (!win.bounds || win.blocked || win.modal || !mayInspect() || frame !== shot || signal.aborted)
        return yield* new ControlError({ message: 'The window, permission or time limit changed. Check for partial strokes.' })
      let guard: PathGuard | undefined
      if (guarded) {
        const area = yield* lift(() => p.elementState!(surface!))
        const brush = yield* lift(() => p.elementState!(tool!))
        if (!area || !brush || area.id !== surface || brush.id !== tool || area.disabled || brush.disabled ||
            !/^(document|canvas|textarea|image)$/i.test(area.type) || !selectedTool(brush) ||
            (prior && (!sameControl(prior.area, area) || !sameControl(prior.brush, brush))) ||
            !strokes.every(stroke => containsPath(area, stroke)))
          return yield* new ControlError({ message: 'Could not confirm the drawing surface, tool or bounds. Check for partial strokes and use one stroke at a time.' })
        const hitId = area.type === 'Document' && p.verifyCanvasStroke
          ? yield* lift(() => p.verifyCanvasStroke!(samples[0]!.x, samples[0]!.y, area.id, brush)) : null
        guard = { surface: area.id, tool: brush.id, ...(hitId && { canvas: { hitId, brush } }) }
        prior = { area, brush }
      } else guard = yield* checkPress(win, samples, true)
      yield* pointer
      if (!mayInspect() || signal.aborted || frame !== shot)
        return yield* new ControlError({ message: 'The pointer path was interrupted. Check for partial strokes.' })
      yield* sendStroke(samples, win, signal, guard, progress)
    }
  })

  // Reply abort and the Effect race can finish in either order. Retain
  // ownership through the native release and invalidation of this frame.
  const withPathRelease = (cancelled: AbortSignal, run: () => Act<void>): Act<void> =>
    Effect.acquireUseRelease(
      Effect.suspend(() => {
        if (pathRelease || cancelled.aborted)
          return Effect.fail(new ControlError({ message: 'A stroke is still releasing or the request was cancelled.' }))
        const ready = Promise.withResolvers<void>()
        pathRelease = ready.promise
        return Effect.succeed(ready.resolve)
      }),
      run,
      release => Effect.sync(() => {
        shot = null
        pathRelease = null
        release()
      })
    )

  return {
    inputCount: () => inputCount,
    pathRelease: () => pathRelease,
    releaseTrace: () => { trace = undefined; keyboardCheck = undefined },
    bind: (act: () => boolean, inspect: () => boolean, approve: Approval, timing?: ComputerTrace, keyboard?: KeyboardCheck) => {
      keyboardCheck = keyboard
      trace = timing
      generation++
      authorizeInput = makeDispatch(p, approve, Date.now, d => trace?.decision(d))
      verified = null
      mayAct = act
      mayInspect = inspect
      shot = null
      names.clear()
    },
    paused: () => paused,
    pointing: () => held,
    interrupt,
    foreground: () => lift(() => p.foreground()),
    canReadForeground: !!p.actualForeground,
    actualForeground: () => lift(() => p.actualForeground?.() ?? p.foreground()),
    rememberVerified: (check: Recheck) => { verified = check },
    stillVerified: (window: WindowInfo) => Effect.gen(function* () {
      if (verified && mayInspect() && (yield* verified(window))) return true
      verified = null
      return false
    }),
    elementState: (id: number) => p.controls !== false && p.elementState && mayInspect() ? lift(() => p.elementState!(id)) : Effect.succeed(null),
    checkFrame: () => lift(() => p.foreground()).pipe(Effect.flatMap(checkFrame)),
    checkInput,
    platform: p.name,
    controls: p.controls !== false,
    remember: (): Ctl<WindowInfo> => lift(() => p.remember()),
    otherWindows: p.otherWindows === true,
    /** A full screenshot; it becomes the frame pixel coordinates are read in. */
    screenshot: (explicit = false): Ctl<Screenshot> =>
      lift((signal) => {
        if (explicit) verified = null
        return takeShot(signal, SHOT_WIDTH)
      }).pipe(
        Effect.tapError(() => Effect.sync(() => { shot = null })),
        Effect.tap((s) => Effect.sync(() => void (shot = { imageWidth: s.imageWidth, imageHeight: s.imageHeight, screen: s.screen, window: s.window })))
      ),
    // Only the image selected for a model request can change pixel mapping.
    adopt: ({ imageWidth, imageHeight, screen, window }: Screenshot) => {
      shot = { imageWidth, imageHeight, screen, window }
    },
    lastWindow: (): WindowInfo | null => shot?.window ?? null,
    /** Clip to the last full screenshot and return zoom pixels per screenshot pixel. Zoom never replaces the frame. */
    zoom: (area: ScreenRect, compare = false): Ctl<{ shot: Screenshot; area: ScreenRect; scale: number }> =>
      needShot.pipe(
        Effect.flatMap((s) => {
          const x = Math.max(0, Math.min(s.imageWidth, Math.round(area.x)))
          const y = Math.max(0, Math.min(s.imageHeight, Math.round(area.y)))
          const x2 = Math.max(x, Math.min(s.imageWidth, Math.round(area.x + area.width)))
          const y2 = Math.max(y, Math.min(s.imageHeight, Math.round(area.y + area.height)))
          const a = { x, y, width: x2 - x, height: y2 - y }
          if (a.width < ZOOM_MIN || a.height < ZOOM_MIN)
            return Effect.fail(new ControlError({ message: `The region must be at least ${ZOOM_MIN}x${ZOOM_MIN} pixels inside the ${s.imageWidth}x${s.imageHeight} screenshot.` }))
          const kx = s.screen.width / s.imageWidth
          const ky = s.screen.height / s.imageHeight
          const region = { x: s.screen.x + a.x * kx, y: s.screen.y + a.y * ky, width: a.width * kx, height: a.height * ky }
          return lift(() => p.foreground()).pipe(
            Effect.flatMap(checkFrame),
            Effect.andThen(lift((signal) => {
              if (compare && !mayInspect()) throw new Error('Screen access changed.')
              return takeShot(signal, ZOOM_WIDTH, { region, maxHeight: ZOOM_HEIGHT, ...(compare ? { cursor: false } : {}) })
            })),
            Effect.map((z) => ({ shot: z, area: a, scale: z.imageWidth / a.width }))
          )
        })
      ),
    /** The control with keyboard focus, or null where that can't be read (never fails). */
    focused,
    toScreen,
    rectToScreen: (r: ScreenRect): Ctl<ScreenRect> =>
      needShot.pipe(
        Effect.map((s) => {
          const kx = s.screen.width / s.imageWidth
          const ky = s.screen.height / s.imageHeight
          return {
            x: Math.round(s.screen.x + r.x * kx),
            y: Math.round(s.screen.y + r.y * ky),
            width: Math.round(r.width * kx),
            height: Math.round(r.height * ky)
          }
        })
      ),
    rectToImage: (r: ScreenRect): ScreenRect | null => {
      if (!shot) return null
      const kx = shot.imageWidth / shot.screen.width
      const ky = shot.imageHeight / shot.screen.height
      return {
        x: Math.round((r.x - shot.screen.x) * kx),
        y: Math.round((r.y - shot.screen.y) * ky),
        width: Math.round(r.width * kx),
        height: Math.round(r.height * ky)
      }
    },
    click: (x: number, y: number, button: 'left' | 'right' | 'middle', count: number, modifiers: ReadonlyArray<Modifier> = []): Act<void> =>
      preflight.pipe(
        Effect.flatMap(w => guarded(w, { kind: 'click', x, y, button, count, modifiers },
          ({ hitId, expectedForm, editorEvidence }) => p.click(x, y, button, count, modifiers.length ? modifiers : undefined, hitId, expectedForm, editorEvidence))),
        Effect.tap(() => Effect.sync(() => leave({ x, y })))
      ),
    move: (x: number, y: number): Act<void> => act(() => p.move(x, y), { x, y }),
    pointerPath: (input: PathInput, cancelled: AbortSignal, progress: PathProgress) =>
      withPathRelease(cancelled, () => drawPath(input, cancelled, progress)),
    drag: (x1: number, y1: number, x2: number, y2: number, cancelled = gate.signal): Act<void> => Effect.gen(function* () {
      if (!movedBeyondClick({ x: x1, y: y1 }, { x: x2, y: y2 }))
        return yield* new ControlError({ message: 'A drag must move at least 8 native pixels. Use a verified click for a button.' })
      const window = yield* preflight
      const points = [{ x: x1, y: y1 }, { x: x2, y: y2 }]
      const frame = shot
      const guard = yield* checkPress(window, points)
      yield* pointer
      if (!mayInspect()) return yield* new ControlError({ message: 'Screen access changed during the gesture.' })
      // An indirect hit on a selected shape requires the native path
      // verifier to recheck both the canvas and the tool after hovering.
      if (guard?.canvas) {
        if (!frame || frame !== shot) return yield* new ControlError({ message: 'The drawing frame changed.' })
        const signal = AbortSignal.any([cancelled, gate.signal, AbortSignal.timeout(6500)])
        return yield* withPathRelease(signal, () =>
          sendStroke(samplePath(points, 180), window, signal, guard, { attempted: 0, completed: 0 }))
      }
      yield* dispatch(() => p.drag(x1, y1, x2, y2))
      leave({ x: x2, y: y2 })
    }),
    scroll: (x: number, y: number, dy: number, dx: number): Act<void> => act(() => p.scroll(x, y, dy, dx), { x, y }),
    type: (text: string, submit = false, target?: string): Act<'typed' | 'already set'> =>
      Effect.gen(function* () {
        const window = yield* preflight
        const parts = typeChunks(text, p.typeChunkSize, p.name === 'windows')
        const monitor = parts.length > 1 || submit
        const field = !target && keyboardCheck ? yield* recheckKeyboard(window) : monitor || target ? yield* focused() : null
        if (target) {
          if (!field || field.name.trim().toLowerCase() !== target.trim().toLowerCase())
            return yield* new ControlError({ message: 'The requested field does not have focus. No text was entered.' })
          if (!field.valueTruncated && field.value === text && !text.endsWith('…')) return 'already set' as const
          // A caret can be anywhere in a partially filled field. Appending the
          // full goal or guessing a missing suffix would risk corrupting it.
          if (field.value !== '' || field.valueTruncated)
            return yield* new ControlError({ message: 'The field is not known to be empty. No text was entered. Inspect it and use the field id to replace its text if appropriate.' })
        }
        if (monitor && !leftAt && Date.now() >= graceUntil) leftAt = yield* lift(() => p.cursor())
        for (const [i, part] of parts.entries()) {
          if (i) yield* p.checksTypingTarget ? pointer : confirmEntry(window, field)
          yield* checkInput
          const send = () => p.checksTypingTarget ? p.type(part, { window, field }) : p.type(part)
          yield* /[\r\n]/.test(part) ? guarded(window, { kind: 'entry', text: part }, send) : dispatch(send)
        }
        if (submit) {
          yield* confirmEntry(window, field, target ? text : undefined)
          yield* guarded(window, { kind: 'keys', combo: 'enter' }, ({ keyCheck }) => p.keys('enter', keyCheck))
        }
        return 'typed' as const
      }),
    submitField: (id: number, window: WindowInfo, expectedText?: string): Act<void> => Effect.gen(function* () {
      const field = yield* focused()
      const expected = names.get(id)
      if (expected && field && field.name !== expected)
        return yield* new ControlError({ message: 'The intended field does not have focus. Enter was not pressed.' })
      yield* confirmEntry(window, field, expectedText)
      yield* guarded(window, { kind: 'keys', combo: 'enter' }, ({ keyCheck }) => p.keys('enter', keyCheck))
    }),
    keys: (combo: string): Act<void> => activationKey(combo)
      ? keyPreflight.pipe(Effect.flatMap(w => guarded(w, { kind: 'keys', combo }, ({ keyCheck }) => p.keys(combo, keyCheck))))
      : keyPreflight.pipe(Effect.andThen(dispatch(() => p.keys(combo)))),
    uiTree: (max: number, window?: string, name?: string): Ctl<{ window: WindowInfo; elements: ReadonlyArray<UiElement>; truncated?: boolean }> =>
      lift(() => p.uiTree(max, window || name ? { window, name } : undefined)).pipe(
        Effect.tap((t) =>
          Effect.sync(() => {
            // Ids aren't reused across lists, so older names stay right; keep the latest few lists'.
            for (const e of t.elements) if (e.name) names.set(e.id, e.name)
            while (names.size > MAX_NAMES) names.delete(names.keys().next().value!)
          })
        )
      ),
    elementName: (id: number): string | undefined => names.get(id),
    invoke: (target: ElementTarget, goal?: Pick<UiElement, 'checked' | 'selected' | 'expanded'>): Act<string> =>
      Effect.gen(function* () {
        const { id, live, window } = yield* resolveElement(target)
        let r: ScreenRect
        if (goal) {
          // A blind second toggle could undo the first. Read the live control
          // after focus restoration, even when the model reuses an older list.
          const current = live ?? (mayInspect() && p.elementState ? yield* lift(() => p.elementState!(id)) : null)
          const keys = (['checked', 'selected', 'expanded'] as const).filter(key => goal[key] != null)
          if (!current || current.id !== id || current.disabled || keys.some(key => typeof current[key] !== 'boolean'))
            return yield* new ControlError({ message: 'Could not confirm the control state. No click was sent. Inspect the control before continuing.' })
          if (keys.every(key => current[key] === goal[key])) return 'already set'
          r = current
        } else r = live ?? (yield* lift(() => p.elementRect(id)))
        yield* pointer
        const how = yield* guarded(window, { kind: 'invoke', id, ...(live && { expected: live }) }, async ({ point, hitId, expectedForm, editorEvidence }) => {
          if (!point) return p.invoke(id, live ?? undefined)
          await p.click(point.x, point.y, 'left', 1, undefined, hitId, expectedForm, editorEvidence)
          return 'clicked'
        })
        // Only a fallback click moves the cursor; UI Automation patterns don't.
        if (how === 'clicked') leave(centre(r))
        return how
      }),
    setValue: (target: ElementTarget, text: string, matchValue = false): Act<string> =>
      Effect.gen(function* () {
        const { id, live, window } = yield* resolveElement(target)
        const current = live ?? (matchValue && mayInspect() && p.elementState ? yield* lift(() => p.elementState!(id)) : null)
        if (live && (!/^(Edit|TextField|TextArea|ComboBox)$/i.test(live.type) || live.value == null || live.valueTruncated || live.value.endsWith('…')))
          return yield* new ControlError({ message: 'Cannot confirm a readable text field. No text was entered.' })
        if (matchValue && (!current || current.id !== id || current.disabled))
          return yield* new ControlError({ message: 'Could not confirm the target field. No text was entered.' })
        if (current && !current.valueTruncated && current.value === text && !text.endsWith('…')) return 'already set'
        if (live && live.value !== '')
          return yield* new ControlError({ message: 'The field has other text. Inspect it before replacing anything.' })
        // Only legacy macOS entry by id moves the cursor.
        const at = !live && p.name === 'macos' ? centre(current ?? (yield* lift(() => p.elementRect(id)))) : null
        if (current || at) yield* pointer
        const how = yield* guarded(window, { kind: 'entry', id, text, ...(live && { expected: live }) }, () => p.setValue(id, text, live ?? undefined))
        if (at) leave(at)
        return how
      }),
    elementRect: (id: number): Ctl<ScreenRect> => lift(() => p.elementRect(id)),
    /** Map a point from the last screenshot to screen space and return the control there, if any. */
    elementAtImagePoint: (x: number, y: number): Ctl<{ point: { x: number; y: number }; rect: ScreenRect | null }> =>
      toScreen(x, y).pipe(
        Effect.tap(() => lift(() => p.foreground()).pipe(Effect.flatMap(checkFrame))),
        Effect.flatMap((point) =>
          lift(() => p.elementAt(point.x, point.y)).pipe(
            Effect.orElseSucceed(() => null),
            Effect.map((rect) => ({ point, rect }))
          )
        )
      ),
    /** The control at a point in screen space, if any (read again while a Show-me step waits). */
    elementAt: (x: number, y: number): Ctl<ScreenRect | null> => lift(() => p.elementAt(x, y)),
    windows: (): Ctl<ReadonlyArray<WindowInfo & { minimized?: boolean }>> => lift(() => p.windows()),
    focusWindow: (title: string): Act<WindowInfo> => pointer.pipe(Effect.andThen(dispatch(() => {
      shot = null
      verified = null
      return p.focusWindow(title)
    }))),
    search: (q: SearchQuery): Ctl<FileHits> => lift(() => p.search(q)),
    open: (target: string): Act<void> => pointer.pipe(Effect.andThen(dispatch(() => {
      shot = null
      verified = null
      return p.open(target)
    }))),
    reveal: (path: string): Act<void> => pointer.pipe(Effect.andThen(dispatch(() => {
      shot = null
      verified = null
      return p.reveal(path)
    }))),
    restoreFocus: (): Ctl<WindowInfo> => lift(() => p.restoreFocus()),
    resetTakeover: () => {
      paused = false
      graceUntil = 0
      leftAt = null
    },
    /** The user just answered on the card or the overlay: their mouse moves meanwhile and just after aren't a takeover. */
    answered: () => {
      leftAt = null
      graceUntil = Date.now() + ANSWER_GRACE_MS
    },
    hold: (on: boolean, acting = false) => {
      held = on
      if (on) {
        if (acting) paused = true
        shot = null
        interrupt()
      }
    },
    /** Forget the last screenshot (a new user turn): the screen may have changed since, so coordinates need a fresh look. */
    forgetShot: () => {
      generation++
      verified = null
      shot = null
    },
    /** Stop between input steps, including individual typing chunks, until resume. */
    cancel: () => {
      gate.abort()
      // Also abort the host's in-flight step (a long type, a drag, a slow UI tree read).
      interrupt()
    },
    resume: () => {
      if (gate.signal.aborted) gate = new AbortController()
    },
    stopped: () => gate.signal.aborted,
    whenStopped
  }
}

export type Control = ReturnType<typeof makeControl>
