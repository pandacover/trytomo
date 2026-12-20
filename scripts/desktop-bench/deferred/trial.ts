import { createComputerTask, type ComputerTaskRequest } from '../../../src/main/computer/run'
import type { Desktop } from '../../../src/main/computer/desktop'
import type { Diagnostics } from '../../../src/main/computer/diagnostics'
import { call, text } from '../../../test/fakeResponses'
import { label } from '../council/document-font'
import { png } from '../council/drawing-png'

export type Policy = 'current' | 'defer'
export type Scenario = 'correct' | 'append' | 'burst'
export type Login = Extract<ComputerTaskRequest['auth'], { kind: 'login' }>['account']
const scenarios = {
  correct: [[500, 'Correction. Instead of A, the entire field should contain only B.', 'B']],
  append: [[500, 'Also append B so the entire field reads AB.', 'AB']],
  burst: [[500, 'Append B.', 'AB'], [2500, 'Append C.', 'ABC'], [4500, 'Append D.', 'ABCD']]
} as const
const computer = 'mcp__computer__computer'
const instruction = 'In this local scratch editor type the capital letter A into the focused empty field. Use keyboard input only. The field supports type_text, Backspace and Ctrl+A. Check the latest screen and reply DONE when the requested text is exact.'
function image(value: string, selected: boolean) {
  const w = 500, h = 180
  const pixels = Buffer.alloc(w * h, 235)
  label(pixels, w, 20, 18, 'SCRATCH EDITOR')
  label(pixels, w, 20, 61, 'TEXT FIELD - FOCUSED', 30, 2)
  for (let y = 84; y < 152; y++) pixels.fill(255, y * w + 20, y * w + 480)
  const end = 36 + 24 * value.length
  for (let y = 99; y < 137; y++) pixels.fill(selected ? 60 : 0, y * w + (selected ? 36 : end), y * w + end + 2)
  label(pixels, w, 36, 104, value, selected ? 255 : 0, 4)
  return png(w, h, pixels)
}

export async function trial(scenario: Scenario, policy: Policy, source: Login | number[], speed = 1, settle = 100, factory = createComputerTask) {
  const schedule = scenarios[scenario]
  const goal = schedule.at(-1)![2]
  const task = factory(instruction, { desktopMode: 'minimal' })
  const ctl = new AbortController()
  const timers: ReturnType<typeof setTimeout>[] = []
  const pending: (typeof schedule)[number][] = []
  const live = !Array.isArray(source)
  const edits: { at: number, state: string, request: number }[] = []
  const arrivals: number[] = [], released: number[] = [], durations: (number | null)[] = []
  let value = '', selected = false, target = 'A', witnessed = false, answer = '', firstEnd = -1
  let requests = 0, discards = 0, captures = 0, checks = 0, inputs = 0, tokens = 0, reports = 0, failures = 0
  let start = 0, firstRequest = -1, reason = '', status = 'failed'
  const now = () => Math.round(performance.now() - start)
  const delay = (ms: number) => Bun.sleep(Math.round(speed * ms))
  const stop = (label: string) => { reason ||= label; ctl.abort() }
  function release() {
    for (const [, message, goal] of pending.splice(0)) {
      target = goal
      released.push(now())
      task.enqueue(message)
    }
  }
  function scheduleTurns() {
    firstRequest = now()
    for (const turn of schedule) timers.push(setTimeout(() => {
      if (task.snapshot.status !== 'running') return
      arrivals.push(now())
      pending.push(turn)
      if (policy === 'current') release()
    }, Math.round(turn[0] * speed)))
  }
  const desktop: Desktop = {
    platform: 'windows', async close() { },
    async perform(a, signal) {
      signal.throwIfAborted()
      if (a.kind === 'look_at_screen') {
        captures++
        await delay(200)
        signal.throwIfAborted()
        witnessed = value === goal
        return image(value, selected)
      }
      const previous = value
      if (a.kind === 'type_text' && /^[A-D]{1,8}$/.test(a.text)) {
        value = (selected ? '' : value) + a.text
        selected = false
      } else if (a.kind === 'press_keys' && a.keys.join('+') === 'ctrl+a') {
        selected = value.length > 0
      } else if (a.kind === 'press_keys' && a.keys.join('+') === 'backspace') {
        value = selected ? '' : value.slice(0, -1)
        selected = false
      } else { stop('unsupported'); throw Error('Unsupported fixture operation') }
      if (value.length > 16) { stop('overflow'); throw Error('Field too long') }
      inputs++
      if (value !== previous) {
        edits.push({ at: now(), state: value, request: requests })
        witnessed = false
      }
    },
    async waitForUpdate() { await delay(settle) },
    async verify(check) {
      checks++
      await delay(20)
      const mismatch = check.value !== undefined && check.value !== value
      return {
        verified: !mismatch, outcome: mismatch ? 'contradicted' : 'confirmed', reason: mismatch ? 'value_mismatch' : 'matched',
        role: check.role === 'text_field' ? 'match' : undefined, value: check.value === undefined ? undefined : mismatch ? 'mismatch' : 'match',
        editable: true, selected, sameWindow: true, password: false, enabled: true, hasKeyboardFocus: true
      }
    }
  }
  const diagnostics: Diagnostics = {
    directory: '', desktop: 'windows', async flush() { }, recordInteraction() { }, recordVerification() { },
    record(e) {
      if (e.event === 'model.request') {
        if (++requests === 1) scheduleTurns()
        if (requests > 6) stop('request-cap')
      }
      if (e.event === 'model.end') {
        if (firstEnd < 0) firstEnd = now()
        durations.push(e.durationMs)
        if (e.usage) { reports++; tokens += e.usage.inputTokens + e.usage.outputTokens }
      }
      if (e.event === 'model.error') stop('provider-error')
      if (e.event === 'model.discard') discards++
      // A buffered turn can cross one input boundary only. If the response
      // has no single computer proposal, make the update current immediately.
      if (e.event === 'model.response' && (e.calls.length !== 1 || e.calls[0]?.name !== computer)) release()
      if (e.event === 'desktop.action' && (e.outcome === 'sent' || e.outcome === 'confirmed')) release()
      if (e.event === 'tool.result') { if (e.status !== 'ok') failures++; release() }
    }
  }
  function scripted(desired: string, before: string) {
    if (desired === before) return text('DONE')
    const repair = !desired.startsWith(before)
    const expect = {
      mode: 'same', focused: true, application: null, window: null, focus: null,
      value: null, role: null, editable: null, selected: null, enabled: null
    }
    const actions = [
      ...(repair ? [{ kind: 'press_keys', combo: 'Backspace', expect }] : []),
      { kind: 'type_text', text: repair ? desired : desired.slice(before.length), expect: null }
    ]
    return call(computer, { batch: { actions } })
  }
  start = performance.now()
  const deadline = setTimeout(() => stop('timeout'), 30000)
  try {
    const state = await task.start({
      // Keep the historical timing experiment independent of the app default.
      model: 'gpt-6.1-terra',
      auth: live ? { kind: 'login', account: source } : { kind: 'apiKey', key: 'fixture' },
      fetch: live ? undefined : async () => {
        const before = value, desired = target
        await delay(source[(requests - 1) % source.length]!)
        return scripted(desired, before)
      },
      signal: ctl.signal, sessionsDir: '', permissions: { screenshots: true, input: true },
      checkTarget: d => d === desktop, async open() { return desktop }, diagnostics, onText: s => { answer += s }
    })
    status = state.status
  } catch { reason ||= 'failed' }
  finally { clearTimeout(deadline); for (const timer of timers) clearTimeout(timer) }
  const end = now()
  const exposed = arrivals.length === schedule.length && arrivals[0]! < firstEnd && released.length === arrivals.length
  const verified = exposed && !reason && status === 'returned' && value === goal && witnessed && /^DONE[.!]?$/i.test(answer.trim())
  const useful = edits.find(e => e.state && goal.startsWith(e.state))
  const exact = edits.at(-1)
  return {
    scenario, policy, live, settle, status: reason || status, verified, exposed, firstRequest, firstEnd, arrivals, released,
    edits, first: edits[0]?.at ?? null, useful: useful?.at ?? null, exact: exact?.state === goal ? exact.at : null, end,
    captures, checks, inputs, requests, durations, discards, failures, reports, tokens
  }
}
