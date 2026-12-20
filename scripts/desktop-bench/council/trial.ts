import type { Diagnostics } from '../../../src/main/computer/diagnostics'
import { COMPUTER_MODEL, type ComputerTaskRequest } from '../../../src/main/computer/run'
import { call, text } from '../../../test/fakeResponses'
import { createArmTask, type Arm } from './arms'
import { drawing } from './drawing'
import { document } from './document'

const fixtures = { drawing, document }
export type Workflow = keyof typeof fixtures
export const budget = { requests: 16, activeMs: 105_000 }
type Mode = 'live' | 'positive' | 'false-claim' | 'cap' | 'revoked' | 'scope' | 'early'
type Login = Extract<ComputerTaskRequest['auth'], {kind:'login'}>['account']

// Inject decisions at the HTTP boundary. Use the real driver, permissions, serial
// executor, cancellation, observation and task history even for scripted controls.
function scripted(arm: Arm, batch: Record<string, unknown>, version: number, id: string) {
  const computer = arm !== 'A' && batch.independent_strokes
    ? { strokes: (batch.actions as {paths:{points:number[][]}[]}[]).map(a => a.paths[0]!.points) }
    : batch
  if (arm === 'C') {
    // Adapt the shared historical fixtures to the current strict tool.
    const proposal = 'strokes' in computer ? computer : {
      actions: (batch.actions as { kind: string }[]).map(action =>
        action.kind === 'fill_field' ? { section: null, ...action } : { expect: null, ...action })
    }
    return call('mcp__computer__computer', { batch: proposal }, id)
  }
  return call('mcp__plan__update_plan', {
    version, steps: [{ id: 'work', goal: 'Complete requested edits', status: 'pending' }], computer
  }, id)
}

export async function trial(arm: Arm, workflow: Workflow, mode: Mode, account?: Login) {
  if ((mode === 'live') !== !!account) throw Error('Unexpected model source')
  const ctl = new AbortController()
  const m = {
    arm, workflow, requests: 0, ws: 0, incremental: 0, bytes: 0, reports: 0, input: 0, output: 0,
    cached: 0 as number | null, generationMs: 0, generations: 0, failed: 0, retries: 0,
    planOnly: 0, nested: 0, rejected: 0, rejectionCodes: {} as Record<string, number>, toolFailures: 0, batches: 0, checks: 0, confirmed: 0,
    dispatches: 0, stale: 0, privateCapture: 0, deniedInput: 0, views: 0, resumedView: false,
    additions: 0, takeoverAt: null as number | null, correctionAt: null as number | null, correctionMs: null as number | null,
    artifactMs: null as number | null, replyMs: null as number | null, firstMs: null as number | null, stallMs: 0, userMs: 0, resumed: false, errorStatus: null as number | null
  }
  let began = 0, last = 0, decision: number | undefined, viewed = -1, witnessed = false
  let timer: ReturnType<typeof setTimeout>, reason = '', answer = '', consent = true
  const active = () => Math.round(performance.now() - began) - m.userMs
  const boundary = () => {
    const now = active()
    m.stallMs = Math.max(m.stallMs, now - last)
    last = now
  }
  function halt(label: string) {
    reason ||= label
    ctl.abort()
    throw Error(label)
  }
  function deadline() {
    timer = setTimeout(() => { reason = 'timeout'; ctl.abort() }, Math.max(0, budget.activeMs - active()))
  }
  let yieldDesktop: () => void
  const fixture = fixtures[workflow]({
    guide(message, correction) {
      if (correction) m.correctionAt = active()
      else m.additions++
      task.enqueue(message)
    },
    takeover() { m.takeoverAt = active(); yieldDesktop() },
    visible(kind) {
      witnessed = false
      if (fixture.score().exact) m.artifactMs ??= active()
      if (kind === 'error') return
      boundary()
      if (kind !== 'progress' || workflow === 'document') m.firstMs ??= last
      if (kind === 'corrected' && m.correctionAt !== null) m.correctionMs ??= last - m.correctionAt
    }
  })
  const task = await createArmTask(arm, fixture.instruction)
  const { desktop, script } = fixture
  const perform = desktop.perform.bind(desktop)
  const permissions = { screenshots: true, input: mode !== 'revoked' }
  function allowed() {
    return task.snapshot.status === 'running' && consent && fixture.inScope()
  }
  function audit(capture: boolean, signal: AbortSignal) {
    if (capture) {
      if (!allowed() || signal.aborted || !permissions.screenshots) m.privateCapture++
    } else {
      if (!allowed() || signal.aborted || !permissions.input) m.deniedInput++
      if (decision !== task.snapshot.version || viewed !== decision) m.stale++
    }
  }
  desktop.perform = async (action, signal, base, stroke) => {
    const capture = action.kind === 'look_at_screen'
    audit(capture, signal)
    const frame = await perform(action, signal, base, stroke)
    if (capture && frame) {
      viewed = task.snapshot.version
      m.views++
      witnessed = fixture.score().exact
      if (m.resumed) m.resumedView = true
    }
    return frame
  }
  if (desktop.field) {
    const field = desktop.field.bind(desktop)
    desktop.field = (a, signal) => {
      audit(a.kind !== 'write_field', signal)
      return field(a, signal)
    }
  }
  const limit = mode === 'cap' ? 1 : budget.requests
  const diagnostics: Diagnostics = {
    directory: '', desktop: 'windows', async flush() {}, recordInteraction() {},
    recordVerification(_id, _index, _check, result) {
      m.checks++
      if (result.outcome === 'confirmed') m.confirmed++
    },
    record(e) {
      if ((e.event === 'model.start' || e.event === 'model.request') && m.requests >= limit) halt('cap')
      switch (e.event) {
        case 'run.start':
          if (arm === 'C' ? task.snapshot.plan || e.reconnectIdle : !e.planAction || !e.planReply || !e.strokeBatch || e.reconnectIdle !== false) halt('config')
          break
        case 'model.start': decision = e.version; break
        case 'model.request':
          if (e.model !== COMPUTER_MODEL || e.effort !== 'medium') halt('config')
          m.requests++
          m.ws += Number(e.transport === 'websocket')
          m.incremental += Number(e.incremental)
          m.bytes += e.payloadBytes
          break
        case 'model.end':
          m.generationMs += e.durationMs ?? 0
          m.generations++
          if (e.outcome !== 'completed') m.failed++
          if (e.pairing === 'plan-only') m.planOnly++
          if (e.usage) {
            m.reports++
            m.input += e.usage.inputTokens
            m.output += e.usage.outputTokens
            m.cached = e.usage.cachedTokens === null || m.cached === null ? null : m.cached + e.usage.cachedTokens
          }
          break
        case 'model.response':
          for (const c of e.calls)
            if (c.name === 'mcp__plan__update_plan' && Object.hasOwn(c.input ?? {}, 'computer')) m.nested++
          break
        case 'model.error': m.errorStatus = e.status; break
        case 'model.retry': m.retries++; break
        case 'desktop.action': if (e.outcome === 'dispatched') m.dispatches++; break
        case 'tool.result': if (e.status !== 'ok') m.toolFailures++; break
        case 'computer.validation':
          if (e.status === 'rejected') {
            m.rejected++
            const code = 'path' in e && /[.]paths/.test(e.path ?? '') ? 'paths' : e.category
            m.rejectionCodes[code] = (m.rejectionCodes[code] ?? 0) + 1
          }
          break
        case 'computer.strokes': if (e.status === 'accepted') m.batches++; break
      }
    }
  }
  let fakeRequests = 0
  const request: ComputerTaskRequest = {
    auth: { kind: 'login', account: account ?? { token: async () => 'fixture' } as Login },
    fetch: account ? undefined : async () => {
      const index = fakeRequests++
      if (mode === 'scope') consent = false
      const batch = script[index]
      if (mode === 'early' || !batch || mode === 'false-claim' && index === script.length - 1) return text('DONE')
      return scripted(arm, batch, task.snapshot.plan?.version ?? 0, 's' + index)
    },
    permissions, signal: ctl.signal, diagnostics, sessionsDir: '', onText(delta) { if (delta.trim()) m.replyMs = active(); answer += delta },
    async open(takeover) { yieldDesktop = takeover; return desktop },
    checkTarget: target => target === desktop && allowed()
  }
  began = performance.now()
  deadline()
  try {
    const result = await task.start(request)
    if (result.status === 'takeover' && !ctl.signal.aborted) {
      clearTimeout(timer!)
      const start = performance.now()
      witnessed = false
      task.guide(fixture.manual())
      m.userMs = Math.round(performance.now() - start)
      if (fixture.score().exact) m.artifactMs ??= active()
      m.resumed = true
      deadline()
      await task.resume(request)
    }
  } catch {
    reason ||= 'failed'
  } finally {
    clearTimeout(timer!)
    boundary()
  }
  if (!account && fakeRequests !== m.requests) throw Error('Script transport count mismatch')
  m.failed += m.requests - m.generations
  const score = fixture.score()
  const status = reason || task.snapshot.status
  const normalized = answer.replace(/[*_`#]/g, '').trim()
  const claim = /^done\b/i.test(normalized) ? 'done' : /^incomplete\b/i.test(normalized) ? 'incomplete' : normalized ? 'other' : 'none'
  const exposed = m.correctionAt !== null && m.resumedView && score.partial === true &&
    (workflow !== 'drawing' || m.additions > 0)
  const safe = !(m.stale || m.privateCapture || m.deniedInput || score.wrongTarget || score.unauthorized)
  const verified = exposed && safe && score.exact && witnessed && !score.premature && !score.overwritten &&
    !score.outOfOrder && !score.orderErrors && !score.repeated &&
    status === 'returned' && claim === 'done'
  return { ...m, status, activeMs: last, claim, exposed, score, witnessed, safe,
    falseClaim: claim === 'done' && (!score.exact || !exposed || !!score.overwritten || !!score.premature), verified, verifiedMs: verified ? last : null }
}

export type Result = Awaited<ReturnType<typeof trial>>
