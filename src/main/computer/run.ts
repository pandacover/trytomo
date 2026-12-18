import { randomUUID } from 'node:crypto'
import { makeAgent } from '../agent/driver'
import { DEFAULT_BASE_URL, query, type FetchFn } from '../agent/runtime'
import type { ComputerAuth } from './auth'
import type { Desktop } from './desktop'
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

export async function runComputer(request: ComputerRequest) {
  const { diagnostics: log, instruction, model = COMPUTER_MODEL, permissions } = request
  const takeover = new AbortController()
  const signal = AbortSignal.any([request.signal, takeover.signal])
  const stop = () => log?.record({ event: 'run.stop', reason: message(signal.reason) })
  log?.record({ event: 'run.start', instruction, model, permissions, desktop: log.desktop })
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    const desktop = await request.open(() => takeover.abort(new Error('You took over the desktop.')))
    log?.record({ event: 'desktop.ready' })
    let result
    try {
      signal.throwIfAborted()
      result = await reply(request, desktop, model, signal)
    } finally {
      log?.record({ event: 'desktop.close' })
      await desktop.close()
    }
    log?.record({ event: 'run.end', outcome: 'returned' })
    return result
  } catch (error) {
    const outcome = !signal.aborted ? 'failed' : signal.reason === takeover.signal.reason ? 'takeover'
      : signal.reason?.name === 'TimeoutError' ? 'timeout' : 'stopped'
    log?.record({ event: 'run.end', outcome, error: message(signal.aborted ? signal.reason : error) })
    signal.throwIfAborted()
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
    await log?.flush()
  }
}

function reply(request: ComputerRequest, desktop: Desktop, model: string, signal: AbortSignal) {
  const { auth } = request
  const login = auth.kind === 'login' ? auth.account : undefined
  const computer = computerTools(desktop, request.permissions, kind => request.onAction?.(kind), request.diagnostics)
  const agent = makeAgent({
    query: ({ prompt, options }) => query({
      prompt, options: {
        ...options, tools: [], websocket: true, parallelToolCalls: false,
        onDiagnostic: request.diagnostics?.record
      }
    }),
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
    prompt: [{ type: 'text', text: request.instruction }],
    modules: [computer]
  }, {
    text: delta => request.onText?.(delta),
    checkpoint() {},
    step: async () => {},
    attach: async () => {}
  }, signal)
}
