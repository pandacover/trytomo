import { createSdkMcpServer, tool } from '../agent/runtime'
import { Cause, Effect } from 'effect'
import { z } from 'zod'
import { planning, recovery } from './activity'
import { pathInput } from './paths'
import { exact, liveTarget, resolveInput, sameTarget, switchTarget, type LiveTarget } from './targets'
import { expectation, liveExpectation, ready, sameContext, verify, type Expectation } from './verification'
import { changedRegion, localArea, stableChange, trackChange, withShield, type CaptureShield, type Feedback } from './observation'
import type { ComputerDoing } from '@shared/computer'
import type { Step } from '@shared/steps'
import { ControlError, type Control, centre, whenAborted } from './control'
import type { Interaction, Owner } from './interaction'
import { hasSecretRef, scrubSecrets, withSecrets } from '../agent/secrets'
import type { FocusedControl, ScreenRect, Screenshot, UiElement, WindowInfo } from './platform/types'

type CallToolResult = Awaited<ReturnType<Parameters<typeof tool>[3]>>

export type Mode = 'do' | 'teach'

export interface ToolDeps {
  readonly plan?: import('./pending').PendingPlan
  readonly feedback?: ReturnType<typeof import('./frameFeedback').frameFeedback>
  readonly observeWindow?: (window: WindowInfo) => void
  readonly protectEntry?: () => void
  readonly approvalCount: () => number
  readonly intervention?: (() => AbortSignal) | undefined
  readonly trace?: import('./trace').ComputerTrace
  readonly control: Control
  readonly interaction: Interaction
  readonly owner: Owner
  readonly setActing: (on: boolean) => void
  readonly remember: (fact: string) => Promise<void>
  readonly step: (step: Step) => void
  readonly doing: (doing: ComputerDoing) => void
  /** The reply's mode now; the user can switch it mid-reply. */
  readonly mode: () => Mode
  readonly canObserve: () => boolean
  readonly inputSignal: () => AbortSignal
  readonly preload: readonly string[]
  readonly signal: AbortSignal
  /** Reads have a separate, higher cap to catch loops. */
  readonly count: (kind?: 'act' | 'read') => boolean
  readonly settleMs?: number
  readonly decodeFrame?: typeof import('./visual').decodeFrame
  /** Hold content protection for at least leadMs before capture, then release it with the returned function. */
  readonly shield?: CaptureShield
  /** Takes the computer for this reply; the refusal to give the model if another chat has it. */
  readonly claim: () => string | null
}

export const SERVER = 'computer'
const SAFE = ['look_at_screen', 'ui_elements', 'list_windows', 'find_files', 'reveal_file', 'wait', 'teach_step', 'clear_highlight', 'ask_approval', 'remember'] as const

export const SAFE_TOOLS = new Set<string>(SAFE.map((n) => `mcp__${SERVER}__${n}`))
export { ACT_TOOLS } from '../agent/runtime/batch'

const text = (t: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) })
const image = (s: Screenshot) => ({ type: 'image' as const, data: s.data, mimeType: s.mime })

export const STOPPED_TEXT = "The user stopped this task. Don't continue it and don't reply; wait for their next request."
/** A runaway reply is stopped after this many acting tool calls (clicks, typing, approvals, steps…). */
export const MAX_TASK_TOOLS = 80
/** …or this many reads (looks, control lists, window lists, searches, waits), which only guard against a loop. */
export const MAX_TASK_READS = 240
export const TOO_MANY_TEXT = `Stopped after ${MAX_TASK_TOOLS} steps on one request. Tell the user briefly where you got to and ask how to continue.`
export const TOO_MANY_READS_TEXT = `Stopped after ${MAX_TASK_READS} looks on one request. Tell the user briefly where you got to and ask how to continue.`
export const SETTLE_MS = 400

export const UI_DEFAULT = 80
const UI_SCAN = 400

const PUNCT = 'punctuation as the character (/ , . ; = - [ ] \\ \' `) or by name (slash, comma, period, semicolon, equal, minus, plus, backslash, quote, backquote, bracketleft, bracketright)'
export const KEY_NAMES: Record<'windows' | 'macos' | 'linux', string> = {
  windows: `Keys: a-z, 0-9, f1-f24, enter, tab, space, backspace, delete, esc, up, down, left, right, home, end, pageup, pagedown, insert, menu, printscreen, capslock; ${PUNCT}. Modifiers: ctrl, shift, alt, win. One chord per call.`,
  macos: `Keys: a-z, 0-9, f1-f12, enter, tab, space, backspace, delete, esc, up, down, left, right, home, end, pageup, pagedown; ${PUNCT}. Modifiers: cmd, ctrl, alt (option), shift. One chord per call.`,
  linux: `Keys: a-z, 0-9, f1-f24, enter, tab, space, backspace, delete, esc, up, down, left, right, home, end, pageup, pagedown, insert, menu, printscreen, capslock; ${PUNCT}. Modifiers: ctrl, shift, alt, super (win). Separate chords with spaces for a sequence, e.g. "ctrl+k ctrl+s".`
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

// Redact before clipping. A long credential could otherwise survive as a prefix.
const safeText = (s: string) => scrubSecrets(s, 1)
const stateOf = (e: UiElement): string => {
  const s: string[] = []
  if (e.value && e.value !== e.name) s.push(`value="${clip(safeText(e.value), 40)}"`)
  if (e.checked != null) s.push(e.checked === 'mixed' ? 'mixed' : e.checked ? 'checked' : 'unchecked')
  if (e.selected) s.push('selected')
  if (e.expanded != null) s.push(e.expanded ? 'expanded' : 'collapsed')
  if (e.disabled) s.push('disabled')
  return s.length ? ` ${s.join(' ')}` : ''
}

/**
 * The compact control list the model reads: one short line per element with its centre in
 * screenshot pixels and its state. `filter` keeps elements whose name has every word in it.
 */
export const formatElements = (
  elements: ReadonlyArray<UiElement>,
  toImage: (r: ScreenRect) => ScreenRect | null,
  opts: { filter?: string | undefined; max: number }
): { lines: string[]; total: number } => {
  const words = (opts.filter ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const hits = words.length ? elements.filter((e) => words.every((w) => e.name.toLowerCase().includes(w))) : elements
  const lines = hits.slice(0, opts.max).map((e) => {
    const r = toImage(e)
    const name = clip(safeText(e.name), 60)
    const at = r ? ` ${Math.round(r.x + r.width / 2)},${Math.round(r.y + r.height / 2)}` : ''
    return `${e.id} ${e.type}${name ? ` "${name}"` : ''}${at}${stateOf(e)}`
  })
  return { lines, total: hits.length }
}

export const shotText = (s: Screenshot, pointer: { x: number; y: number } | null, before?: WindowInfo | null): string => {
  const changed = before && (before.title !== s.window.title || before.process !== s.window.process)
  const was = changed ? `, changed from "${clip(safeText(before.title), 60)}" (${before.process})` : ''
  const blocked = s.window.blocked ? ' — runs as administrator; input to it is blocked' : ''
  const inside = pointer && pointer.x >= 0 && pointer.y >= 0 && pointer.x < s.imageWidth && pointer.y < s.imageHeight
  return `Screenshot ${s.imageWidth}x${s.imageHeight}px. Active window: "${s.window.title}" (${s.window.process})${was}${blocked}.${inside ? ` Pointer at ${pointer.x},${pointer.y}.` : ''}`
}

export const focusText = (f: FocusedControl | null): string =>
  f && (f.type || f.name) ? ` Focus: ${f.type || 'control'}${f.name ? ` "${clip(safeText(f.name), 50)}"` : ''}${f.value && !f.valueTruncated ? ` value="${clip(safeText(f.value), 60)}"` : ''}.` : ''

export const zoomText = (z: { shot: Screenshot; area: ScreenRect; scale: number }): string => {
  const k = z.scale
  const ky = z.shot.imageHeight / z.area.height
  const { x, y, width, height } = z.area
  const cx = Math.round(z.shot.imageWidth / 2)
  const cy = Math.round(z.shot.imageHeight / 2)
  return (
    `Zoom of the screenshot's region x ${x}–${x + width}, y ${y}–${y + height}, at ${k === ky ? `${k}x` : `${k}x horizontal, ${ky}x vertical`} (${z.shot.imageWidth}x${z.shot.imageHeight}px). ` +
    `Only for looking: coordinates you pass to tools stay in the full screenshot. A point (u, v) here is (${x} + u/${k}, ${y} + v/${ky}) there; e.g. this image's centre ${cx},${cy} is ${Math.round(x + cx / z.scale)},${Math.round(y + cy / ky)}.`
  )
}

/** What the model is told the first time a tool returns after the user switched the mode mid-reply. */
export const MODE_SWITCHED: Record<Mode, string> = {
  do: 'The user switched to do mode: from now on, do the rest yourself instead of showing them.',
  teach: "The user switched to show-me mode: from now on, don't act for them; guide them with teach_step."
}

const DO_MODE = 'Do mode is active. No lesson was shown. Check the current screen and do the remaining work yourself.'

export const FOLLOW_MS = 1000
/** A control that moved or resized by more than this (input pixels) moves the spotlight. */
const FOLLOW_PX = 2

const movedRect = (a: ScreenRect, b: ScreenRect) =>
  Math.abs(a.x - b.x) > FOLLOW_PX || Math.abs(a.y - b.y) > FOLLOW_PX || Math.abs(a.width - b.width) > FOLLOW_PX || Math.abs(a.height - b.height) > FOLLOW_PX

export const toolDefs = (d: ToolDeps) =>
  allToolDefs(d).filter((t) => d.control.controls || t.name !== 'ui_elements')

const allToolDefs = (d: ToolDeps) => {
  const { trace } = d
  const timed = <A, E>(phase: 'executionMs' | 'verificationMs' | 'settleMs', operation: Effect.Effect<A, E>) =>
    !trace ? operation : Effect.suspend(() => {
      const end = trace.time(phase)
      return operation.pipe(Effect.ensuring(Effect.sync(end)))
    })
  let told = d.mode()
  // Pixels cannot be scrubbed reliably. Once a saved secret may be on screen,
  // allow only structured feedback for the rest of the reply.
  let sensitiveEntry = false
  const withheld = 'Screen capture withheld after secret entry. Use control state or ask the user to check.'
  const withModeNote = (r: CallToolResult): CallToolResult => {
    const now = d.mode()
    if (now === told) return r
    told = now
    return { ...r, content: [...r.content, { type: 'text', text: MODE_SWITCHED[now] }] }
  }

  type ToolEffect = Effect.Effect<CallToolResult, { readonly _tag: string; readonly message?: string }>
  let takeoverReported = false
  // Reads can overlap. A fast read ending must not hide another still in progress.
  const active = new Map<symbol, ComputerDoing>()
  const show = (fallback: ComputerDoing) => d.doing([...active.values()].at(-1) ?? fallback)
  const run = (
    name: string,
    label: string,
    detail: string,
    eff: ToolEffect,
    opts: {
      acting?: boolean
      request?: unknown
      feedback?: Feedback
      quiet?: boolean
      read?: boolean
      live?: string | false
      ok?: (r: CallToolResult) => boolean
      detail?: () => string
      outcome?: () => 'denied' | null
    } = {}
  ): Promise<CallToolResult> => {
    if (d.signal.aborted) return Promise.resolve(text(STOPPED_TEXT, true))
    const busy = d.claim()
    if (busy) return Promise.resolve(text(busy, true))
    if (d.control.stopped()) return Promise.resolve(text(STOPPED_TEXT, true))
    const guarded = opts.acting || name === 'reveal_file'
    if (guarded && d.mode() === 'teach') return Promise.resolve(text(MODE_SWITCHED.teach, true))
    if (name === 'teach_step' && d.mode() !== 'teach') return Promise.resolve(text(DO_MODE, true))
    if (!guarded && d.control.paused()) return Promise.resolve(text('The user has taken over. Wait for their next request.', true))
    if (!d.count(opts.read ? 'read' : 'act')) return Promise.resolve(text(opts.read ? TOO_MANY_READS_TEXT : TOO_MANY_TEXT, true))
    const intervention = guarded ? d.intervention?.() : undefined
    if (intervention?.aborted) return Promise.resolve(text('Skipped without running. The user interrupted this action.', true))
    if (sensitiveEntry && name === 'look_at_screen') return Promise.resolve(text(withheld, true))
    const approval = d.approvalCount()
    const inputCount = d.control.inputCount()
    const outcome = () => inputCount === d.control.inputCount() ? 'Skipped without running. ' : 'Uncertain. '
    const id = Symbol()
    let next = planning
    const update = (phase: ComputerDoing['phase'], label: string, quiet = true) => {
      const state = { phase, label, quiet }
      if (phase === 'recovery') next = state
      active.set(id, state)
      trace?.activity()
      show(state)
    }
    if (opts.live !== false) update(name === 'wait' ? 'waiting' : 'execution', opts.live ?? label, !!opts.quiet)
    let marked = false
    const mark = (ok: boolean) => {
      if (opts.quiet || marked) return
      marked = true
      const shown = safeText(opts.detail?.() ?? detail)
      const step: Step = { tool: `computer_${name}`, label, ok, ...(shown ? { detail: shown } : {}) }
      // The user said no: shown neutrally, not as a failure.
      d.step(ok && opts.outcome?.() === 'denied' ? { ...step, label: 'Denied', denied: true } : step)
    }
    if (opts.acting) d.setActing(true)
    const stopped = Effect.sync(() => {
      mark(false)
      return text(STOPPED_TEXT, true)
    })
    const operationBody = name === 'wait' ? timed('settleMs', eff)
      : guarded || name === 'find_files' || name === 'ui_elements' || name === 'list_windows' ? timed('executionMs', eff) : eff
    const feedback = opts.feedback
    const observed = feedback ? observe(name, feedback, operationBody, update) : operationBody
    const withFeedback = feedback?.expect?.target ? observed.pipe(Effect.timeoutOrElse({
      duration: feedback.timeout_ms ?? 3000,
      orElse: () => Effect.sync(() => {
        d.control.interrupt()
        d.control.forgetShot()
        return text(outcome() + 'Step deadline reached. Inspect the result before retrying.', true)
      })
    })) : observed
    const checked = guarded && d.plan ? Effect.gen(function* () {
      if (!d.canObserve()) {
        if (!d.plan!.bound) return yield* withFeedback
        return text('Skipped without running. Access to the observed target changed.', true)
      }
      const reason = yield* d.plan!.check(name, feedback ?? {})
      if (reason) {
        trace?.stale()
        const refreshing = d.feedback?.request(performance.now())
        if (refreshing) d.control.forgetShot()
        else d.plan!.forget()
        return text('Skipped without running. ' + reason + ' Inspect the current state and replan. Do not repeat completed steps.', true)
      }
      return yield* withFeedback
    }) : withFeedback
    const operation = guarded ? Effect.andThen(d.control.checkInput, checked) : checked
    // MCP may cancel one call while its reply is still alive (e.g. timeout).
    const request = (opts.request as { signal?: AbortSignal } | undefined)?.signal
    // Invalidate the native dispatch generation synchronously, even if the
    // approval result and correction arrive in the same event-loop turn.
    intervention?.addEventListener('abort', d.control.interrupt, { once: true })
    const corrected = intervention ? whenAborted(intervention).pipe(Effect.map(() => {
      d.control.forgetShot()
      return text(outcome() + 'The user changed the instructions. Replan before continuing.', true)
    })) : Effect.never
    const switched = guarded ? whenAborted(d.inputSignal()).pipe(Effect.as(text(MODE_SWITCHED.teach, true))) : Effect.never
    return Effect.runPromise(
      operation.pipe(
        Effect.raceFirst(switched),
        Effect.raceFirst(corrected),
        Effect.raceFirst(request ? Effect.andThen(whenAborted(request), stopped) : Effect.never),
        Effect.map((r) => {
          // An explicit capture can invalidate a successful local check.
          if (trace && !r.isError) {
            if (r._meta?.['tomo/verified']) trace.verdict('verified')
            else if (r.content.some(b => b.type === 'image')) trace.observation()
          }
          if (r.isError) next = recovery
          mark(!r.isError)
          // A successful single-use approval ends the current plan, including
          // when the action also satisfied a named postcondition.
          return withModeNote(approval === d.approvalCount() ? r : { ...r, _meta: { 'tomo/replan': true } })
        }),
        Effect.catch((e) =>
          Effect.sync(() => {
            next = recovery
            mark(false)
            if (e._tag === 'Stopped') return text(STOPPED_TEXT, true)
            if (e._tag === 'UserTookOver' || (guarded && d.control.pointing())) {
              d.setActing(false)
              if (!takeoverReported) {
                takeoverReported = true
                d.step({ tool: 'computer_takeover', label: 'Paused', detail: 'You took control. Tell me when to continue.', ok: true })
              }
              return text(
                "The user just moved the mouse: they have taken over. Stop acting now. Say briefly that you've paused and wait for them to tell you to continue.",
                true
              )
            }
            if (e instanceof ControlError && e.decision) {
              const { reason, inspections } = e.decision
              const inputSent = reason === 'uncertain_delivery' ? 'unknown' : inputCount === d.control.inputCount() ? 'no' : 'yes'
              return {
                ...text((feedback?.expect?.target ? outcome() : '') + e.message + ' [' + reason + ', input sent=' + inputSent + ']', true),
                _meta: { 'tomo/decision': { reason, inputSent, inspections } }
              }
            }
            return text((feedback?.expect?.target ? outcome() : '') + (e.message ?? String(e)), true)
          })
        ),
        Effect.raceFirst(Effect.andThen(d.control.whenStopped, stopped)),
        Effect.raceFirst(Effect.andThen(whenAborted(d.signal), stopped)),
        // A bug in a tool must reach the model as an error it can work around, not hang or crash the reply.
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            mark(false)
            const e = Cause.squash(cause)
            return text(`That failed unexpectedly: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300), true)
          })
        ),
        Effect.map((r): CallToolResult => ({
          ...r,
          content: r.content.map(b => b.type === 'text' ? { ...b, text: safeText(b.text) } :
            b.type === 'image' && sensitiveEntry ? { type: 'text', text: withheld } : b)
        })),
        Effect.ensuring(Effect.sync(() => {
          intervention?.removeEventListener('abort', d.control.interrupt)
          active.delete(id)
          show(next)
        }))
      )
    )
  }

  /** A pixel target: snap to the real control under the point, else a box centred on it. */
  const pointTarget = (x: number, y: number, width = 36, height = 36) =>
    d.control
      .elementAtImagePoint(x, y)
      .pipe(
        Effect.flatMap(({ rect }) =>
          rect
            ? Effect.succeed({ rect, snapped: true })
            : d.control.rectToScreen({ x: x - width / 2, y: y - height / 2, width, height }).pipe(Effect.map((rect) => ({ rect, snapped: false })))
        )
      )

  // Follow by id or by hit-testing the last centre. Keep the spotlight in place if the read fails.
  const follow = (reread: (last: ScreenRect) => Effect.Effect<ScreenRect | null, ControlError>, first: ScreenRect): Effect.Effect<never> =>
    Effect.gen(function* () {
      let last = first
      let id: string | undefined
      for (;;) {
        yield* Effect.sleep(FOLLOW_MS)
        id ??= d.interaction.teachTarget()?.id
        if (!id) continue
        const r = yield* reread(last).pipe(Effect.orElseSucceed(() => null))
        if (!r || r.width <= 0 || r.height <= 0 || !movedRect(last, r)) continue
        if (!(yield* d.interaction.moveTeach(id, r))) continue
        last = r
      }
    })

  const describe = (id: number) => {
    const n = d.control.elementName(id)
    return n ? `“${clip(safeText(n), 40)}”` : `element ${id}`
  }
  const targetText = (a: { element?: number | undefined; x?: number | undefined; y?: number | undefined }) =>
    a.element != null ? describe(a.element) : `${Math.round(a.x ?? 0)}, ${Math.round(a.y ?? 0)}`

  /** The pointer of a full screenshot, in its pixels (call after it became the frame). */
  const pointerIn = (s: Screenshot) => (s.cursor ? d.control.rectToImage({ ...s.cursor, width: 0, height: 0 }) : null)

  // A crop can help the model decide what changed, but cannot authorize more input.
  const observe = (name: string, o: Feedback, action: ToolEffect, update: (phase: ComputerDoing['phase'], label: string) => void): ToolEffect => Effect.gen(function* () {
    const c = d.control
    // Wait and lesson calls have their own explicit screen permission check.
    const allowed = () => name === 'wait' || name === 'teach_step' || d.canObserve()
    if (!allowed()) {
      if (o.expect || o.inspect)
        return text('This step needs screen access to verify it. Request a separate authorized observation first. No input was sent.', true)
      return yield* action
    }
    if (o.expect && o.inspect) return text('Choose a local expectation or an inspection region, not both.', true)
    const before = c.lastWindow()
    const initial = o.expect && !o.expect.target && !before ? yield* c.foreground() : before
    const focus = name === 'press_keys' || name === 'click' || name === 'type_text'
    const secret = sensitiveEntry || name === 'type_text' && hasSecretRef(o.text ?? '')
    const auto = o.screenshot == null && !o.expect && !o.inspect
    // Setting a value or toggling a control by id need not move focus. Use
    // the control's own state even when a full screenshot was requested.
    const fullElement = o.screenshot === true && o.element != null && !o.expect && !o.inspect && !secret
    const watch = (auto || fullElement) && focus ? yield* trackChange(c, name, o) : null
    const previous = !watch && focus && !secret && c.controls && !o.expect && !o.inspect && o.screenshot !== false && d.settleMs == null
      ? yield* c.focused().pipe(Effect.timeout(100), Effect.orElseSucceed(() => null)) : null
    const area = !secret && auto && before ? localArea(name, o) : undefined
    const planning = d.mode() === 'do' && name !== 'teach_step' && d.plan
    const buffered = auto && planning && !secret && d.feedback
    const region = buffered && area ? yield* c.rectToScreen(area) : undefined
    const first = o.inspect && !secret ? yield* c.zoom(o.inspect, true) : area && !buffered
      ? yield* c.zoom(area, true).pipe(Effect.timeout(1100), Effect.orElseSucceed(() => null)) : null
    const r = yield* action
    const completed = performance.now()
    if (r.isError) return r
    if (planning && (name === 'focus_window' || name === 'open')) planning.forget()
    const review = { 'tomo/replan': true }
    // The user's answer can supersede the entire plan, including actions that
    // were disallowed before they handed over. Always replan after a lesson.
    if (o.shouldCapture?.() === false || !allowed()) return { ...r, _meta: review }
    const did = r.content[0]?.type === 'text' ? r.content[0].text : ''
    if (d.signal.aborted || c.stopped() || c.paused() || c.pointing()) return text(STOPPED_TEXT, true)
    if (o.expect || first || watch) update('verification', o.expect?.value != null || o.expect?.focus ? 'Checking the field' : 'Checking the result')
    let verdict = o.expect ? yield* timed('verificationMs', verify(c, o.expect, o.scope ?? initial, o.expect.target ? o.timeout_ms ?? 3000 : undefined)) : null
    if (verdict === 'mismatch') trace?.verdict(verdict)
    if (verdict === 'verified' && planning && allowed()) {
      const window = yield* c.foreground()
      const field = yield* c.focused()
      if (allowed()) planning.bind(window, field)
    }
    if (verdict && verdict !== 'verified') update('recovery', verdict === 'mismatch' ? 'Check failed · Replanning' : 'Check inconclusive · Replanning')
    const summary = () => scrubSecrets((o.expect?.target && verdict === 'verified' ? 'Completed. ' : '') + did + (verdict ? ` Local check: ${verdict}.` : ''))
    if (o.expect?.target && verdict !== 'verified')
      return { ...text('Uncertain. ' + summary() + ' Inspect the current state before retrying.', true), _meta: review }
    if (o.screenshot === false && !first && !verdict) return r
    if (verdict === 'verified' && (o.screenshot !== true || secret) && allowed())
      return { ...text(summary()), _meta: { 'tomo/verified': true } }
    let remaining = d.settleMs ?? SETTLE_MS
    if (watch) {
      const start = performance.now()
      const budget = Math.max(0, SETTLE_MS - (d.shield?.leadMs ?? 0))
      const change = yield* timed('verificationMs', stableChange(c, watch, budget))
      if (!allowed()) return { ...r, _meta: review }
      if (change && auto) {
        if (planning && d.canObserve()) {
          const window = yield* c.foreground()
          const field = yield* c.focused()
          if (!d.canObserve()) return { ...r, _meta: review }
          planning.bind(window, field)
        }
        trace?.observation()
        return { ...text(scrubSecrets(`${did} ${change} Review before continuing.`)), _meta: review }
      }
      // An inconclusive check has already spent part of the settle budget.
      remaining = change ? 0 : Math.max(0, remaining - (performance.now() - start))
    }
    // A saved secret could be echoed in an ordinary text field. Text
    // scrubbing cannot remove that value from pixels.
    if (secret || sensitiveEntry) return { ...text(`${summary()} ${withheld}`), _meta: review }
    if (buffered) {
      if (!buffered.request(completed, region))
        return { ...text(summary() + ' No authorized window frame available. Inspect the result before continuing.'), _meta: review }
      // The next normal request receives one revalidated image. Do not
      // journal samples, and do not continue a batch on visual evidence.
      yield* timed('settleMs', ready(c, previous, remaining, o.scope))
      return { ...text(summary() + ' Review the current observation. If unavailable, inspect before continuing.'), _meta: review }
    }
    if (first && before) {
      const last = yield* timed('verificationMs', changedRegion(c, before, first, d.decodeFrame, d.shield))
      if (last && allowed()) {
        const label = o.inspect ? 'Before and after' : 'After'
        return { _meta: review, content: [
          { type: 'text', text: `${summary()} Region changed. Review before continuing. ${label}: ${zoomText(last)}` },
          ...(o.inspect ? [image(first.shot)] : []), image(last.shot)
        ] }
      }
    }
    // Verification and explicit waits have already waited for the UI. Overlap
    // protection with the end of a normal settle, including its fast path.
    const settle = verdict || first || name === 'wait' || name === 'teach_step' ? 0 : remaining
    if (settle > 0) update('waiting', 'Waiting for the app')
    const lead = Math.min(settle, d.shield?.leadMs ?? 0)
    yield* timed('settleMs', ready(c, previous, settle - lead, d.settleMs == null ? o.scope : undefined))
    if (!allowed()) return { ...r, _meta: review }
    if (!verdict || verdict === 'verified') update('verification', 'Checking the screen')
    const s = yield* withShield(d.shield,
      timed('settleMs', Effect.sleep(lead)).pipe(
        Effect.flatMap(() => allowed() ? c.screenshot() : Effect.fail(new ControlError({ message: 'Screen access changed.' }))),
        Effect.timeout(5000),
        Effect.catch((e) => {
          c.forgetShot()
          return Effect.succeed(e instanceof ControlError ? e : new ControlError({ message: 'Capture timed out.' }))
        })
      )
    )
    if (!allowed()) {
      c.forgetShot()
      return { ...r, _meta: review }
    }
    if (verdict === 'verified' && (s instanceof ControlError || !(yield* c.stillVerified(s.window)))) verdict = 'unknown'
    const f = focus && !verdict ? focusText(yield* c.focused().pipe(Effect.timeout(200), Effect.orElseSucceed(() => null))) : ''
    // Either final focus read can outlive screen permission. Discard the
    // captured coordinate frame along with its pixels and focus description.
    if (!allowed()) {
      c.forgetShot()
      return { ...r, _meta: review }
    }
    if (o.expect?.target && verdict !== 'verified')
      return { ...text('Uncertain. ' + summary() + ' Inspect the current state before retrying.', true), _meta: review }
    const note = scrubSecrets(summary() + f)
    if (s instanceof ControlError) update('recovery', 'Screen unavailable · Replanning')
    if (s instanceof ControlError) return { ...text(scrubSecrets(`${note} (No screenshot after it: ${s.message} Call look_at_screen.)`)), _meta: review }
    if (planning && d.canObserve()) {
      const field = yield* c.focused()
      if (!d.canObserve()) {
        planning.forget()
        return { ...r, _meta: review }
      }
      d.observeWindow?.(s.window)
      planning.bind(s.window, field)
    }
    const replan = verdict || first || (auto && watch) || name === 'teach_step' || (before && !sameContext(before, s.window))
    return {
      ...(verdict === 'verified' ? { _meta: { 'tomo/verified': true } } : replan ? { _meta: review } : {}),
      content: [
        { type: 'text', text: note },
        image(s),
        { type: 'text', text: scrubSecrets(`${shotText(s, pointerIn(s), before)} This is now the frame for coordinates.`) }
      ]
    }
  })

  const mod = d.control.platform === 'macos' ? 'cmd' : 'ctrl'
  const look = z.boolean().optional().describe('Omit for automatic feedback. True requests a full screenshot, false skips the image unless a check fails. Only a verified expect permits queued input.')
  const pointerDrawn = d.control.platform !== 'linux'
  const targetDescription = (d.control.controls ? 'an element id from ui_elements or ' : '') + 'x/y pixels in the latest full screenshot'
  const zoomArea = z
    .object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() })
    .describe('Zoom: a region of the latest full screenshot, in its pixels')

  const feedback = {
    screenshot: look,
    expect: expectation.optional(),
    inspect: zoomArea.optional().describe('Review a stable change here with before/after crops in full-frame coordinates. Falls back to a full frame. Ends a batch.')
  }

  const namedFeedback = {
    ...feedback,
    expect: z.union([expectation, liveExpectation]).optional(),
    timeout_ms: z.number().int().min(100).max(5000).optional().describe('Deadline for a named step including its check, default 3000 ms')
  }
  const target = liveTarget.optional().describe('Resolve live in the foreground window. Requires expect. No pixels or element id.')
  const namedDetail = (t: LiveTarget) => scrubSecrets(`${t.process} · ${t.role} “${clip(safeText(t.label), 48)}”`)
  const invalid = (reason: string) => Promise.resolve(text('Skipped without running. ' + reason, true))
  return [
    tool(
      'look_at_screen',
      "Take a screenshot of the screen the user is working on (Tomo's own windows are left out on Windows and macOS). Call this first in any task that involves the screen. Actions return local checks, control changes, regions or full screenshots. Request another look only when you need more context. Coordinates you pass to the computer tools are pixels in the latest full screenshot, from this tool or an action." +
        (pointerDrawn ? ' The mouse pointer is drawn in.' : '') +
        ' To read small text or icons, pass region (a rect in the latest full screenshot\'s pixels): you get that part at up to the screen\'s full resolution. A zoom is only for looking and never changes the frame: keep giving coordinates in the full screenshot (the answer says how its pixels map back).',
      { region: zoomArea.optional() },
      ({ region }) =>
        run(
          'look_at_screen',
          'Look at screen',
          '',
          region
            ? d.control.zoom(region).pipe(Effect.map((z): CallToolResult => ({ content: [image(z.shot), { type: 'text', text: zoomText(z) }] })))
            : d.control
                .screenshot(true)
                .pipe(
                  Effect.tap(s => Effect.gen(function* () {
                    if (d.mode() === 'do' && d.plan && d.canObserve()) {
                      d.observeWindow?.(s.window)
                      d.plan.bind(s.window, yield* d.control.focused())
                    }
                  })),
                  Effect.map((s): CallToolResult => ({ content: [image(s), { type: 'text', text: `${shotText(s, pointerIn(s))} Coordinates you give are pixels in this image.` }] }))
                ),
          { quiet: true, read: true, live: region ? 'Looking closer' : 'Looking at the screen' }
        ),
      { searchHint: 'screenshot see view screen desktop what is on screen computer zoom closer small text' }
    ),

    tool(
      'ui_elements',
      "List the controls (buttons, fields, menu items, tabs, list items, labels) in the active window of the user's computer: id, type, name, centre in screenshot pixels, and state where the app reports it: value=\"…\" (a field's text, a combo box's choice, a slider's value), checked / unchecked / mixed, selected, expanded / collapsed, disabled. Prefer clicking and teaching by element id. Pass name to find specific controls instead of reading the whole list." +
        (d.control.otherWindows ? ' Pass window to read another open window without bringing it to the front.' : ''),
      {
        name: z.string().optional().describe('Only controls whose name contains these words, e.g. "save"'),
        max: z.number().int().min(10).max(300).optional().describe(`Max elements, default ${UI_DEFAULT}`),
        ...(d.control.otherWindows
          ? { window: z.string().optional().describe('Read this window instead of the active one: part of its title, or its app name (as list_windows shows them)') }
          : {})
      },
      (a: { name?: string | undefined; max?: number | undefined; window?: string | undefined }) =>
        run(
          'ui_elements',
          'Read controls',
          a.name ?? '',
          Effect.gen(function* () {
            const { name, max } = a
            const other = d.control.otherWindows ? a.window?.trim() || undefined : undefined
            const limit = max ?? UI_DEFAULT
            // Read more than is shown, so the note below can say how many there are.
            const t = yield* d.control.uiTree(Math.max(limit, UI_SCAN), other, name?.trim() || undefined)
            if (!other && !sensitiveEntry && d.observeWindow && d.mode() === 'do' && d.canObserve()) {
              // The tree can flag a nested modal while foreground reports
              // only the native window. Bind like-for-like native identity.
              const window = t.window.modal ? yield* d.control.foreground() : t.window
              if (!sameContext(window, t.window)) return text('The observed window changed. Inspect it again.', true)
              if (t.elements.some(e => e.sensitive || /password|securetext/i.test(e.type))) d.plan?.forget()
              else d.observeWindow(window)
              d.plan?.bind(window, yield* d.control.focused())
            }
            const elements = sensitiveEntry ? t.elements.map(e => ({ ...e, value: undefined })) : t.elements
            const { lines, total } = formatElements(elements, d.control.rectToImage, { filter: name, max: limit })
            const head = `Window "${t.window.title}" (${t.window.process})${other ? ", which may not be in front: call focus_window before you click in it (centres are where it sits on screen, and other windows may cover it)" : ''}`
            // The host stopped early (time budget or size): what isn't listed may still be there.
            const cut = t.truncated ? 'The list was cut short (time or size limit), so more controls may exist: narrow by name or inspect the screen.' : ''
            if (!lines.length) {
              const none = name ? `${head}: no control named like "${name}"${t.truncated ? ' among those read' : ''}.` : `${head}: no controls found.`
              return text(cut ? `${none} ${cut}` : none)
            }
            trace?.observation()
            const more = total > lines.length ? ` (first ${lines.length} of ${total}${t.truncated ? '+' : ''}; pass name to narrow)` : ''
            return text(`${head}${more}:\n${lines.join('\n')}${cut ? `\n${cut}` : ''}`)
          }),
          { quiet: true, read: true, live: a.name ? 'Finding the control' : 'Reading the controls' }
        ),
      { searchHint: 'accessibility tree buttons controls elements find button by name ui automation' }
    ),

    tool(
      'list_windows',
      'List the open top-level windows on the user\'s computer (title and app).',
      {},
      () =>
        run(
          'list_windows',
          'List windows',
          '',
          d.control.windows().pipe(Effect.map((ws) => {
            if (ws.length) trace?.observation()
            return text(ws.map((w) => `"${w.title}" — ${w.process}${w.minimized ? ' (minimized)' : ''}`).join('\n') || 'No windows.')
          })),
          { quiet: true, read: true, live: 'Listing the windows' }
        ),
      { annotations: { readOnlyHint: true }, searchHint: 'open windows apps running programs taskbar switch' }
    ),

    tool(
      'find_files',
      "Search the user's files and folders with the system search index (Windows Search or Spotlight; a scan of the home folder on Linux). Give at least one of name / contains / extensions. Name the results that matter in your reply.",
      {
        name: z.string().optional().describe('Words in the file or folder name'),
        contains: z.string().optional().describe('Words inside the document'),
        extensions: z.array(z.string()).optional().describe('e.g. ["pdf","docx"]'),
        kind: z.enum(['file', 'folder', 'any']).optional(),
        modified_within_days: z.number().optional(),
        limit: z.number().int().min(1).max(60).optional()
      },
      (a) =>
        run(
          'find_files',
          'Search files',
          [a.name, a.contains && `“${a.contains}”`, a.extensions?.join(', ')].filter(Boolean).join(' · '),
          Effect.gen(function* () {
            const hits = yield* d.control.search({
              name: a.name,
              contains: a.contains,
              extensions: a.extensions,
              kind: a.kind,
              modifiedWithinDays: a.modified_within_days,
              limit: a.limit ?? 25
            })
            if (!hits.length) return text(hits.partial ? `Search incomplete: ${hits.partial} Narrow your search.` : 'No matches in the search index.')
            trace?.observation()
            return text(
              (hits.partial ? `Search incomplete: ${hits.partial} Narrow your search.\n` : '') + hits.map((h, i) => `${i + 1}. ${h.name} (${h.kind}) — ${h.path}${h.modified ? ` — modified ${h.modified.slice(0, 10)}` : ''}`).join('\n')
            )
          }),
          { read: true }
        ),
      { annotations: { readOnlyHint: true }, searchHint: 'find search locate files folders documents recent pdf spotlight windows search' }
    ),

    tool(
      'reveal_file',
      'Show a file or folder selected in the system file manager (Explorer or Finder).',
      { path: z.string() },
      ({ path }) => run('reveal_file', 'Reveal', path, d.control.reveal(path).pipe(Effect.as(text('Revealed.')))),
      { searchHint: 'show in folder explorer finder reveal file location' }
    ),

    tool(
      'click',
      `Click in the active app on the user's computer. Give ${targetDescription}.${d.control.controls ? ' A named target with expect.target can wait for a control to appear or change state.' : ' A verified control is required. Ask the user to click when unavailable.'} Double or triple click to select text. Modifiers are held during the click (${d.control.platform === 'macos' ? 'cmd+click adds to a selection' : 'ctrl+click adds to a selection, shift+click extends it'}). Answers with a screenshot taken just after.`,
      {
        element: z.number().int().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        button: z.enum(['left', 'right', 'middle']).optional(),
        double: z.boolean().optional(),
        triple: z.boolean().optional(),
        modifiers: z.array(z.enum(['ctrl', 'shift', 'alt', 'cmd'])).optional().describe(d.control.platform === 'macos' ? 'cmd is Command' : 'ctrl, shift or alt'),
        target, ...namedFeedback
      },
      (a, request) => {
        if (a.target) {
          const e: Expectation | undefined = a.expect
          if (!d.control.controls || a.element != null || a.x != null || a.y != null || a.double || a.triple ||
              a.modifiers?.length || (a.button && a.button !== 'left') || !e?.target || !exact(e.target.process, a.target.process))
            return invalid('A named click needs a single left click and expect.target in the same app.')
          const same = sameTarget(a.target, e.target)
          const goal = same && (e.checked != null || e.selected != null || e.expanded != null) ? e : undefined
          if (same && !goal) return invalid('Specify a state change or a different control that will appear.')
          const o: Feedback = { ...a, expect: e }
          const resolve = resolveInput(d.control, a.target, w => { o.scope = w }, same ? undefined : e.target)
          return run('click', 'Click', namedDetail(a.target), d.control.invoke(resolve, goal).pipe(
            Effect.map(how => text(how === 'already set' ? 'Already in the requested state. No click sent.' : `Done (${how}).`))
          ), { acting: true, request, feedback: o })
        }
        if ((a.expect && 'target' in a.expect) || a.timeout_ms != null) return invalid('Give a live target for a named click.')
        const mods = [...new Set(a.modifiers ?? [])]
        const kind = a.triple ? 'Triple-click' : a.double ? 'Double-click' : a.button === 'right' ? 'Right-click' : 'Click'
        return run(
          'click',
          mods.length ? `${mods.map((m) => m[0]!.toUpperCase() + m.slice(1)).join('+')}+${kind.toLowerCase()}` : kind,
          targetText(a),
          Effect.gen(function* () {
            const button = a.button ?? 'left'
            const count = a.triple ? 3 : a.double ? 2 : 1
            let did = 'Clicked.'
            if (a.element != null) {
              if (button === 'left' && count === 1 && !mods.length) {
                const e: Expectation | undefined = a.expect
                const goal = e?.element === a.element && (e.checked != null || e.expanded != null || e.selected != null) ? e : undefined
                const how = yield* d.control.invoke(a.element, goal)
                if (how === 'already set') trace?.skip('alreadySet')
                did = how === 'already set' ? 'Already in the requested state. No click sent.' : `Done (${how}).`
              } else {
                const c = centre(yield* d.control.elementRect(a.element))
                yield* d.control.click(c.x, c.y, button, count, mods)
              }
            } else {
              if (a.x == null || a.y == null) return text('Give an element id or x and y.', true)
              const p = yield* d.control.toScreen(a.x, a.y)
              yield* d.control.click(p.x, p.y, button, count, mods)
            }
            return text(did)
          }),
          { acting: true, request, feedback: a }
        )
      },
      { searchHint: 'click press button mouse double-click triple-click right-click ctrl-click shift-click desktop app' }
    ),

    tool(
      'move_mouse',
      `Move the mouse pointer without clicking to show a tooltip or reveal controls on hover. Give ${targetDescription}.`,
      { element: z.number().int().optional(), x: z.number().optional(), y: z.number().optional(), ...feedback },
      (a) =>
        run(
          'move_mouse',
          'Hover',
          targetText(a),
          Effect.gen(function* () {
            let p: { x: number; y: number }
            if (a.element != null) p = centre(yield* d.control.elementRect(a.element))
            else {
              if (a.x == null || a.y == null) return text('Give an element id or x and y.', true)
              p = yield* d.control.toScreen(a.x, a.y)
            }
            yield* d.control.move(p.x, p.y)
            return text('Moved the pointer.')
          }),
          { acting: true, feedback: a }
        ),
      { searchHint: 'hover mouse over move pointer tooltip hover menu mouseover' }
    ),

    tool(
      'type_text',
      "Type text in the active app. A named target fills an empty field and requires expect.value equal to text, without submit. Without element or target, text is typed at the cursor of the focused field (added to what's there). With an element id of a text field, the field's text is replaced; other elements get it typed at their cursor. Set submit to press Enter afterwards. Where a saved secret goes (a password, a key), write its placeholder {{secret:name}}: the real value is typed. Answers with a screenshot taken just after and, where it can be read, the control that has focus.",
      { text: z.string(), element: z.number().int().optional(), submit: z.boolean().optional(), target, ...namedFeedback },
      (a, request) => {
        if (a.target) {
          const e: Expectation | undefined = a.expect
          if (!d.control.controls || a.element != null || a.submit || !a.text || a.text.length > 80 || /[\r\n\t]/.test(a.text) ||
              a.text.endsWith('…') || hasSecretRef(a.text) || e?.value !== a.text || e.element || e.focus || e.window ||
              (e.target && !sameTarget(e.target, a.target)) || e.checked != null || e.selected != null || e.expanded != null)
            return invalid('Use a named field with expect.value equal to the exact short non-sensitive text. Submit separately.')
          const o: Feedback = { ...a, expect: { target: a.target, value: a.text } }
          const resolve = resolveInput(d.control, a.target, w => { o.scope = w })
          return run('type_text', 'Type', namedDetail(a.target), d.control.setValue(resolve, a.text, true).pipe(
            Effect.map(how => text(how === 'already set' ? 'Already set. No typing needed.' : 'Filled the field.'))
          ), { acting: true, request, feedback: o })
        }
        if ((a.expect && 'target' in a.expect) || a.timeout_ms != null) return invalid('Give a live target for a named field.')
        // {{secret:name}} becomes the saved value only here: the step line and overlay omit the value.
        const typed = withSecrets(a.text)
        if ('error' in typed) return Promise.resolve(text(typed.error, true))
        const value = typed.text
        return run(
          'type_text',
          'Type',
          a.element != null ? `element ${a.element}` : 'Focused field',
          Effect.gen(function* () {
            if (hasSecretRef(a.text)) {
              sensitiveEntry = true
              d.protectEntry?.()
            }
            let how = 'typed'
            // Only an explicit full-value goal on this target makes text
            // entry idempotent. Unqualified repeats can be intentional.
            const goal = a.expect?.value === value && a.expect.element === a.element
            if (a.element != null) {
              const window = a.submit ? yield* d.control.foreground() : null
              how = yield* d.control.setValue(a.element, value, goal)
              // A value set through UI Automation doesn't move focus: put it in the field before Enter.
              if (a.submit && how === 'set') {
                const c = centre(yield* d.control.elementRect(a.element))
                yield* d.control.click(c.x, c.y, 'left', 1)
              }
              if (window && how !== 'already set') yield* d.control.submitField(a.element, window, goal ? value : undefined)
            } else how = yield* d.control.type(value, a.submit, goal ? a.expect?.focus : undefined)
            if (how === 'already set') trace?.skip('alreadySet')
            if (how === 'already set') return a.submit
              ? text('The field already has the requested text. Enter was not pressed. Check whether the form was already submitted before continuing.', true)
              : text('The field already has the requested text. No typing needed.')
            const did = how === 'set' || how === 'replaced' ? "Replaced the field's text" : 'Typed'
            return text(a.submit ? `${did} and pressed Enter.` : `${did}.`)
          }),
          { acting: true, request, feedback: a, live: 'Typing' }
        )
      },
      { searchHint: 'type text keyboard enter write into field input desktop app' }
    ),

    tool(
      'press_keys',
      `Press a key or chord in the active app, e.g. "enter", "${mod}+s", "${d.control.platform === 'macos' ? 'cmd+tab' : 'alt+tab'}", "${mod}+/", "${mod}+plus". ${KEY_NAMES[d.control.platform]}`,
      { combo: z.string(), ...feedback },
      (a, request) =>
        run(
          'press_keys',
          'Press',
          a.combo,
          d.control.keys(a.combo).pipe(Effect.as(text('Pressed.'))),
          { acting: true, request, feedback: a }
        ),
      { searchHint: 'keyboard shortcut hotkey press key chord ctrl alt escape' }
    ),

    tool(
      'scroll',
      'Scroll at a point in the latest full screenshot. Positive amount scrolls down / right.',
      { x: z.number(), y: z.number(), amount: z.number().describe('Notches, e.g. 3 or -5'), horizontal: z.boolean().optional(), ...feedback },
      (a) =>
        run(
          'scroll',
          'Scroll',
          `${a.horizontal ? (a.amount > 0 ? 'right' : 'left') : a.amount > 0 ? 'down' : 'up'} ${Math.abs(a.amount)}`,
          Effect.gen(function* () {
            const p = yield* d.control.toScreen(a.x, a.y)
            yield* d.control.scroll(p.x, p.y, a.horizontal ? 0 : a.amount, a.horizontal ? a.amount : 0)
            return text('Scrolled.')
          }),
          { acting: true, feedback: a }
        ),
      { searchHint: 'scroll down up mouse wheel page desktop app' }
    ),

    tool(
      'pointer_path',
      'Draw a continuous left-button path in the latest full screenshot. Give 2–64 points per stroke and 80–2000 ms. A stroke can return to its starting point. Group strokes only if the platform can verify the drawing surface and selected drawing tool. Maximum 4 strokes, 128 points and 4000 ms total. Ends the batch. Inspect the result before continuing.',
      pathInput,
      async (a) => {
        const progress = { attempted: 0, completed: 0 }
        const count = a.paths.length
        const r = await run(
          'pointer_path', 'Draw', count === 1 ? 'One stroke' : `${count} strokes`,
          d.control.pointerPath(a, AbortSignal.any([d.signal, d.inputSignal()]), progress).pipe(
            Effect.as(text('Pointer path finished. Check the result before continuing.'))
          ),
          { acting: true, feedback: { paths: a.paths }, detail: () => `${progress.completed} of ${count} strokes completed` }
        )
        if (r.isError && progress.attempted) {
          const partial = progress.attempted > progress.completed ? ' The last attempted stroke may be partial.' : ''
          r.content.push({ type: 'text', text: `${progress.completed} of ${count} strokes completed, ${progress.attempted} attempted.${partial} Inspect the surface before continuing. Do not repeat the group.` })
        }
        return { ...r, _meta: { ...r._meta, 'tomo/replan': true } }
      },
      { searchHint: 'draw freehand stroke curved selection continuous mouse pointer drag path canvas' }
    ),

    tool(
      'drag',
      'Drag with the left button between two points in the latest full screenshot.',
      { from_x: z.number(), from_y: z.number(), to_x: z.number(), to_y: z.number(), ...feedback },
      (a) =>
        run(
          'drag',
          'Drag',
          '',
          Effect.gen(function* () {
            const p1 = yield* d.control.toScreen(a.from_x, a.from_y)
            const p2 = yield* d.control.toScreen(a.to_x, a.to_y)
            yield* d.control.drag(p1.x, p1.y, p2.x, p2.y, AbortSignal.any([d.signal, d.inputSignal()]))
            return text('Dragged.')
          }),
          { acting: true, feedback: a }
        ),
      { searchHint: 'drag drop move slider mouse desktop' }
    ),

    tool(
      'open',
      'Open an app by name, a URL, a file or folder path, or a settings URI on the user\'s computer.',
      { target: z.string().trim().min(1), ...feedback },
      (a) =>
        run('open', 'Open', a.target, d.control.open(a.target).pipe(Effect.as(text('Opened.'))), { acting: true, feedback: a }),
      { searchHint: 'open launch start app program file folder url settings page' }
    ),

    tool(
      'focus_window',
      'Bring an open window to the front by part of its title or its app name.',
      { title: z.string().trim().min(1), ...namedFeedback },
      (a) => {
        const o: Feedback = { ...a }
        if (o.expect?.target && (!d.control.controls || !exact(a.title, o.expect.target.window ?? o.expect.target.process)))
          return invalid('Use the exact destination title or process from expect.target.')
        if (!o.expect?.target && a.timeout_ms != null) return invalid('Specify expect.target for a named switch.')
        return run(
          'focus_window',
          'Switch to',
          a.title,
          (o.expect?.target ? switchTarget(d.control, a.title, o.expect.target) : d.control.focusWindow(a.title)).pipe(Effect.map((w) => {
            o.scope = w
            return text(`Now in "${w.title}" (${w.process}).`)
          })),
          { acting: true, feedback: o }
        )
      },
      { searchHint: 'switch to window bring to front focus activate app' }
    ),

    tool(
      'wait',
      'Wait for something on the user\'s computer to load.',
      { seconds: z.number().min(0.2).max(10), screenshot: look },
      ({ seconds, screenshot }) => run('wait', 'Wait', `${seconds}s`, Effect.sleep(`${seconds} seconds`).pipe(Effect.as(text('Waited.'))), { quiet: true, read: true, live: 'Waiting for the app', feedback: { screenshot } }),
      { searchHint: 'wait pause sleep let it load' }
    ),

    tool(
      'teach_step',
      `Show-me mode: give one instruction and wait for the user to click the target, press Done, “Can’t find it” or “Do it for me”, or reply. For keyboard shortcuts omit the target entirely. For a highlight use ${targetDescription}. Aim at the center of the control.`,
      {
        instruction: z.string().trim().min(1).describe('One short action, e.g. "Click Display" or "Press Alt+Tab to switch windows"'),
        step: z.number().int().min(1),
        total: z.number().int().min(1),
        element: z.number().int().optional(),
        x: z.number().optional().describe('Center of the control, screenshot pixels'),
        y: z.number().optional().describe('Center of the control, screenshot pixels'),
        width: z.number().positive().optional().describe('Approximate control size, used only if no control is found at x,y'),
        height: z.number().positive().optional()
      },
      (a) => {
        let after = ''
        let capture = false
        return run(
          'teach_step',
          `Step ${a.step} of ${a.total}`,
          a.instruction,
          Effect.gen(function* () {
            d.setActing(false)
            const target =
              a.element != null
                ? { rect: yield* d.control.elementRect(a.element), snapped: true }
                : a.x != null && a.y != null
                  ? yield* pointTarget(a.x, a.y, a.width, a.height)
                  : a.x == null && a.y == null && a.width == null && a.height == null
                    ? { rect: null, snapped: false }
                    : null
            if (!target) return text('Give both x and y, an element id, or omit all target fields for a keyboard step.', true)
            const { rect } = target
            // The user may have brought the chat forward to finish the previous step.
            yield* Effect.ignore(d.control.restoreFocus())
            // They can switch modes during a slow control lookup or focus change.
            if (d.mode() !== 'teach') return text(DO_MODE, true)
            const element = a.element
            // The spotlight follows a control it knows (an element id, or a snapped control of
            // about the same size found again at its middle); a bare pixel box stays put.
            const near = (n: number, m: number) => Math.abs(n - m) <= Math.max(4, m / 4)
            const reread =
              element != null
                ? () => d.control.elementRect(element)
                : target.snapped && rect
                  ? (last: ScreenRect) =>
                      d.control
                        .elementAt(Math.round(last.x + last.width / 2), Math.round(last.y + last.height / 2))
                        .pipe(Effect.map((r) => (r && near(r.width, rect.width) && near(r.height, rect.height) ? r : null)))
                  : null
            const waiting = d.interaction.teach(d.owner, { rect, instruction: a.instruction, step: a.step, total: a.total })
            const outcome = yield* reread && rect ? Effect.raceFirst(waiting, follow(reread, rect)) : waiting
            d.control.answered()
            yield* d.interaction.clearTeach()
            capture = outcome.kind !== 'stopped' && (outcome.kind !== 'said' || d.mode() === 'do')
            switch (outcome.kind) {
              case 'done':
                return text('The user did it. Look at the screen before the next step.')
              case 'clicked':
                return text('The user clicked the highlighted control. Look at the screen before the next step.')
              case 'cant_find':
                after = "Couldn't find it"
                return text(
                  "The user pressed \"Can't find it\": they don't see that control. Look at the screen again, then point to it more precisely (say where it is) or show another way to get there (a menu, a search box, a shortcut)."
                )
              case 'hand_over':
                after = 'Handed over'
                // The mode note would repeat this.
                told = 'do'
                return text('The user pressed "Do it for me": the mode is do from now on. Check what is already done and complete only the remaining work yourself. Do not restart the lesson.')
              case 'said':
                after = `You said “${outcome.text}”`
                return text(`The user said: "${outcome.text}"`)
              default:
                return text('The user stopped the lesson.')
            }
          }),
          { feedback: { shouldCapture: () => capture }, detail: () => (after ? `${a.instruction} · ${after}` : a.instruction) }
        )
      },
      { searchHint: 'show me teach guide highlight spotlight step tutorial how to' }
    ),

    tool(
      'clear_highlight',
      'Remove any on-screen highlight.',
      {},
      () => run('clear_highlight', 'Clear', '', d.interaction.clearTeach().pipe(Effect.as(text('Cleared.'))), { quiet: true, read: true, live: false }),
      { searchHint: 'clear remove highlight spotlight' }
    ),

    tool(
      'ask_approval',
      'Ask for a separate user decision. This cannot authorize a desktop submission. Verified submissions show their own approval automatically.',
      {
        action: z.string().describe('One plain sentence, e.g. "Delete 3 files from Downloads"'),
        detail: z.string().describe('The exact target: file names, recipient, command')
      },
      (a) => {
        let denied = false
        return run(
          'ask_approval',
          'Approval',
          a.action,
          Effect.gen(function* () {
            d.setActing(false)
            const ok = yield* d.interaction.requestApproval(d.owner, a.action, a.detail).pipe(Effect.ensuring(Effect.sync(() => d.control.answered())))
            denied = !ok
            return ok ? text('Approved. Go ahead.') : { ...text("Denied. Don't do it; ask what they'd like instead."), _meta: { 'tomo/replan': true } }
          }),
          { outcome: () => (denied ? 'denied' : null) }
        )
      },
      { searchHint: 'approve confirm permission ask before delete send buy install' }
    ),

    tool(
      'remember',
      'Save a lasting preference or fact about the user to their memory.',
      { fact: z.string() },
      ({ fact }) =>
        run(
          'remember',
          'Remember',
          fact,
          Effect.tryPromise({
            try: () => d.remember(fact),
            catch: (e) => new ControlError({ message: `Couldn't save that: ${e instanceof Error ? e.message : String(e)}` })
          }).pipe(Effect.as(text('Saved.')))
        ),
      { searchHint: 'remember save preference fact memory about the user' }
    )
  ]
}

export const makeServer = (d: ToolDeps) => createSdkMcpServer({ name: SERVER, preload: d.preload, version: '0.1.0', tools: toolDefs(d) })
