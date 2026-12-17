// Each reply gets its own tool module. The chat and overlay share its approvals and lesson steps.
import { Context, Effect, Layer } from 'effect'
import { APPROVE_ARM_MS, type ComputerDoing } from '@shared/computer'
import { type Step, stepText } from '@shared/steps'
import type { RunContext, ToolModule } from '../agent/module'
import { replyActivity } from './activity'
import { makeControl } from './control'
import { makeDirectRevision } from './direct'
import { type ApprovalKind, type Deputy, makeInteraction, type Owner, type TeachOutcome, type TeachTarget, type Waiting } from './interaction'
import type { Platform, WindowInfo } from './platform/types'
import { callDetail, DEFAULT_ACCESS, decide as decideAccess } from '../agent/rules'
import { makePolicy, builtinStep, BUILTIN_TOOLS, type PolicyDecision } from './policy'
import type { Activity, OverlayPort } from './port'
import { directInstructions, instructions } from './prompt'
import { MAX_TASK_READS, MAX_TASK_TOOLS, SERVER, STOPPED_TEXT, makeServer, type Mode } from './tools'

export { supported, makePlatform } from './platform'
export { noOverlay, type Activity, type OverlayAnswer, type OverlayPort } from './port'
export { builtinStep, isReadOnlyCommand, BUILTIN_TOOLS } from './policy'
export { modeTag, teachAnswer } from './prompt'
export { decideMode, handsOver } from './intent'
export { MAX_TASK_READS, MAX_TASK_TOOLS, STOPPED_TEXT, type Mode } from './tools'
export type { Waiting } from './interaction'
export type { Platform } from './platform/types'

export { computerEffort as effortFor } from '@shared/models'

export interface ModuleOptions {
  /** A single Core attempt. Use a unique messageId and a fixed intervention signal per revision. */
  readonly direct?: { readonly revision: number; readonly window?: WindowInfo; matchesCorrection?(label: string): boolean }
  /** A correction invalidates pending input even if the model consumes it in another result. */
  readonly intervention?: () => AbortSignal
  readonly mode: () => Mode
  readonly setMode?: (mode: Mode) => void
  readonly stop?: () => void
  /** The reply's bot's rules for a call (agent/rules.ts); Tomo's defaults if not given. */
  readonly decide?: (name: string, input: Record<string, unknown>) => PolicyDecision
}

const defaultDecide = (name: string, input: Record<string, unknown>) => decideAccess(DEFAULT_ACCESS, name, input)

export interface DesktopPriority {
  /** Reserve before consent or planning. Only the matching session can release its place. */
  reserveDesktop(sessionId: string, stop: () => void): string | null
  releaseDesktop(sessionId: string): void
  releaseUncertain(): boolean
  retryRelease(): Promise<boolean>
}

export interface ComputerUseApi extends DesktopPriority {
  readonly supported: boolean
  /** The mode can change on any tool call. The global Stop shortcut invokes each active reply's stop. */
  readonly module: (ctx: RunContext, opts: ModuleOptions) => ToolModule
  /** Queue behind other replies' approvals. With a kind, the deputy can answer before the user sees the card. */
  readonly ask: (owner: Owner, title: string, detail: string, kind?: ApprovalKind) => Effect.Effect<boolean>
  readonly setDeputy: (deputy: Deputy | null) => void
  /** Called with the activity of each computer reply, live (null once it ends); returns a function that stops listening. */
  readonly onDoing: (listener: (e: { sessionId: string; messageId: string; doing: ComputerDoing | null }) => void) => () => void
  /** Cuts off input in progress and releases every wait. Input stays off until `userTurn`. The Stop shortcut runs it. */
  readonly stop: Effect.Effect<void>
  /** The chat's Stop for reply `messageId`: `stop`, unless another reply has the computer, which it leaves alone. */
  readonly stopReply: (messageId: string) => Effect.Effect<void>
  /** Reset the input gate, pointer and screenshot on a new reply or steering message. Remember the active app. */
  readonly userTurn: Effect.Effect<void>
  readonly stopShortcut: () => boolean
  readonly teachWait: ReturnType<typeof makeInteraction>['teachWait']
  readonly modeChanged: (messageId: string, mode: Mode) => void
  readonly waiting: () => Waiting
  readonly subscribe: (listener: (waiting: Waiting) => void) => () => void
  /** Answers the approval `id`; an id that is no longer waiting is ignored. */
  readonly approve: (id: string, approved: boolean) => Effect.Effect<void>
  /** Ends the Show-me step `id`: done (the default), or what the user typed instead. */
  readonly teachDone: (id: string, outcome?: Exclude<TeachOutcome, { kind: 'stopped' }>) => Effect.Effect<void>
  /** Point takes over input. Ignore its clicks, including the final click detected after it closes. */
  readonly pointing: (on: boolean) => void
  /** Only one owner may capture a demonstration. Physical clicks must never be confused with bot input. */
  readonly demonstrate: (onStop: () => void) => (() => void) | null
}

export interface ComputerUseOptions {
  readonly platform: Platform | null
  readonly overlay: OverlayPort
  readonly remember: (fact: string, ctx: RunContext) => Promise<void>
  /** How long an action gets to show its effect before the screenshot after it (tests shorten it). */
  readonly settleMs?: number
  /** Simulated desktops can supply decoded fixtures outside Electron. */
  readonly decodeFrame?: typeof import('./visual').decodeFrame
  /** How long content protection gets to reach the screen before a screenshot is taken (tests shorten it). */
  readonly protectMs?: number
}

/** Allow the compositor a frame to hide protected windows, overlapping the action's settle time. */
export const PROTECT_MS = 80

const NOTCH_MAX = 60

/** Show-me steps a click on the control completes ("Click Display", "Turn on Night light"); not "Type…" or "Drag…". */
export const CLICK_STEP = /^(?![\s\S]*\b(?:twice|double|triple|right[- ]click|secondary|ctrl|shift|alt|cmd|command|option|control[- ]click|drag|hold|then)\b)\s*(click|tap|select|choose|pick|open|toggle|turn (on|off)|switch (on|off)|check|uncheck|tick|untick|expand)\b/i
export const CLICK_POLL_MS = 40
/** After a click inside the spotlight, the app gets this long to react before the step counts as done. */
export const CLICK_SETTLE_MS = 600
/** A click this close outside the control (input pixels) still counts: the spotlight's own padding. */
const CLICK_SLOP = 6
/** After Point ends, presses this recent are still Point's (the poll may read the finishing click late). */
export const POINT_GRACE_MS = 400

const make = (o: ComputerUseOptions): ComputerUseApi => {
  const overlay = o.overlay
  // Protect only during captures. Longer protection also hides Tomo from the user's screen shares.
  let shooting = 0
  let shielded: Promise<void> = Promise.resolve()
  const protectMs = o.protectMs ?? PROTECT_MS
  // Concurrent captures share protection until the last one releases it.
  const shield = (): (() => void) => {
    if (shooting++ === 0) {
      overlay.protect(true)
      shielded = protectMs > 0 ? new Promise((r) => setTimeout(r, protectMs)) : Promise.resolve()
    }
    let held = true
    return () => {
      if (!held) return
      held = false
      if (--shooting === 0) overlay.protect(false)
    }
  }
  const p = o.platform
  const control = p ? makeControl(p, async (signal, shoot) => {
    const letGo = shield()
    try {
      await shielded
      signal.throwIfAborted()
      return await shoot()
    } finally {
      letGo()
    }
  }) : null
  let acting: Owner | null = null
  let spot: TeachTarget | null = null
  let live = 0
  // The first reply to use the computer owns input, approvals and Stop until it ends.
  let holder: Owner | null = null
  const busy = 'The computer is in use by another chat right now. Try again when it has finished or after stopping it.'
  const uncertain = 'Desktop release could not be confirmed. Check held keys and buttons, then retry release before starting another task.'
  // Priority spans the whole task, including the gaps between native input owners.
  let priority: { sessionId: string; stop: () => void; done: ReturnType<typeof Promise.withResolvers<void>> } | undefined
  let recovering = false
  const reserveDesktop = (sessionId: string, stop: () => void) => {
    if (!control) return 'Computer use is unavailable on this desktop.'
    if (control.releaseUncertain() || recovering) return uncertain
    if (priority || holder || demonstration || pointing || interaction.current()) return busy
    priority = { sessionId, stop, done: Promise.withResolvers<void>() }
    return null
  }
  const releaseDesktop = (sessionId: string) => {
    if (priority?.sessionId !== sessionId) return
    priority.done.resolve()
    priority = undefined
  }
  const retryRelease = async () => {
    if (!control || holder || priority || recovering || pointing || demonstration) return false
    if (!control.releaseUncertain()) return true
    recovering = true
    try {
      control.cancel()
      return await control.idle()
    } finally {
      recovering = false
    }
  }
  /** Who held the computer when it was last stopped; a later holder's input is allowed again. */
  let stoppedWith: Owner | null = null
  // The input holder has priority over a different reply still planning.
  const statuses = new Map<Owner, ComputerDoing>()
  const stops = new Set<() => void>()
  const owners = new Map<string, Owner>()
  const revoked = new Set<string>()
  const directStops = new Map<Owner, AbortController>()
  // Admission retains the original mark object through corrections only.
  const pointIds = new WeakMap<WindowInfo, string>()
  const switches = new Map<string, () => void>()
  const modeSetters = new Map<string, (mode: Mode) => void>()
  const doingListeners = new Set<(e: { sessionId: string; messageId: string; doing: ComputerDoing | null }) => void>()
  /** When the approval waiting now was asked; Approve from the notch only counts once it has armed. */
  let approvalAt = { id: '', at: 0 }
  const activity = (): Activity | null => {
    if (live === 0) return null
    const w = interaction.current()
    if (w?.kind === 'approval') return { text: 'Needs your OK', waiting: true, approval: { id: w.id, title: w.title, detail: w.detail } }
    if (w?.kind === 'teach') return { text: `Your turn · ${stepText({ label: `Step ${w.step} of ${w.total}`, detail: w.instruction }, NOTCH_MAX)}`, waiting: true }
    const doing = holder ? statuses.get(holder) : statuses.values().next().value
    return doing ? { text: doing.label, waiting: false } : null
  }
  const publish = (owner: Owner, doing: ComputerDoing | null) => {
    const prev = statuses.get(owner)
    if (doing) {
      if (prev?.label === doing.label && prev.phase === doing.phase) return
      statuses.set(owner, doing)
    } else if (!statuses.delete(owner)) return
    draw()
    for (const f of doingListeners) f({ ...owner, doing })
  }
  const draw = () => overlay.show(acting !== null, spot, activity())
  const interaction = makeInteraction({
    spotlight: (t) => {
      spot = t
      draw()
    },
    notActing: () => {
      acting = null
      draw()
    }
  })
  let deputy: Deputy | null = null
  // Forward the deputy's reason to the user when it defers.
  const approval = (owner: Owner, title: string, detail: string, kind?: ApprovalKind) =>
    Effect.gen(function* () {
      const d = deputy
      let shown = detail
      if (d && kind) {
        const answer = yield* Effect.tryPromise((signal) => d({ owner, title, detail, kind }, signal)).pipe(Effect.orElseSucceed(() => null))
        if (answer?.approved) return true
        if (answer) shown = `${answer.note}\n\n${detail}`.trim()
      }
      // A non-desktop approval must not cover the target or occupy the orb's only card.
      while (priority && priority.sessionId !== owner.sessionId) {
        const released = priority.done.promise
        yield* Effect.promise(() => released)
      }
      // Whatever tool set asked (a command, a browser step, a request between bots): the user
      // moved the mouse to answer, which isn't taking over.
      return yield* interaction.requestApproval(owner, title, shown).pipe(Effect.ensuring(Effect.sync(() => { if (holder?.messageId === owner.messageId) control?.answered() })))
    })
  // The overlay answers a wait by its id, through the same calls as the chat's card, so both stay in step.
  overlay.onAnswer((a) => {
    if (a.kind === 'approve' || a.kind === 'deny') {
      if (a.kind === 'approve' && (approvalAt.id !== a.id || Date.now() - approvalAt.at < APPROVE_ARM_MS)) return
      void Effect.runFork(interaction.resolveApproval(a.id, a.kind === 'approve'))
      return
    }
    const w = interaction.teachWait()
    if (w?.id !== a.id) return
    // Claim the wait synchronously. A double press (Done followed by Do it for me)
    // must never switch modes once another answer has already won.
    if (Effect.runSync(interaction.resolveTeach({ kind: a.kind }, a.id)) && a.kind === 'hand_over')
      modeSetters.get(w.messageId)?.('do')
  })
  interaction.subscribe((w) => {
    if (w?.kind === 'approval' && w.id !== approvalAt.id) approvalAt = { id: w.id, at: Date.now() }
    watchClicks()
    draw()
  })

  // Poll for clicks on the highlighted control, excluding the overlay's own buttons.
  let clicks: { id: string; timer: ReturnType<typeof setInterval> } | null = null
  let pointing = false
  let demonstration: (() => void) | null = null
  let pointEndedAt = 0
  const pointsNow = () => !!demonstration || pointing || Date.now() - pointEndedAt < POINT_GRACE_MS
  const unwatchClicks = () => {
    if (clicks) clearInterval(clicks.timer)
    clicks = null
  }
  const watchClicks = () => {
    const t = interaction.current()?.kind === 'teach' ? interaction.teachTarget() : null
    const id = t?.id && t.rect && p?.pressed && CLICK_STEP.test(t.instruction) ? t.id : null
    if (id === (clicks?.id ?? null)) return
    unwatchClicks()
    if (!id || !p?.pressed) return
    // A button already down when the step appears, or held while moving from
    // the overlay into the target, is not a new press inside the spotlight.
    let wasDown = true
    let pressedInside = false
    let busy = false
    const timer = setInterval(() => {
      if (busy) return
      busy = true
      void (async () => {
        const c = await p.pressed!()
        const fresh = !wasDown
        wasDown = !!c
        const r = interaction.teachTarget()
        if (r?.id !== id || !r.rect || clicks?.timer !== timer) return
        if (overlay.pointerOnControl?.() || pointsNow()) {
          pressedInside = false
          return
        }
        // A press is not a click until released. Discard a drag out of the
        // target, even if the pointer later moves back in while held.
        if (c) {
          pressedInside = (fresh || pressedInside) &&
            c.x >= r.rect.x - CLICK_SLOP && c.x < r.rect.x + r.rect.width + CLICK_SLOP &&
            c.y >= r.rect.y - CLICK_SLOP && c.y < r.rect.y + r.rect.height + CLICK_SLOP
          return
        }
        if (!pressedInside) return
        unwatchClicks()
        setTimeout(() => void Effect.runFork(interaction.resolveTeach({ kind: 'clicked' }, id)), CLICK_SETTLE_MS)
      })()
        .catch(() => { pressedInside = false; wasDown = true })
        .finally(() => (busy = false))
    }, CLICK_POLL_MS)
    timer.unref?.()
    clicks = { id, timer }
  }

  const userTurn = Effect.suspend(() => {
    if (!control || recovering || control.releaseUncertain()) return Effect.void
    control.resetTakeover()
    control.forgetShot()
    control.resume()
    return control.remember().pipe(Effect.ignore)
  })

  const stop: Effect.Effect<void> = Effect.suspend(() => {
    demonstration?.()
    stoppedWith = holder
    control?.cancel()
    for (const lifetime of directStops.values()) lifetime.abort()
    for (const owner of statuses.keys()) publish(owner, null)
    acting = null
    draw()
    return interaction.cancelAll()
  })

  const stopOne = (messageId: string) => Effect.suspend(() => {
    const owner = owners.get(messageId)
    if (!owner) return Effect.void
    revoked.add(messageId)
    publish(owner, null)
    if (holder === owner) {
      stoppedWith = owner
      control?.cancel()
      acting = null
      draw()
    }
    directStops.get(owner)?.abort()
    return interaction.cancelAll(owner)
  })

  overlay.onStopKey(() => {
    if (priority) return priority.stop()
    void Effect.runFork(stop)
    for (const f of [...stops]) f()
  })

  const module = (ctx: RunContext, opts: ModuleOptions): ToolModule => {
    if (!control || !p) throw new Error('Computer use needs Windows, macOS, or Linux with an X11 display.')
    const owner: Owner = { sessionId: ctx.sessionId, messageId: ctx.messageId }
    const decide = opts.decide ?? defaultDecide
    const lifetime = opts.direct ? new AbortController() : undefined
    const direct = opts.direct && lifetime ? makeDirectRevision(opts.direct.revision,
      AbortSignal.any([ctx.signal, opts.intervention?.() ?? ctx.signal, lifetime.signal]), control, decide, pointIds,
      opts.direct.window, ctx.sessionId, opts.direct.matchesCorrection) : undefined
    const signal = direct?.signal ?? ctx.signal
    if (lifetime) directStops.set(owner, lifetime)
    const trace = ctx.computerTrace
    const unsubscribe = trace && interaction.subscribe(w => trace.userWait(w?.messageId === owner.messageId && w.sessionId === owner.sessionId))
    owners.set(ctx.messageId, owner)
    const canObserve = direct?.canObserve ?? (() => decide('mcp__computer__look_at_screen', {}).verdict === 'allow')
    let input = new AbortController()
    if (!direct) switches.set(ctx.messageId, () => {
      input.abort()
      input = new AbortController()
      if (holder === owner) {
        control.interrupt()
        control.forgetShot()
        acting = null
        draw()
        const w = interaction.current()
        if (w?.kind === 'approval' && w.messageId === owner.messageId) void Effect.runFork(interaction.resolveApproval(w.id, false))
      }
    })
    let ended = false
    let acts = 0
    let reads = 0
    let tripped = false
    /** Whether this reply has had its `userTurn`; one made while another holds the computer waits for its claim. */
    let turned = false
    const turn = () => {
      turned = true
      void Effect.runPromise(userTurn)
    }
    // Standalone direct modules (without the Core controller) also reserve while planning.
    let standalone = false
    const reserveModule = () => {
      if (!direct || priority || ended || signal.aborted) return
      standalone = reserveDesktop(owner.sessionId, () => {
        void Effect.runFork(stopOne(owner.messageId))
        opts.stop?.()
      }) === null
    }
    reserveModule()
    const claim = (): string | null => {
      if (ended || signal.aborted || revoked.has(ctx.messageId)) return STOPPED_TEXT
      if (demonstration) return 'A skill demonstration is recording. Wait for the user to finish before using the computer.'
      if (recovering || control.releaseUncertain()) return uncertain
      reserveModule()
      if (priority && (!direct || priority.sessionId !== owner.sessionId)) return busy
      if (holder === owner) return null
      if (holder) return busy
      holder = owner
      control.bind(() => opts.mode() === 'do' && !ended && !signal.aborted && (!direct || direct.mayAct()),
        canObserve, trace, direct)
      if (!turned) turn()
      else {
        control.resetTakeover()
        // A Stop made for an earlier holder doesn't stop this reply.
        if (control.stopped() && stoppedWith && stoppedWith !== owner) control.resume()
      }
      return null
    }
    const stopReply = opts.stop ?? (() => {})
    const step = (s: Step) => { void ctx.step(s).catch(() => undefined) }
    const progress = replyActivity(
      (doing) => {
        if (!ended && !signal.aborted && !revoked.has(owner.messageId) && !control.stopped()) {
          trace?.activity()
          publish(owner, doing)
        }
      },
      () => holder === owner && control.paused()
    )
    if (!direct && opts.setMode) modeSetters.set(owner.messageId, opts.setMode)
    const setActing = (on: boolean) => {
      if (on) acting = owner
      else if (acting === owner) acting = null
      draw()
    }
    const count = (kind: 'act' | 'read' = 'act') => {
      if (kind === 'read' ? ++reads <= MAX_TASK_READS : ++acts <= MAX_TASK_TOOLS) return true
      if (!tripped) {
        tripped = true
        step({ tool: 'computer_stop', label: kind === 'read' ? `Stopped after ${MAX_TASK_READS} looks` : `Stopped after ${MAX_TASK_TOOLS} steps`, ok: false })
        if (holder === owner) {
          stoppedWith = owner
          control.cancel()
        }
        setActing(false)
        void Effect.runPromise(interaction.cancelAll(owner))
      }
      return false
    }
    let ending: Promise<void> | undefined
    const onAbort = () => { void end() }
    const end = () => {
      if (!ending) {
        const done = Promise.withResolvers<void>()
        ending = done.promise
        void finish().then(done.resolve, done.reject)
      }
      return ending
    }
    const finish = async () => {
      ended = true
      signal.removeEventListener('abort', onAbort)
      lifetime?.abort()
      directStops.delete(owner)
      if (direct) {
        // Release the user's card synchronously, even while a native call drains.
        Effect.runSync(interaction.cancelAll(owner))
        publish(owner, null)
        setActing(false)
      }
      unsubscribe?.()
      trace?.userWait(false)
      if (holder === owner) {
        if (signal.aborted && !control.stopped() && !control.releaseUncertain()) control.interrupt()
        if (direct) await Promise.all([direct.idle(), control.idle()])
        else await control.idle()
        control.releaseTrace()
        holder = null
      }
      publish(owner, null)
      if (standalone) releaseDesktop(owner.sessionId)
      owners.delete(ctx.messageId)
      revoked.delete(ctx.messageId)
      switches.delete(ctx.messageId)
      setActing(false)
      await Effect.runPromise(interaction.cancelAll(owner))
      if (!interaction.teachPending() && spot) {
        spot = null
        draw()
      }
      stops.delete(stopReply)
      modeSetters.delete(owner.messageId)
      if (--live === 0 && !demonstration) overlay.stopKey(false)
      draw()
    }
    if (live++ === 0 && !demonstration) overlay.stopKey(true)
    stops.add(stopReply)
    // The reply's waits resolve as denied or stopped the moment it ends, even before `end` is called.
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    else {
      if (!holder && !priority && !direct) turn()
      progress.show()
    }
    const policy = makePolicy({
      control,
      interaction,
      owner,
      mode: opts.mode,
      ended: () => ended || signal.aborted,
      count,
      claim,
      inputSignal: () => input.signal,
      decide: (name, args) => {
        let rule = decide(name, args)
        if (rule.rule === 'computer.act' && (rule.verdict === 'ask' || direct)) {
          const context = holder === owner ? { window: (control.lastWindow() ?? direct?.observed())?.title, elementName: typeof args.element === 'number' ? control.elementName(args.element) : undefined } : {}
          rule = { ...rule, detail: callDetail(args, name, context) }
        }
        return direct?.withScreenCheck(name, rule) ?? rule
      },
      ask: direct ? (owner, title, detail) => interaction.requestApproval(owner, title, detail, signal, direct.approval) : approval
    })
    return {
      name: SERVER,
      activity: progress.activity,
      instructions: direct ? directInstructions(control, direct.revision) : instructions(control),
      server: makeServer({
        direct,
        intervention: direct ? undefined : opts.intervention,
        trace,
        control,
        interaction,
        owner,
        setActing,
        remember: (fact) => o.remember(fact, ctx),
        step,
        doing: progress.doing,
        mode: opts.mode,
        canObserve,
        inputSignal: () => input.signal,
        preload: canObserve() ? ['look_at_screen', ...(control.controls ? ['ui_elements'] : [])] : [],
        signal,
        count,
        ...(o.settleMs != null ? { settleMs: o.settleMs } : {}),
        decodeFrame: o.decodeFrame,
        shield: { leadMs: protectMs, hold: shield },
        claim
      }),
      ...(direct ? { builtins: [] } : { builtins: BUILTIN_TOOLS, stepFor: builtinStep }),
      canUseTool: direct ? direct.policy(policy) : policy,
      end
    }
  }

  return {
    supported: p !== null,
    reserveDesktop, releaseDesktop, retryRelease,
    releaseUncertain: () => !!control?.releaseUncertain(),
    module,
    ask: approval,
    setDeputy: (d) => void (deputy = d),
    stop,
    stopReply: stopOne,
    userTurn,
    waiting: interaction.current,
    teachWait: interaction.teachWait,
    stopShortcut: () => overlay.hasStopKey?.() ?? false,
    modeChanged: (id, mode) => { if (mode === 'teach') switches.get(id)?.() },
    subscribe: interaction.subscribe,
    onDoing: (f) => {
      doingListeners.add(f)
      return () => void doingListeners.delete(f)
    },
    approve: (id, approved) => Effect.asVoid(interaction.resolveApproval(id, approved)),
    teachDone: (id, outcome = { kind: 'done' }) => Effect.asVoid(interaction.resolveTeach(outcome, id)),
    demonstrate: (onStop) => {
      if (demonstration || pointing || priority || holder || recovering || control?.releaseUncertain() || interaction.current()) return null
      demonstration = onStop
      if (!live) overlay.stopKey(true)
      control?.hold(true)
      return () => {
        if (demonstration !== onStop) return
        demonstration = null
        if (!live) overlay.stopKey(false)
        pointEndedAt = Date.now()
        control?.hold(pointing)
      }
    },
    pointing: (on) => {
      if (on) demonstration?.()
      if (on === pointing) return
      pointing = on
      if (!on) pointEndedAt = Date.now()
      control?.hold(on, acting !== null)
      if (on && acting) {
        acting = null
        draw()
      }
    }
  }
}

export class ComputerUse extends Context.Service<ComputerUse, ComputerUseApi>()('chat-v2/ComputerUse') {
  static readonly layer = (o: ComputerUseOptions) =>
    Layer.effect(
      ComputerUse,
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            o.platform?.dispose()
            o.overlay.dispose()
          })
        )
        return ComputerUse.of(make(o))
      })
    )
}
