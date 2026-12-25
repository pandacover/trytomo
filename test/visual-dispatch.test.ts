import { expect, test } from 'bun:test'
import type { Action, Frame } from '../src/main/computer/desktop'
import { createComputerTask } from '../src/main/computer/run'
import { call, fakeApi, text } from './fakeResponses'
import { overlayScreen, trigger } from './visual-overlay-screen'
import { rgbScreen } from './visual-screen'

const left = { x: 306, y: 266 }
const right = { x: 756, y: 266 }
const computer = 'mcp__computer__computer'
const click = (point: typeof left) => call(computer, {
  batch: { actions: [{ kind: 'click', ...point, button: null, count: null, expect: null }] }
})
function rectangles(a: number, b: number) {
  return rgbScreen(1440, 810, (row, y) => {
    row.fill(252)
    if (y >= 253 && y < 279) {
      row.fill(a, 270 * 3, 342 * 3)
      row.fill(b, 720 * 3, 792 * 3)
    }
  })
}
const initial = rectangles(120, 190)
const direct = rectangles(230, 190)
const remote = rectangles(120, 20)
const smallTarget = (x: number, fixedLeft = false) => rgbScreen(1440, 810, (row, y) => {
  row.fill(252)
  if (y >= left.y - 6 && y < left.y + 6) {
    if (fixedLeft) row.fill(0, (left.x - 6) * 3, (left.x + 6) * 3)
    row.fill(60, (x - 6) * 3, (x + 6) * 3)
  }
})
const clean = overlayScreen()
const tooltip = overlayScreen('tooltip')
const status = overlayScreen('status')

type Timing = 'one sample' | 'second read pending' | 'settled' | 'until invalidated'
type Interrupt = 'stop' | 'pause' | 'takeover' | 'screenshots' | 'input' | 'guidance'

// Drive the actual observer, query and executor. The first proposal selects the
// darker rectangle in the original view. Only a fresh decision can pick the right one.
async function run(timing: Timing, frames: readonly Frame[], options: {
  goal?: string
  interrupt?: Interrupt
  failConfirmation?: boolean
  baseline?: Frame
  afterTrigger?: Frame
  proposal?: Response
} = {}) {
  const { afterTrigger, interrupt } = options
  const goal = options.goal ?? (afterTrigger ? 'Click the toolbar, then mark the canvas.' : 'Click the darker rectangle.')
  const task = createComputerTask(goal, {
    desktopMode: 'minimal', continuousObservation: true, concurrent: true, checkClicks: false
  })
  const permissions = { screenshots: true, input: true }
  const answer = Promise.withResolvers<void>()
  const responded = Promise.withResolvers<void>()
  const inputs: Action[] = []
  const invalidations: string[] = []
  const events: unknown[] = []
  const setup = afterTrigger ? [click(trigger)] : []
  const next = () => inputs.length > setup.length || !permissions.input ? text('Done') : click(right)
  const api = fakeApi(...setup, async () => {
    await answer.promise
    return options.proposal ?? click(left)
  }, next, next)
  let current = afterTrigger ? clean : options.baseline ?? initial
  let samples = 0
  let reading = false
  let overlap = false
  const state = await task.start({
    auth: { kind: 'login', account: { token: async () => 'fixture', refresh: async () => 'fixture', invalidate() {} } },
    sessionsDir: '', fetch: api.fetch, permissions, checkTarget: () => true, signal: AbortSignal.timeout(3500),
    diagnostics: {
      desktop: 'synthetic', directory: '', async flush() {}, recordInteraction() {}, recordVerification() {},
      record(event) {
        events.push(event)
        if (event.event === 'decision.invalidate') {
          invalidations.push(event.source ?? 'unknown')
          answer.resolve()
        }
        if (event.event === 'visual.sample' && event.phase === 'inference' &&
            (timing === 'one sample' || timing === 'settled' && samples >= 2)) answer.resolve()
        if (event.event === 'model.response' && reading) responded.resolve()
      }
    },
    open: async takeover => ({
      platform: afterTrigger ? 'macos' : 'windows', async close() {},
      async perform(action) {
        if (reading) overlap = true
        if (action.kind !== 'look_at_screen') {
          inputs.push(action)
          if (afterTrigger && inputs.length === 1) current = afterTrigger
          return
        }
        if (!action.passive) return current
        reading = true
        current = frames[Math.min(samples++, frames.length - 1)]!
        if (options.failConfirmation && samples === 2) {
          reading = false
          throw new Error('Passive confirmation unavailable')
        }
        if (timing === 'second read pending' && samples === 2) {
          answer.resolve()
          await responded.promise
          if (interrupt === 'guidance') task.enqueue('Choose the right one instead.')
          if (interrupt === 'input' || interrupt === 'screenshots') permissions[interrupt] = false
          if (interrupt === 'takeover') takeover()
          if (interrupt === 'pause') task.pause()
          if (interrupt === 'stop') task.stop()
        }
        reading = false
        return current
      }
    })
  })
  expect(overlap).toBe(false)
  if (afterTrigger) expect(inputs.shift()).toMatchObject({ kind: 'click', ...trigger })
  return { state, inputs, events, samples, invalidations, requests: api.requests.slice(setup.length) }
}

for (const timing of ['one sample', 'second read pending'] as const) {
  for (const [label, frames] of [
    ['direct change', [direct]], ['remote change', [remote]], ['changing again', [direct, remote]]
  ] as const) {
    test(`${timing} with ${label} discards the stale click and refreshes before choosing`, async () => {
      const result = await run(timing, frames)
      expect(result.state.status).toBe('returned')
      expect(result.inputs).toMatchObject([{ kind: 'click', ...right }])
      expect(result.invalidations).toEqual(['visual'])
      expect(JSON.stringify(result.requests[1]!.body.input)).toContain(frames.at(-1)!.data)
    })
  }
}

test('a broad scene change replaces the decision before it proposes an action', async () => {
  const changed = rgbScreen(1440, 810, (row, y) => {
    row.fill(150)
    if (y >= 253 && y < 279) row.fill(20, 720 * 3, 792 * 3)
  })
  const result = await run('until invalidated', [changed])
  expect(result.requests[0]!.signal?.aborted).toBe(true)
  expect(result.invalidations).toEqual(['visual'])
  expect(result.inputs).toMatchObject([{ kind: 'click', ...right }])
})

test('a quiet poll needs no extra read or replacement', async () => {
  const result = await run('one sample', [initial])
  expect(result.samples).toBe(1)
  expect(result.inputs).toMatchObject([{ kind: 'click', ...left }])
  expect(result.requests).toHaveLength(2)
})

test('a 12-pixel target moving away from the proposed click requires a fresh choice', async () => {
  const result = await run('one sample', [smallTarget(right.x)], { baseline: smallTarget(left.x) })
  expect(result.inputs).toMatchObject([{ kind: 'click', ...right }])
  expect(result.invalidations).toEqual(['visual'])
})

test('a minor change away from the proposed click needs no extra read or replacement', async () => {
  const result = await run('one sample', [smallTarget(right.x + 20, true)], { baseline: smallTarget(right.x, true) })
  expect(result.samples).toBe(1)
  expect(result.inputs).toMatchObject([{ kind: 'click', ...left }])
  expect(result.requests).toHaveLength(2)
})

test('a transient change that reverts on confirmation permits the original click', async () => {
  const result = await run('one sample', [direct, initial])
  expect(result.samples).toBe(2)
  expect(result.inputs).toMatchObject([{ kind: 'click', ...left }])
  expect(result.requests).toHaveLength(2)
  expect(JSON.stringify([result.events, result.requests])).not.toContain(direct.data)
})

test('a failed confirmation leaves the proposal stale without retrying the passive read', async () => {
  const result = await run('one sample', [remote], { failConfirmation: true })
  expect(result.samples).toBe(2)
  expect(result.inputs).toMatchObject([{ kind: 'click', ...right }])
  expect(result.invalidations).toEqual(['visual'])
})

for (const [interrupt, status] of [
  ['pause', 'paused'], ['stop', 'stopped'], ['takeover', 'takeover'], ['screenshots', 'paused'], ['input', 'returned']
] as const) {
  test(`${interrupt} while handing off a pending read prevents dispatch`, async () => {
    const result = await run('second read pending', [direct, initial], { interrupt })
    expect(result.state.status).toBe(status)
    expect(result.inputs).toBeEmpty()
    expect(result.samples).toBe(2)
  })
}

test('guidance retires a late sample together with its proposal', async () => {
  const result = await run('second read pending', [direct], { interrupt: 'guidance' })
  expect(result.inputs).toMatchObject([{ kind: 'click', ...right }])
  expect(result.invalidations).toEqual(['guidance'])
  expect(JSON.stringify(result.requests[1]!.body.input)).toContain('Choose the right one instead.')
})

for (const [label, afterTrigger, frame, target, goal] of [
  ['tooltip appearing', clean, tooltip, { x: 270, y: 156 }, 'Check the tooltip, then mark the canvas.'],
  ['microphone disappearing', status, clean, { x: 720, y: 600 }, 'Wait for the microphone icon to disappear, then mark the canvas.']
] as const) {
  test(`${label} replaces the decision early when the user specifically asked about it`, async () => {
    const result = await run('until invalidated', [frame], { afterTrigger, goal })
    expect(result.requests[0]!.signal?.aborted).toBe(true)
    expect(result.invalidations).toEqual(['visual'])
    expect(result.inputs).toMatchObject([{ kind: 'click', ...right }])
  })

  test(`${label} preserves an unrelated proposal through two polls`, async () => {
    const result = await run('settled', [frame], { afterTrigger })
    expect(result.inputs).toMatchObject([{ kind: 'click', ...left }])
    expect(result.invalidations).toBeEmpty()
    expect(result.requests).toHaveLength(2)
  })

  test(`${label} over the proposed target requires a fresh choice`, async () => {
    const result = await run('settled', [frame], { afterTrigger, proposal: click(target) })
    expect(result.inputs).toMatchObject([{ kind: 'click', ...right }])
    expect(result.invalidations).toEqual(['visual'])
  })
}

test('a stroke crossing the changed region is stale even with both endpoints outside', async () => {
  const proposal = call(computer, { batch: { strokes: [[[180, 155], [360, 155]]] } })
  const result = await run('settled', [tooltip], { afterTrigger: clean, proposal })
  expect(result.inputs).toMatchObject([{ kind: 'click', ...right }])
  expect(result.invalidations).toEqual(['visual'])
})

test('a keyboard proposal cannot establish separation from a probable overlay', async () => {
  const proposal = call(computer, { batch: { actions: [{ kind: 'press_keys', combo: 'Enter', expect: null }] } })
  const result = await run('one sample', [tooltip], { afterTrigger: clean, proposal })
  expect(result.inputs).toMatchObject([{ kind: 'click', ...right }])
  expect(result.invalidations).toEqual(['visual'])
})

test('a remote region marked for preservation still matters when the stroke is distant', async () => {
  const proposal = call(computer, { batch: {
    strokes: [[[400, 300], [450, 300]]],
    edit: { intent: 'add', targets: [{ x: 390, y: 290, width: 70, height: 20 }],
      preserve: [{ x: 250, y: 150, width: 20, height: 10 }] }
  } })
  const result = await run('settled', [tooltip], { afterTrigger: clean, proposal })
  expect(result.inputs).toMatchObject([{ kind: 'click', ...right }])
  expect(result.invalidations).toEqual(['visual'])
})
