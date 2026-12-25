import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HandsFreeDiagnostic, PauseOrigin } from '../pill/controller'
import type { GuidanceEvent } from './guidance'
import type { SteeringMode } from '../agent/task'
import type { QueryDiagnostic } from '../agent/runtime'
import { expectation, unknownVerification, verification, type Action, type Expectation, type Frame, type NativeShutdown, type Verification } from './desktop'
import type { ValidationFeedback } from './validation'
import type { DesktopOperation, Permissions } from './tools'
import type { NativeFailureEvent } from './native-log'
import type { PointerEvent } from './pointer-log'
import type { HistoricalReference } from './task-reference'
import type { EditEvidence } from './edit-evidence'
import { createVisualComparison, type VisualComparison } from './visual-change'
import { writeReplay } from './replay'

export const diagnosticsRoot = () =>
  join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'tomo-computer', 'runs')

type RunEvent = QueryDiagnostic | GuidanceEvent | PointerEvent | NativeFailureEvent
  | { event: 'computer.strokes'; status: 'proposed' | 'accepted'; count: number }
  | { event: 'computer.validation'; callId: string; status: 'accepted' }
  | ({ event: 'computer.validation'; callId: string; status: 'rejected' } & Omit<ValidationFeedback, 'message'>)
  | { event: 'run.start'; instruction: string; model: string; permissions: Permissions; desktop: string;
      taskId?: string; version?: number; attempt?: number; desktopMode?: SteeringMode; checkClicks?: boolean; planPrompt?: 'baseline' | 'example'; reconnectIdle?: boolean
      planAction?: boolean; planReply?: boolean; strokeBatch?: boolean; concurrent?: boolean; continuousObservation?: boolean }
  | { event: 'decision.invalidate'; previous: number; version: number; source?: 'visual' | 'guidance' }
  | { event: 'desktop.click_check'; matches: boolean; durationMs: number }
  | { event: 'visual.sample'; phase: 'inference' | 'late' | 'handoff'; durationMs: number
      result: 'quiet' | 'minor' | 'pending' | 'tooltip' | 'status' | 'changed' }
  | { event: 'visual.preflight'; reason: 'tooltip' | 'status' | 'minor' | 'unsettled'; outcome: 'retain' | 'refresh' }
  | { event: 'desktop.access_lost' }
  | { event: 'desktop.edit'; callId: string; status: EditEvidence['status']; durationMs: number; evidence?: EditEvidence }
  | { event: 'desktop.release'; outcome: 'posted' | 'failed'; nativeStopToReleaseMs: number | null }
  | { event: 'desktop.closed'; outcome: 'closed' | 'failed'; stopToCloseMs: number | null }
  | { event: 'desktop.ready' | 'desktop.close' }
  | { event: 'desktop.action'; kind: DesktopOperation; version: number; outcome: string; evidence?: string }
  | { event: 'desktop.observe'; frame: Frame; version?: number; source?: 'initial' | 'refresh' | 'tool' | 'race'; callId?: string }
  | { event: 'desktop.reference'; sourceScreenshot?: string; version: number; sourceVersion: number; kind: HistoricalReference['kind']; count: number; bytes: number }
  | { event: 'desktop.wait'; callId: string; actionIndex: number; kind: Action['kind']; durationMs: number; outcome: 'returned' | 'failed' }
  | { event: 'desktop.verify'; callId: string; actionIndex: number; expected: string[]; result: Verification; durationMs: number }
  | { event: 'run.stop'; reason: string; source: 'physical' | 'pause' | 'stop' | 'question' | 'revision' | 'timeout' }
  | { event: 'run.end'; outcome: 'returned' | 'failed' | 'stopped' | 'takeover' | 'timeout' | 'revised' | 'paused' | 'waiting'; error?: string }

export type SessionQuit = {
  event: 'session.quit'
  source: 'signal' | 'gui' | 'electron_error' | 'electron_close' | 'protocol' | 'startup_timeout' | 'accounts_error'
  shortcutHelper?: 'not_started' | 'stdin_end_requested' | 'exited' | 'closed'
}

// Keep host events separate from the runner's turn counters and last event at Stop.
type InteractionEvent = HandsFreeDiagnostic
  | SessionQuit
  | { event: 'app.launch'; phase: 'early' | 'final'; outcome: 'dispatched' | 'sent' | 'failed' | 'aborted' | 'mismatch'
      durationMs?: number; listenId?: number; voiceTurn?: number; entryId?: number }
  | { event: 'electron.exit' | 'electron.close'; code: number | null }
  | { event: 'electron.timeout'; killRequested: boolean }
  | { event: 'session.start'; desktop: string; input: boolean; client: 'pill'; captureContent?: boolean }
  | { event: 'session.ready' | 'voice.unavailable' }
  | { event: 'session.end'; outcome: 'closed' | 'failed' }
  | { event: 'entry.start'; entryId: number; source: 'typed' | 'voice'; review: boolean; taskId?: string }
  | { event: 'voice.final'; entryId: number; input: 'none' | 'silent' | 'signal'; acousticOnsetAt?: number }
  | { event: 'voice.partial'; entryId: number; acousticOnsetAt?: number }
  | { event: 'voice.audio' | 'voice.release' | 'voice.clear' | 'voice.review' | 'entry.cancel'; entryId: number }
  | { event: 'entry.error'; entryId?: number; stage: 'focus' | 'timeout' | 'recognition' | 'empty' | 'target' | 'resume' }
  | { event: 'entry.submit'; entryId: number; source: 'typed' | 'voice'; edited?: boolean; taskId: string; version: number;
      kind: 'instruction' | 'guidance' | 'answer'; text: string }
  | { event: 'entry.submit'; entryId: number; source: 'voice'; edited?: boolean; kind: 'launch'; text: string }
  | { event: 'task.pause' | 'task.stop' | 'task.takeover' | 'task.resume'; taskId: string; version: number; attempt?: number; origin?: PauseOrigin }
  | { event: 'task.question'; taskId: string; version: number; text: string }

export const message = (error: unknown) => error instanceof Error ? error.message : String(error)

// API errors can quote a rejected key. Never serialize transport objects or headers.
const redact = (text: string) => text
  .replace(/"token":"[0-9a-f]{24}"/g, '"token":"[hidden]"')
  .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer [hidden]')
  .replace(/\bsk-[\w*-]{8,}/g, '[key hidden]')

export async function createDiagnostics(desktop: string, root = diagnosticsRoot(), { captureContent = false } = {}) {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(root, new Date().toISOString().replace(/:/g, '-') + '-'))
  const file = join(directory, 'events.jsonl')
  const started = performance.now()
  let pending = Promise.resolve()
  let warned = false
  let frame = 0
  // Steered desktop operations are serial. Only the current tool can return
  // the same frame again in its result. Never retain image data for lookup.
  let latestObservation: string | undefined
  let compare = createVisualComparison()
  let revisionSource: 'visual' | 'guidance' | undefined
  let decision: { version?: number; latestObservation?: string; revisionSource?: 'visual' | 'guidance' } | undefined
  let toolObservation: { callId: string; screenshot: string } | undefined
  let run = 0
  let attempt: number | undefined
  let version: number | undefined
  let turn = 0
  let request = 0
  let requestedAt = 0
  let inFlight = false
  let firstOutputMs: number | null = null
  let lastEvent: RunEvent['event'] | undefined
  let lastAt = 0
  const tools = new Map<string, { started: number; hideText?: boolean }>()
  let batch: { callId: string; request: number } | undefined
  let steered = false
  const plans = new Set<string>()

  // Preserve order without making desktop dispatch or Stop wait for disk I/O.
  const enqueue = (write: () => Promise<void>) => {
    pending = pending.then(write).catch(() => {
      if (!warned) console.warn('Some diagnostics could not be saved. The run will continue.')
      warned = true
    })
  }

  // Link a recalled frame to this log only. Never retain pixels for logging
  // or mistake another launch's numbered screenshot for this one.
  const observationFiles = captureContent ? new WeakMap<Frame, string>() : undefined

  function screenshot(data: string, mimeType: string) {
    const name = String(++frame).padStart(3, '0') + (mimeType === 'image/png' ? '.png' : '.jpg')
    enqueue(() => writeFile(join(directory, name), data, { encoding: 'base64', mode: 0o600, flag: 'wx' }))
    return name
  }

  function record(event: RunEvent) {
    if (event.event === 'desktop.pointer' && !captureContent) return
    const elapsedMs = Math.round(performance.now() - started)
    let comparison: (() => Promise<VisualComparison>) | undefined
    let durationMs: number | undefined
    let entry: object = event
    if (event.event === 'run.start') {
      run++
      attempt = event.attempt
      version = event.version
      turn = request = 0
      inFlight = false
      requestedAt = elapsedMs
      tools.clear()
      batch = undefined
      steered = !!event.desktopMode
      plans.clear()
      latestObservation = toolObservation = undefined
      compare = createVisualComparison()
      revisionSource = decision = undefined
    }
    if (event.event === 'desktop.observe') {
      const { width, height, data, mimeType } = event.frame
      const file = screenshot(data, mimeType)
      observationFiles?.set(event.frame, file)
      entry = { event: event.event, width, height, screenshot: file,
        version: event.version, source: event.source, callId: event.callId }
      if (captureContent) {
        const compareInRun = compare
        comparison = () => compareInRun({ width, height, data, mimeType }, file)
        latestObservation = file
        if (event.source === 'tool' && event.callId) toolObservation = { callId: event.callId, screenshot: file }
      }
    }
    if (event.event === 'desktop.pointer') entry = { ...event, version, latestObservation }
    if (event.event === 'decision.invalidate') revisionSource = event.source
    if (event.event === 'run.stop') entry = { ...event, lastEvent, sinceLastEventMs: elapsedMs - lastAt }
    lastAt = elapsedMs
    lastEvent = event.event
    if (event.event === 'model.start') {
      turn = event.turn
      version = event.version
      requestedAt = elapsedMs
    }
    if (event.event === 'computer.validation') {
      if (event.status === 'accepted') batch = { callId: event.callId, request }
      entry = { ...event, attempt, version }
    }
    if (event.event === 'desktop.native_failure') {
      // A compatible remainder can run during a newer model request.
      const proposalRequest = event.resumed && batch && batch.callId === event.callId ? batch.request : undefined
      entry = { ...event, attempt, version, proposalRequest }
      // Ordinary CLI receipts can repeat arbitrary helper errors. Preserve
      // the original tool response for the model and still save its image.
      const tool = event.callId && tools.get(event.callId)
      if (tool && (!steered || event.command === 'look_at_screen')) tool.hideText = true
    }
    if (event.event === 'model.response' && event.calls.some(call => call.name === 'mcp__plan__update_plan')) {
      entry = { ...event, calls: event.calls.map(call => {
        if (call.name !== 'mcp__plan__update_plan') return call
        plans.add(call.id)
        const proposal = call.input && typeof call.input === 'object' ? call.input : {}
        return { ...call, input: '[hidden]',
          ...(Object.hasOwn(proposal, 'computer') && { computer: true }),
          ...(Object.hasOwn(proposal, 'reply') && { reply: true }) }
      }) }
    }
    if (event.event === 'model.request') {
      if (captureContent) {
        decision = { version, latestObservation, revisionSource }
        entry = { ...event, ...decision }
      }
      revisionSource = undefined
      inFlight = true
      firstOutputMs = null
      request++
      requestedAt = elapsedMs
    }
    // A later steer may already have sent another view. Attribute this
    // proposal to its own request, even if the runtime then discards it.
    if (event.event === 'model.response' && decision) entry = { ...entry, ...decision }
    if (event.event === 'model.first_output') firstOutputMs = event.firstOutputMs
    if (event.event === 'model.end') inFlight = false
    if (event.event === 'model.stream' || event.event === 'model.response' || event.event === 'model.retry' || event.event === 'model.error')
      durationMs = elapsedMs - requestedAt
    if (event.event === 'tool.start' && !tools.has(event.callId)) tools.set(event.callId, { started: elapsedMs })
    if (event.event === 'tool.result') {
      const tool = tools.get(event.callId)
      if (tool) durationMs = elapsedMs - tool.started
      tools.delete(event.callId)
      const observed = toolObservation?.callId === event.callId ? toolObservation.screenshot : undefined
      toolObservation = undefined
      // Invalid arguments can also be quoted by schema validation errors.
      const text = (value: string) => tool?.hideText ? '[hidden]' : value
      const content = plans.delete(event.callId) ? '[hidden]' : typeof event.content === 'string' ? text(event.content) : event.content.map(block => {
        if (block.type === 'text') return text(block.text)
        if (block.type !== 'image') return '[document omitted]'
        const file = observed ?? screenshot(block.source.data, block.source.media_type)
        if (captureContent) latestObservation = file
        return { screenshot: file }
      })
      entry = { ...event, content }
    }
    append({ elapsedMs, run, turn, request: event.event === 'model.start' ? undefined : request, durationMs, ...entry }, comparison)
    // The driver stops forwarding model events immediately on local abort.
    // Elapsed host time is known even when provider completion and usage are not.
    if (event.event === 'run.stop' && inFlight) {
      record({ event: 'model.end', outcome: 'aborted', durationMs: elapsedMs - requestedAt,
        firstOutputMs, usage: null, pairing: null })
    }
  }

  function recordInteraction(event: InteractionEvent) {
    const elapsedMs = Math.round(performance.now() - started)
    if (event.event === 'listen.detected' || event.event === 'listen.commit' ||
        event.event === 'voice.partial' || event.event === 'voice.final') {
      const { acousticOnsetAt, ...rest } = event
      const acousticOnsetMs = acousticOnsetAt !== undefined && Number.isFinite(acousticOnsetAt)
        ? Math.min(elapsedMs, Math.max(0, Math.round(acousticOnsetAt - started))) : null
      append({ elapsedMs, ...rest, acousticOnsetMs, onsetToEventMs: acousticOnsetMs === null ? null : elapsedMs - acousticOnsetMs,
        onsetSource: acousticOnsetMs === null ? null : 'pcm-energy-estimate' })
      return
    }
    append({ elapsedMs, ...event })
    if (event.event === 'session.end' && captureContent) enqueue(async () => { await writeReplay(directory) })
  }

  // A pipe can outlive the timeout and even the next run's start. Don't
  // attribute its close to that run or change the last event at Stop.
  function shutdownReporter() {
    const owner = { run, attempt }
    return (snapshot: NativeShutdown) => append({
      event: 'desktop.shutdown', elapsedMs: Math.round(performance.now() - started), ...owner, ...snapshot
    })
  }

  function append(entry: object, comparison?: () => Promise<VisualComparison>) {
    const line = JSON.stringify({ at: new Date().toISOString(), ...entry }, (_, v) => typeof v === 'string' ? redact(v) : v)
    enqueue(async () => {
      const data = comparison ? JSON.stringify({ ...JSON.parse(line), visualChange: await comparison() }) : line
      await appendFile(file, data + '\n', { mode: 0o600 })
    })
  }

  function recordVerification(callId: string, actionIndex: number, check: Expectation | undefined, raw: Verification, durationMs: number) {
    const expected = expectation.keyof().options.filter(key => check?.[key] !== undefined)
    const parsed = verification.safeParse(raw)
    record({
      event: 'desktop.verify', callId, actionIndex, expected, durationMs,
      result: parsed.success ? parsed.data : unknownVerification()
    })
  }

  return { directory, desktop, captureContent, observationFiles, record, recordInteraction, recordVerification, shutdownReporter, flush: () => pending }
}

type LocalDiagnostics = Awaited<ReturnType<typeof createDiagnostics>>
export type Diagnostics = Omit<LocalDiagnostics, 'shutdownReporter' | 'captureContent' | 'observationFiles'> &
  Partial<Pick<LocalDiagnostics, 'shutdownReporter' | 'captureContent' | 'observationFiles'>>
