import { randomUUID } from 'node:crypto'
import { clarification } from '../agent/clarification'
import { Task, type QuestionRef } from '../agent/task'
import { makeAgent, type PromptBlock } from '../agent/driver'
import { DEFAULT_BASE_URL, query, type FetchFn } from '../agent/runtime'
import type { ComputerAuth } from './auth'
import type { Desktop, Frame } from './desktop'
import { message, type Diagnostics } from './diagnostics'
import { computerTools, type DesktopOperation, type Permissions } from './tools'

export const COMPUTER_MODEL = 'gpt-6.1-terra'
export const COMPUTER_EFFORT = 'medium'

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
  continuing: boolean
  checkTarget: ComputerTaskRequest['checkTarget']
  ask(question: string): void
  pause(): void
  takeover(): void
}

/** One in-memory commitment. Every attempt gets fresh authority and owns its desktop until closed. */
export function createComputerTask(instruction: string) {
  const task = new Task(instruction)
  let current: AbortController | undefined
  const pause = () => {
    task.pause()
    current?.abort()
  }
  const stop = (reason?: DOMException) => {
    task.stop()
    current?.abort(reason)
  }

  async function attempt(request: ComputerTaskRequest, resume: boolean) {
    if (current) throw new Error('Wait for the previous attempt to close.')
    if (!resume && task.status !== 'ready') throw new Error('Task already started.')
    if (resume && task.status === 'ready') throw new Error('Start the task first.')
    task.begin()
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
          await run({ ...request, instruction: task.prompt(), signal: reply.signal }, {
            task, continuing, checkTarget: request.checkTarget, pause,
            ask(question) {
              reply.signal.throwIfAborted()
              task.ask(question)
              reply.abort()
            },
            takeover() {
              if (current !== reply || task.status !== 'running') return
              task.takeover()
              reply.abort()
            }
          })
          if (!reply.signal.aborted) task.finish('returned')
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
      current = undefined
      request.signal.removeEventListener('abort', cancel)
    }
  }

  return {
    get snapshot() { return task.snapshot },
    start: (request: ComputerTaskRequest) => attempt(request, false),
    resume: (request: ComputerTaskRequest) => attempt(request, true),
    guide(text: string) {
      task.guide(text)
      current?.abort()
    },
    pause, stop: () => stop(),
    answer: (ref: QuestionRef, text: string) => task.answer(ref, text)
  }
}

export function runComputer(request: ComputerRequest) {
  return run(request)
}

async function run(request: ComputerRequest, steering?: Steering) {
  const { diagnostics: log, instruction, model = COMPUTER_MODEL, permissions } = request
  const takeover = new AbortController()
  const signal = AbortSignal.any([request.signal, takeover.signal])
  const stop = () => log?.record({ event: 'run.stop', reason: message(signal.reason) })
  let closing = false
  const task = log && steering?.task.snapshot
  log?.record({
    event: 'run.start', instruction: steering ? '[task hidden]' : instruction, model, permissions, desktop: log.desktop,
    ...(task && { taskId: task.id, version: task.version, attempt: task.attempt })
  })
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    const desktop = await request.open(() => {
      steering?.takeover()
      takeover.abort(new Error('You took over the desktop.'))
    })
    log?.record({ event: 'desktop.ready' })
    let result
    try {
      signal.throwIfAborted()
      result = await reply(request, desktop, model, signal, steering)
    } finally {
      log?.record({ event: 'desktop.close' })
      closing = true
      await desktop.close()
      closing = false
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
    log?.record({ event: 'run.end', outcome, error: message(outcome === 'failed' ? error : signal.reason) })
    // Never start another reply if we couldn't release the previous desktop.
    if (!closing) signal.throwIfAborted()
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
    await log?.flush()
  }
}

async function reply(request: ComputerRequest, desktop: Desktop, model: string, signal: AbortSignal, steering?: Steering) {
  const { auth } = request
  const login = auth.kind === 'login' ? auth.account : undefined
  const prompt: PromptBlock[] = [{ type: 'text', text: request.instruction }]
  const check = () => {
    signal.throwIfAborted()
    if (!steering) return
    let allowed = false
    try {
      allowed = request.permissions.screenshots && steering.checkTarget(desktop) === true
    } catch {
      // An unavailable target check cannot establish access.
    }
    signal.throwIfAborted()
    if (!allowed || !request.permissions.screenshots) steering.pause()
    signal.throwIfAborted()
  }
  let initialFrame: Pick<Frame, 'width' | 'height'> | undefined
  if (steering?.continuing) {
    check()
    request.onAction?.('look_at_screen')
    check()
    const frame = await desktop.perform({ kind: 'look_at_screen' }, signal)
    check()
    if (!frame) throw new Error('No screenshot returned.')
    request.diagnostics?.record({ event: 'desktop.observe', frame })
    initialFrame = { width: frame.width, height: frame.height }
    prompt.push({ type: 'text', text: `Current screenshot (${frame.width} × ${frame.height} pixels).` },
      { type: 'image', source: { type: 'base64', media_type: frame.mimeType, data: frame.data } })
  }
  const computer = computerTools(desktop, request.permissions, kind => request.onAction?.(kind), request.diagnostics,
    steering && {
      initialFrame, checkAccess: check,
      record(kind, outcome, evidence) {
        steering.task.record(kind, outcome, evidence)
        request.diagnostics?.record({ event: 'desktop.action', kind, outcome, evidence })
      }
    })
  const agent = makeAgent({
    query: ({ prompt, options }) => {
      const stream = query({
        prompt, options: {
          ...options, tools: [], websocket: true, parallelToolCalls: false,
          onDiagnostic: event => { if (!signal.aborted) request.diagnostics?.record(event) }
        }
      })
      // Wake the driver even if the provider ignores cancellation before returning headers.
      options.abortController?.signal.addEventListener('abort', stream.close, { once: true })
      return stream
    },
    sessionsDir: request.sessionsDir, clientApp: 'tomo/computer',
    baseURL: DEFAULT_BASE_URL, fetch: request.fetch,
    chatgptToken: login?.token ?? (async () => { throw new Error('No ChatGPT account configured.') }),
    chatgptRefresh: login?.refresh,
    chatgptInvalidate: login?.invalidate
  })
  return agent.reply({
    sessionId: randomUUID(), messageId: randomUUID(),
    session: { id: randomUUID(), persist: false, resume: null, baseCost: 0 },
    auth: auth.kind === 'login' ? { kind: 'login' } : auth,
    model, effort: COMPUTER_EFFORT, instructions: 'You are Tomo.', profile: '',
    prompt, modules: steering ? [clarification(steering.ask), computer] : [computer]
  }, {
    text: delta => request.onText?.(delta),
    checkpoint() {},
    step: async () => {},
    attach: async () => {}
  }, signal)
}
