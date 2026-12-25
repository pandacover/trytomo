import { randomUUID } from 'node:crypto'
import { clarification } from '../agent/clarification'
import { finalRevision, planTool } from '../agent/plan'
import { Task, type QuestionRef, type SteeringMode } from '../agent/task'
import { makeAgent, type PromptBlock } from '../agent/driver'
import { DEFAULT_BASE_URL, query, type FetchFn } from '../agent/runtime'
import { prewarmResponses } from '../agent/runtime/client'
import type { ComputerAuth } from './auth'
import { createCompatibilityClassifier } from './compatibility'
import { createGuidanceRace } from './guidance'
import { sameFrame, type Desktop, type Frame } from './desktop'
import { message, type Diagnostics } from './diagnostics'
import { isNativeError } from './native'
import { observeNativeFailures } from './native-log'
import { createTaskReference } from './task-reference'
import { computerTools, type DesktopOperation, type Permissions } from './tools'
import { createVisualSteering } from './visual-steering'

export const COMPUTER_MODEL = 'gpt-6.1-terra'
export const COMPUTER_EFFORT = 'medium'
const clientApp = 'tomo/computer'

export interface ComputerRequest {
  instruction: string
  auth: ComputerAuth
  model?: string
  sessionsDir: string
  permissions: Permissions
  open: (takeover: () => void) => Promise<Desktop>
  signal: AbortSignal
  fetch?: FetchFn
  diagnostics?: Diagnostics
  onAction?: (kind: DesktopOperation) => void
  onText?: (delta: string) => void
}

export interface ComputerTaskRequest extends Omit<ComputerRequest, 'instruction'> {
  /** Confirm the current workspace is in scope. Rechecked for observations and each input. */
  checkTarget(desktop: Desktop): boolean
}

interface Steering {
  task: Task
  readonly references?: ReturnType<typeof createTaskReference>
  clearReferences(): void
  readonly checkClicks: boolean
  readonly reconnectIdle: boolean
  readonly concurrent: boolean
  readonly continuousObservation: boolean
  sceneChanged(): void
  readonly planAction: boolean
  readonly planReply: boolean
  readonly strokeBatch: boolean
  continuing: boolean
  version: number
  invalidated(): AbortSignal
  answer?: string
  checkTarget: ComputerTaskRequest['checkTarget']
  ask(question: string, choices?: string[]): void
  pause(): void
  takeover(): void
}

export interface ComputerTaskOptions {
  /** Enable live steering for this task. Takes precedence over the legacy planning switch. */
  desktopMode?: SteeringMode
  planning?: boolean
  /** Opt in to an on-demand local check before steered clicks. */
  checkClicks?: boolean
  /** Reopen a socket lost between decisions before falling back to HTTP. */
  reconnectIdle?: boolean
  /** Replace superseded model requests during live steering. */
  concurrent?: boolean
  /** During model decisions only, compare authorized screenshots locally. */
  continuousObservation?: boolean
  /** Planned tasks only. Explicit values override launch flags for the lifetime of the task. */
  planAction?: boolean
  planReply?: boolean
  strokeBatch?: boolean
}

/** Unset switches use the product defaults. Explicit switches keep the original '1' convention. */
export function handsFreeDefaults() {
  const env = process.env
  const desktopMode: SteeringMode = env.TOMO_DESKTOP_MODE === 'planned' ? 'planned' : 'minimal'
  const enabled = (value: string | undefined) => value === undefined || value === '1'
  return {
    desktopMode,
    concurrent: enabled(env.TOMO_CONCURRENT),
    continuousObservation: enabled(env.TOMO_CONTINUOUS_OBSERVATION),
    reconnectIdle: enabled(env.TOMO_WS_RECONNECT_IDLE),
    planAction: enabled(env.TOMO_PLAN_ACTION),
    planReply: enabled(env.TOMO_PLAN_REPLY),
    strokeBatch: enabled(env.TOMO_STROKE_BATCH)
  }
}

/** One in-memory commitment. Every attempt gets fresh authority and owns its desktop until closed. */
export function createComputerTask(instruction: string, options: ComputerTaskOptions = {}) {
  if (options.desktopMode !== undefined && options.desktopMode !== 'minimal' && options.desktopMode !== 'planned')
    throw new Error('Unknown desktop steering mode.')
  const task = new Task(instruction, options.desktopMode ?? options.planning)
  // Drop the store itself on scope loss. Late dispatch receipts cannot refill
  // it, and a later authorized attempt starts with a new one.
  let references: ReturnType<typeof createTaskReference> | undefined
  const clearReferences = () => { references = undefined }
  const defaults = handsFreeDefaults()
  const reconnectIdle = !!task.steeringMode && (options.reconnectIdle ?? defaults.reconnectIdle)
  const checkClicks = !!task.steeringMode && (options.checkClicks ?? process.env.TOMO_CHECK_CLICKS === '1')
  const concurrent = !!task.steeringMode && (options.concurrent ?? defaults.concurrent)
  const continuousObservation = !!task.steeringMode && (options.continuousObservation ?? defaults.continuousObservation)
  const planAction = task.planning && (options.planAction ?? defaults.planAction)
  const planReply = task.planning && (options.planReply ?? defaults.planReply)
  const strokeBatch = task.steeringMode === 'minimal' || task.planning && (options.strokeBatch ?? defaults.strokeBatch)
  let current: AbortController | undefined
  let revision = new AbortController()
  let diagnostics: Diagnostics | undefined
  function invalidate(update: { source: 'visual' } | { source: 'guidance'; text: string }) {
    const previous = task.version
    if (update.source === 'visual') task.sceneChanged()
    else task.guide(update.text)
    const old = revision
    revision = new AbortController()
    diagnostics?.record({ event: 'decision.invalidate', source: update.source, previous, version: task.version })
    // Wake the transport or retry wait without aborting the desktop.
    old.abort()
  }
  const pause = () => {
    task.pause()
    current?.abort()
  }
  const stop = (reason?: DOMException) => {
    task.stop()
    clearReferences()
    current?.abort(reason)
  }

  async function attempt(request: ComputerTaskRequest, resume: boolean) {
    if (current) throw new Error('Wait for the previous attempt to close.')
    if (!resume && task.status !== 'ready') throw new Error('Task already started.')
    if (resume && task.status === 'ready') throw new Error('Start the task first.')
    task.begin()
    if (!request.permissions.screenshots) clearReferences()
    else if (task.steeringMode) references ??= createTaskReference()
    diagnostics = request.diagnostics
    const cancel = () => {
      if (task.status !== 'running') return
      // Preserve the timeout classification without recording arbitrary host abort messages.
      stop(request.signal.reason?.name === 'TimeoutError' ? new DOMException('Attempt timed out.', 'TimeoutError') : undefined)
    }
    request.signal.addEventListener('abort', cancel, { once: true })
    if (request.signal.aborted) cancel()
    try {
      let continuing = resume
      while (task.status === 'running') {
        // A correction invalidates the whole reply, including any pending tool or native helper.
        const reply = new AbortController()
        current = reply
        try {
          const steering: Steering = {
            task, checkClicks, planAction, planReply, strokeBatch, continuing, version: task.version, checkTarget: request.checkTarget, pause,
            get references() { return current === reply ? references : undefined },
            clearReferences,
            concurrent, continuousObservation, reconnectIdle, sceneChanged: () => invalidate({ source: 'visual' }),
            invalidated: () => revision.signal,
            ask(question, choices) {
              reply.signal.throwIfAborted()
              task.ask(question, choices)
              reply.abort()
            },
            takeover() {
              if (current !== reply || task.status !== 'running') return
              task.takeover()
              reply.abort()
            }
          }
          await run({ ...request, instruction: task.prompt(), signal: reply.signal }, steering)
          // A final utterance can arrive while the desktop is closing.
          if (!reply.signal.aborted && steering.version === task.version) {
            task.finish('returned')
            if (steering.answer) request.onText?.(steering.answer)
          }
        } catch (error) {
          if (!reply.signal.aborted || error !== reply.signal.reason) {
            if (task.status === 'running') task.finish('failed')
            throw error
          }
        }
        continuing = true
      }
      return task.snapshot
    } finally {
      // Pause can abort dispatch before the next access check runs.
      if (!request.permissions.screenshots) clearReferences()
      current = undefined
      diagnostics = undefined
      request.signal.removeEventListener('abort', cancel)
    }
  }

  return {
    get desktopMode() { return task.steeringMode },
    get snapshot() { return task.snapshot },
    clearReferences,
    launchRequested: (standalone: boolean) => task.launchRequested(standalone),
    start: (request: ComputerTaskRequest) => attempt(request, false),
    resume: (request: ComputerTaskRequest) => attempt(request, true),
    // Revoke the old decision immediately. A live WebSocket can pick up the
    // revision in flight, otherwise the query refreshes at its next boundary.
    enqueue(text: string) {
      if (!task.steeringMode || task.status !== 'running') throw new Error('No active steering session.')
      invalidate({ source: 'guidance', text })
    },
    guide(text: string, unansweredClarification = false) {
      task.guide(text, unansweredClarification)
      current?.abort()
    },
    pause, stop: () => stop(),
    answer: (ref: QuestionRef, text: string, source?: 'speech') => task.answer(ref, text, source)
  }
}

export function runComputer(request: ComputerRequest) {
  return run(request)
}

async function run(request: ComputerRequest, steering?: Steering) {
  const { diagnostics: log, instruction, model = COMPUTER_MODEL, permissions } = request
  const minimal = steering?.task.steeringMode === 'minimal'
  const takeover = new AbortController()
  const signal = AbortSignal.any([request.signal, takeover.signal])
  let stoppedAt: number | undefined
  const stop = () => {
    stoppedAt = performance.now()
    log?.record({ event: 'run.stop', reason: minimal ? '[hidden]' : message(signal.reason),
      source: steering?.task.status === 'takeover' || signal.reason === takeover.signal.reason ? 'physical'
        : steering?.task.status === 'paused' ? 'pause' : steering?.task.status === 'waiting' ? 'question'
        : steering?.task.status === 'running' ? 'revision' : signal.reason?.name === 'TimeoutError' ? 'timeout' : 'stop' })
  }
  let closing = false
  const task = log && steering?.task.snapshot
  // Matched dogfooding runs vary only the worked example, never the safety checks.
  const example = !(log && process.env.TOMO_PLAN_PROMPT === 'baseline')
  log?.record({
    event: 'run.start', instruction: steering ? '[task hidden]' : instruction, model, permissions, desktop: log.desktop,
    ...(steering?.task.steeringMode && { desktopMode: steering.task.steeringMode, checkClicks: steering.checkClicks,
      reconnectIdle: steering.reconnectIdle, strokeBatch: steering.strokeBatch, concurrent: steering.concurrent, continuousObservation: steering.continuousObservation }),
    ...(task?.plan && { planPrompt: example ? 'example' : 'baseline',
      planAction: steering?.planAction, planReply: steering?.planReply }),
    ...(task && { taskId: task.id, version: task.version, attempt: task.attempt })
  })
  signal.addEventListener('abort', stop, { once: true })
  let prewarmed: ReturnType<typeof prewarmResponses> | undefined
  try {
    signal.throwIfAborted()
    if (steering?.concurrent && request.permissions.screenshots && !request.fetch) {
      const { auth } = request
      prewarmed = prewarmResponses({
        credentials: auth.kind === 'login' ? { kind: 'chatgpt', token: auth.account.token } : auth,
        baseURL: DEFAULT_BASE_URL, clientApp, signal
      })
    }
    const desktop = await request.open(() => {
      steering?.takeover()
      takeover.abort(new Error('You took over the desktop.'))
    })
    log?.record({ event: 'desktop.ready' })
    if (log) observeNativeFailures(desktop, log)
    if (log) desktop.onDragRelease?.((outcome, nativeStopToReleaseMs) => {
      log.record({ event: 'desktop.release', outcome, nativeStopToReleaseMs })
    })
    let result
    try {
      signal.throwIfAborted()
      result = await reply(request, desktop, model, signal, example, steering, prewarmed)
    } finally {
      prewarmed?.close()
      prewarmed = undefined
      log?.record({ event: 'desktop.close' })
      closing = true
      try {
        await desktop.close(log?.shutdownReporter?.())
        closing = false
      } finally {
        log?.record({ event: 'desktop.closed', outcome: closing ? 'failed' : 'closed',
          stopToCloseMs: stoppedAt === undefined ? null : Math.round(performance.now() - stoppedAt) })
      }
    }
    signal.throwIfAborted()
    log?.record({ event: 'run.end', outcome: 'returned' })
    return result
  } catch (error) {
    const status = steering?.task.status
    const outcome = closing || !signal.aborted ? 'failed'
      : status === 'running' ? 'revised'
      : status === 'paused' || status === 'waiting' || status === 'takeover' ? status
      : signal.reason === takeover.signal.reason ? 'takeover'
      : signal.reason?.name === 'TimeoutError' ? 'timeout' : 'stopped'
    log?.record({ event: 'run.end', outcome, error: minimal || isNativeError(error) ? '[hidden]' : message(outcome === 'failed' ? error : signal.reason) })
    // Never start another reply if we couldn't release the previous desktop.
    if (!closing) signal.throwIfAborted()
    throw error
  } finally {
    prewarmed?.close()
    signal.removeEventListener('abort', stop)
    await log?.flush()
  }
}

async function reply(request: ComputerRequest, desktop: Desktop, model: string, signal: AbortSignal, example: boolean,
  steering?: Steering, prewarmed?: ReturnType<typeof prewarmResponses>) {
  const { auth } = request
  const login = auth.kind === 'login' ? auth.account : undefined
  const check = () => {
    signal.throwIfAborted()
    if (!steering) return
    let allowed = false
    try {
      allowed = request.permissions.screenshots && steering.checkTarget(desktop) === true
    } catch {
      // An unavailable target check cannot establish access.
    }
    if (!allowed || !request.permissions.screenshots) {
      steering.clearReferences()
      signal.throwIfAborted()
      request.diagnostics?.record({ event: 'desktop.access_lost' })
      steering.pause()
    }
    signal.throwIfAborted()
  }
  const live = steering?.task.steeringMode ? steering : undefined
  const checkClicks = live?.checkClicks && request.permissions.input
  const planned = live?.task.planning ? live : undefined
  const minimal = live?.task.steeringMode === 'minimal'
  const viewLog = request.diagnostics?.captureContent ? request.diagnostics : undefined
  const visual = live?.continuousObservation ? createVisualSteering(desktop, signal, check, live, request.diagnostics) : undefined
  let recorded = live?.task.progressCount ?? 0
  let resumeReceipt: string | undefined
  const changed = () => !!live && (!!resumeReceipt || live.task.status !== 'running' || live.task.version !== live.version)
  function checkDecision() {
    check()
    if (changed()) throw new Error('Decision superseded. Reconcile the latest request and view before continuing.')
  }
  let initialFrame: Frame | undefined
  let replaceFrame: ((frame: Frame) => void) | undefined
  async function observe(version?: number, passive = false) {
    check()
    request.onAction?.('look_at_screen')
    check()
    const frame = await desktop.perform({ kind: 'look_at_screen', ...(passive ? { passive } : checkClicks && { checkClicks }) }, signal)
    check()
    if (!frame) throw new Error('No screenshot returned.')
    if (!viewLog && !passive && !minimal && version === live?.task.version)
      request.diagnostics?.record({ event: 'desktop.observe', frame })
    return frame
  }
  function bind(frame: Frame) {
    initialFrame = frame
    replaceFrame?.(initialFrame)
  }
  function pixels(frame: Frame, label = `Current screenshot (${frame.width} × ${frame.height} pixels).`): PromptBlock[] {
    return [{ type: 'text', text: label },
      { type: 'image', source: { type: 'base64', media_type: frame.mimeType, data: frame.data } }]
  }
  // A visual refresh advances the decision version without changing the user's
  // request. Keep comparing against edits before this attempt or instruction.
  const startedAtVersion = live?.version ?? 0
  let instructionVersion = live?.task.latestInstructionVersion ?? 0
  function recall(frame: Frame, instruction = instructionVersion) {
    return live?.references?.recall(frame, Math.max(startedAtVersion, instruction))
  }
  const race = live?.concurrent && login && request.permissions.input ? createGuidanceRace({
    task: live.task, signal, invalidated: live.invalidated, changed, visual, diagnostics: request.diagnostics,
    classifier: () => createCompatibilityClassifier(login, request.fetch, () => {
      checkDecision()
      if (!request.permissions.input) throw new Error('Input permission unavailable.')
    }),
    refresh(receipt) {
      recorded = live.task.progressCount
      resumeReceipt = receipt
    },
    async rebind(reference) {
      // A passive view preserves the original native target for resumption.
      // Bind a normal frame for the replacement, including click references.
      // This candidate is consumed, so a mismatch costs at most one refresh.
      const frame = await observe(live.version)
      if (changed()) return
      if (!sameFrame(reference, frame)) return live.sceneChanged()
      bind(frame)
      visual?.onFrame(frame)
    }
  }) : undefined
  // Taking a screenshot must never make the outstanding response current.
  // Bind the version and field/click references only for the new decision.
  async function prepare(current: Steering, afterVersion?: number) {
    // Coalesce any further changes while the last passive read is finishing.
    if (visual) await visual.beforeTool()
    for (;;) {
      const version = current.task.version
      const invalidated = current.invalidated()
      const candidate = race?.capture(version)
      let frame: Frame
      if (candidate) {
        try {
          frame = await observe(version, true)
          candidate.frame = frame
        } catch {
          signal.throwIfAborted()
          // The normal capture path can proceed without a continuation.
          race?.discard()
          continue
        }
      } else frame = await observe(version)
      signal.throwIfAborted()
      if (version !== current.task.version) continue
      visual?.onFrame(frame)
      const instruction = current.task.latestInstructionVersion
      const earlier = recall(frame, instruction)
      const observation = pixels(frame)
      if (earlier) observation.unshift(...pixels(earlier.frame,
        `Historical pre-edit reference before v${earlier.version} ${earlier.kind} (count ${earlier.count}). For comparison only. Never use it for coordinates or authorization.
Input may have partially landed. Check the current view for remaining originals, missing work and collateral damage. Overlap can hide objects.`))
      const snapshot: PromptBlock[] = [{ type: 'text', text: current.task.prompt(false) + (resumeReceipt ? '\n' + resumeReceipt : '') }, ...observation]
      const input: PromptBlock[] = afterVersion === undefined ? snapshot
        : [{ type: 'text', text: current.task.guidanceSince(afterVersion) }, ...observation]
      // A native steer can send the view before committing the successor,
      // or be superseded without ever committing. Record each view once.
      const source = candidate ? 'race' : initialFrame ? 'refresh' : 'initial'
      let logged = false
      function recordView() {
        if (logged) return
        logged = true
        viewLog?.record({ event: 'desktop.observe', frame, version, source })
        if (earlier) request.diagnostics?.record({
          event: 'desktop.reference', version, sourceVersion: earlier.version,
          kind: earlier.kind, count: earlier.count, bytes: earlier.frame.data.length,
          sourceScreenshot: viewLog?.observationFiles?.get(earlier.frame)
        })
      }
      return {
        input, snapshot, invalidated, version, sent: recordView,
        commit() {
          check()
          if (version !== current.task.version) return false
          recordView()
          resumeReceipt = undefined
          current.version = version
          instructionVersion = instruction
          current.answer = undefined
          bind(frame)
          return !changed()
        }
      }
    }
  }
  async function refresh(current: Steering): Promise<PromptBlock[]> {
    for (;;) {
      const next = await prepare(current)
      if (next.commit()) return next.snapshot
    }
  }
  const prompt: PromptBlock[] = live ? await refresh(live) : [{ type: 'text', text: request.instruction }]
  if (!live && steering?.continuing) {
    const frame = await observe()
    viewLog?.record({ event: 'desktop.observe', frame, version: steering.version, source: 'initial' })
    bind(frame)
    prompt.push(...pixels(frame))
  }

  let invalidateField: (() => void) | undefined
  const updates = live && {
    changed, minimal, decide: race?.decide,
    concurrent: live.concurrent, onDecision: visual?.onDecision,
    beforeRequest: check,
    planAction: live.planAction,
    canReply: live.planReply ? (revision: Record<string, unknown>) => finalRevision(live.task, revision) : undefined,
    invalidated: live.invalidated,
    version: () => live.version,
    workingPlan: planned ? () => planned.task.workingPlan() : undefined,
    invalidateField() { invalidateField?.() },
    takeEvidence() {
      const evidence = live.task.evidenceSince(recorded)
      recorded = live.task.progressCount
      return evidence
    },
    answer(text: string) { live.answer = text },
    refresh: () => refresh(live),
    prepareSteer: (afterVersion: number) => prepare(live, afterVersion)
  }
  const computer = computerTools(desktop, request.permissions, kind => request.onAction?.(kind), request.diagnostics,
    steering && {
      initialFrame, minimal, changed, checkAccess: checkDecision, strokeBatch: live?.strokeBatch,
      beforeTool: visual?.beforeTool,
      onPointer: visual?.onPointer,
      recall,
      onEdit(before, inputs) {
        // A correction during delivery still belongs to the dispatching version.
        const saved = live?.references?.edit(before, inputs, live.version, instructionVersion)
        const files = viewLog?.observationFiles
        const source = files?.get(before)
        if (saved && source) files?.set(saved, source)
      },
      onFrame(frame, callId) {
        live?.references?.checkSize(frame)
        visual?.onFrame(frame)
        viewLog?.record({ event: 'desktop.observe', frame, version: steering.version, source: 'tool', callId })
      },
      ...(race && {
        onBatch: race.onBatch,
        suspend: batch => race.suspend(batch, steering.version),
        checkSettlement: check,
        cancelDispatch(kind) {
          steering.task.cancelDispatch(steering.version, kind)
          request.diagnostics?.record({ event: 'desktop.action', kind, version: steering.version, outcome: 'withheld' })
        },
        settled(kind, result) {
          steering.task.settle(steering.version, kind, result.outcome, result.reason)
          request.diagnostics?.record({ event: 'desktop.action', kind, version: steering.version,
            outcome: result.outcome, evidence: result.reason })
        }
      }),
      onUnstableClick: checkClicks ? () => {
        checkDecision()
        steering.ask('I couldn’t confirm the click target twice. What should I do next?')
      } : undefined,
      onInvalidateField(clear) { invalidateField = clear },
      onRefresh(replace) { replaceFrame = replace },
      checkPlan: planned ? () => {
        if (!planned.task.planReady && race?.resumedPlan === undefined) throw new Error('Call update_plan with a current pending step before sending input.')
      } : undefined,
      record(kind, outcome, evidence) {
        // A revision during native delivery leaves the old dispatch uncertain.
        if (changed()) return
        steering.task.record(kind, outcome, evidence, race?.resumedPlan)
        request.diagnostics?.record({ event: 'desktop.action', kind, outcome, evidence, version: steering.version })
      }
    })
  const agent = makeAgent({
    query: ({ prompt, options }) => {
      const stream = query({
        prompt, options: {
          // Allow the model to propose plan + action together. The steering
          // query still dispatches all calls serially.
          ...options, tools: [], websocket: true, prewarmed, parallelToolCalls: !!planned,
          steering: updates, reconnectIdle: live?.reconnectIdle,
          summarizeDecisions: request.diagnostics?.captureContent,
          onDiagnostic: request.diagnostics && (event => { if (!signal.aborted) request.diagnostics?.record(event) })
        }
      })
      // Wake the driver even if the provider ignores cancellation before returning headers.
      options.abortController?.signal.addEventListener('abort', stream.close, { once: true })
      return stream
    },
    sessionsDir: request.sessionsDir, clientApp,
    baseURL: DEFAULT_BASE_URL, fetch: request.fetch,
    chatgptToken: login?.token ?? (async () => { throw new Error('No ChatGPT account configured.') }),
    chatgptRefresh: login?.refresh,
    chatgptInvalidate: login?.invalidate
  })
  return agent.reply({
    sessionId: randomUUID(), messageId: randomUUID(),
    session: { id: randomUUID(), persist: false, resume: null, baseCost: 0 },
    auth: auth.kind === 'login' ? { kind: 'login' } : auth,
    model, effort: COMPUTER_EFFORT, profile: '',
    instructions: minimal
      ? 'You are Tomo. Work from all confirmed instructions in order. Add compatible requests and revise only conflicting work. Resolve uncertain or partial effects before acting again. Preserve manual edits. Check dependencies and verify every requested outcome against fresh evidence before reporting success. Send only one tool call per decision.'
      : 'You are Tomo.',
    prompt, modules: steering ? [
      clarification((question, choices) => {
        if (live) checkDecision()
        steering.ask(question, choices)
      }),
      ...(planned ? [planTool(planned.task, checkDecision, example, {
        platform: desktop.platform, planAction: planned.planAction, planReply: planned.planReply, strokeBatch: planned.strokeBatch
      })] : []), computer
    ] : [computer]
  }, {
    text: delta => { if (!live) request.onText?.(delta) },
    checkpoint() {},
    step: async () => {},
    attach: async () => {}
  }, signal).finally(() => {
    race?.close()
    visual?.stop()
  })
}
