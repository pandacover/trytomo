import { afterEach, beforeEach, expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'
import { createDiagnostics, type Diagnostics } from '../src/main/computer/diagnostics'
import type { Desktop } from '../src/main/computer/desktop'
import { openNative } from '../src/main/computer/native'
import { Pill, type PillState } from '../src/main/pill/controller'
import { Voice, type Recognize, type VoiceBackend } from '../src/main/pill/voice'
import { fakeApi, call, calls, text, textEvents, type Responder } from './fakeResponses'
import { useTempDirs } from './kit'
import { withResponsesSocket } from './loopback'
import { screen } from './visual-screen'

const { tempDir } = useTempDirs('tomo-listening-')

// Exercise the actual launch defaults independently of the developer's shell.
const switches = [
  'TOMO_DESKTOP_MODE', 'TOMO_CONCURRENT', 'TOMO_CONTINUOUS_OBSERVATION', 'TOMO_WS_RECONNECT_IDLE',
  'TOMO_PLAN_ACTION', 'TOMO_PLAN_REPLY', 'TOMO_PLAN_PROMPT', 'TOMO_STROKE_BATCH', 'TOMO_CHECK_CLICKS'
]
const previous = new Map<string, string | undefined>()
beforeEach(() => {
  for (const key of switches) {
    previous.set(key, process.env[key])
    delete process.env[key]
  }
})
afterEach(() => {
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

async function until(predicate: () => boolean) {
  for (let i = 0; i < 500 && !predicate(); i++) await Bun.sleep(3)
  expect(predicate()).toBeTrue()
}

function fixture(...responses: Responder[]) {
  return setup(undefined, ...responses)
}

function setup(log: Diagnostics | undefined, ...responses: Responder[]) {
  return listeningSession(undefined, log, ...responses)
}

function listeningSession(backend: VoiceBackend | undefined, log: Diagnostics | undefined, ...responses: Responder[]) {
  const api = fakeApi(...responses)
  const sessionsDir = tempDir()
  const input: string[] = []
  const events: string[] = []
  let takeover!: () => void
  let emit!: Parameters<Recognize>[0]
  let state!: PillState
  const image = () => Buffer.from(JSON.stringify(input)).toString('base64')
  const control = {
    websocket: false,
    stroke: (_x: number, _signal: AbortSignal): void | Promise<void> => {},
    wait: undefined as Desktop['waitForUpdate'],
    verify: async (_signal: AbortSignal) => {},
    target: true,
    input: true,
    check: async () => true,
    afterInput: () => {},
    afterCapture: (): void | Promise<void> => {},
    checkClick: async (_x: number, _y: number, _signal: AbortSignal) => true,
    view: () => image(),
    size: { width: 100, height: 100 },
    close: async () => {}
  }
  const voice: Voice = new Voice((callback, continuous) => {
    if (!continuous) throw new Error('Expected continuous transcription')
    emit = callback
    return { audio() {}, end() {}, cancel() { events.push('disconnect') } }
  }, (command, token) => {
    events.push(command)
    if (command === 'listen') voice.receive('pcm', token, Buffer.alloc(3200, 1).toString('base64'))
  }, (token, kind, value) => pill.speech(token, kind, value, undefined, undefined, state.questionVersion ?? 0),
  (token, level) => pill.level(token, level))
  const pill: Pill = new Pill({
    backend,
    diagnostics: log,
    shortcut: 'F8',
    display(value) { state = value },
    audio: (command, token) => voice.command(command, token),
    window: async command => {
      events.push(command)
      return command !== 'check' || control.check()
    },
    request: () => ({
      auth: { kind: 'apiKey', key: 'fake' }, fetch: control.websocket ? undefined : api.fetch, sessionsDir,
      permissions: { screenshots: true, input: control.input }, signal: new AbortController().signal,
      checkTarget: () => control.target,
      open: async take => {
        events.push('open')
        takeover = take
        let released: Parameters<NonNullable<Desktop['onDragRelease']>>[0] | undefined
        return {
          platform: 'windows',
          onDragRelease(report) { released = report },
          async preflightStrokes(strokes) { events.push('preflight:' + strokes.length) },
          async perform(action, signal, baseline, position) {
            if (position) events.push(`stroke:${position}:${baseline}`)
            events.push(action.kind)
            if (action.kind === 'look_at_screen') {
              if (action.checkClicks) events.push('click reference')
              const data = control.view()
              await control.afterCapture()
              return { ...control.size, mimeType: 'image/png', data }
            }
            if (action.kind === 'click') return void input.push('click ' + action.x)
            if (action.kind === 'pointer_path') {
              for (const path of action.paths) {
                try { await control.stroke(path.points[0]!.x, signal) }
                finally { released?.('posted', signal.aborted ? 3 : null) }
                signal.throwIfAborted()
              }
              return
            }
            if (action.kind !== 'type_text') throw new Error('Unexpected action')
            input.push(action.text)
            control.afterInput()
          },
          checkClick: control.checkClick,
          waitForUpdate: control.wait,
          async verify(check, signal) {
            await control.verify(signal)
            return { verified: true, outcome: 'confirmed', reason: 'matched', sameWindow: true, enabled: true,
              application: check.application === 'Paint' ? 'match' : undefined,
              hasKeyboardFocus: true, password: false }
          },
          async close() { events.push('close'); await control.close() }
        }
      }
    })
  })
  pill.render()
  return {
    pill, events, control, input, image, requests: api.requests,
    get state() { return state }, get emit() { return emit },
    say: (value: string) => emit('final', value),
    take: () => takeover(),
    settled: () => until(() => !state.busy)
  }
}

const planName = 'mcp__plan__update_plan'
const computer = 'mcp__computer__computer'
const step = (id: string, goal: string, status = 'pending', ...dependsOn: string[]) => ({ id, goal, status, dependsOn })
const type = (text: string) => ({ kind: 'type_text', text })
function decision(version: number, steps: ReturnType<typeof step>[], ...actions: object[]) {
  return calls([
    { id: 'plan' + version, name: planName, args: { version, steps } },
    { id: 'input' + version, name: computer, args: { actions } }
  ])
}

test('the screen disclosure and decision settings reflect the same launch options', async () => {
  for (const enabled of [true, false]) {
    if (!enabled) {
      process.env.TOMO_CONTINUOUS_OBSERVATION = '0'
      process.env.TOMO_CONCURRENT = '0'
      process.env.TOMO_WS_RECONNECT_IDLE = '0'
    }
    const log = await createDiagnostics('windows', tempDir())
    const f = setup(log, text('Ready'))
    expect(f.state.screenSampling).toBe(enabled)
    // A later environment change must not silently change the disclosed setting.
    process.env.TOMO_CONTINUOUS_OBSERVATION = enabled ? '0' : '1'
    f.pill.listen()
    f.say('Describe the window')
    await f.settled()
    f.pill.endListening()
    expect((await rows(log)).find(e => e.event === 'run.start')).toMatchObject({
      desktopMode: 'minimal', concurrent: enabled, continuousObservation: enabled, reconnectIdle: enabled, checkClicks: false
    })
  }
})

test('hands-free launch switches independently disable combined decisions without requiring diagnostics', async () => {
  process.env.TOMO_DESKTOP_MODE = 'planned'
  for (const [a, r, action, reply] of [
    [undefined, undefined, true, true], ['1', '0', true, false], ['0', '1', false, true],
    ['0', '0', false, false], ['true', '1', false, true]
  ] as const) {
    if (a !== undefined) process.env.TOMO_PLAN_ACTION = a
    if (r !== undefined) process.env.TOMO_PLAN_REPLY = r
    const mark = step('box', 'blue box')
    const plan = { version: 0, steps: [mark] }
    const done = { version: 1, steps: [{ ...mark, status: 'done' }] }
    const draw = { actions: [type('blue box')] }
    const f = fixture(
      ...(action ? [call(planName, { ...plan, computer: draw })] : [call(planName, plan), call(computer, draw)]),
      ...(reply ? [call(planName, { ...done, reply: 'Box visible.' })] : [call(planName, done), text('Box visible.')])
    )
    f.pill.listen()
    f.say('Draw a blue box')
    await f.settled()
    const schema = f.requests[0]!.body.tools.find((t: { name: string }) => t.name === planName).parameters
    expect('computer' in schema.properties).toBe(action)
    expect('reply' in schema.properties).toBe(reply)
    expect(f.input).toEqual(['blue box'])
    expect(f.state.reply).toBe('Box visible.')
    expect(f.pill.snapshot).toMatchObject({ status: 'returned', plan: { version: 2 } })
    expect(f.requests).toHaveLength(4 - Number(action) - Number(reply))
    f.pill.endListening()
  }
})

// The scripted provider operates a tiny simulated drawing console. The real
// runtime owns turn ordering, tool validation, permissions and delivery.
test('related speech revises a drawing before dispatch, during a batch and after a reply', async () => {
  process.env.TOMO_DESKTOP_MODE = 'planned'
  const open = step('open', 'Open Excalidraw')
  const opened = { ...open, status: 'done' }
  const blue = step('rect', 'blue rectangle', 'pending', 'open')
  const red = { ...blue, goal: 'red rectangle' }
  const circle = step('circle', 'adjacent circle', 'pending', 'rect')
  const square = step('square', 'adjacent square', 'pending', 'rect')
  const arrow = step('arrow', 'connect them', 'pending', 'rect', 'square')
  const drawn = [opened, { ...red, status: 'done' }, { ...circle, status: 'superseded' }]
  const complete = [...drawn, { ...square, status: 'done' }, arrow]
  const pending = Promise.withResolvers<Response>()
  const f = fixture(
    decision(0, [open], type('open')),
    () => pending.promise,
    decision(1, [opened, blue, circle], { ...type('blue rectangle'), expect: { focused: true } }, type('circle')),
    decision(2, [opened, red, circle], type('recolor red')),
    text('Rectangle updated.'),
    decision(3, [...drawn, square, arrow], type('adjacent square')),
    decision(4, complete, type('connect')),
    call(planName, { version: 5, steps: complete.map(s => s.id === 'arrow' ? { ...s, status: 'done' } : s) }),
    text('Connected.')
  )
  f.pill.listen()
  f.emit('partial', 'Unsubmitted')
  expect(f.state.transcript).toBe('')
  expect(f.requests).toHaveLength(0)
  f.say('Open Excalidraw')
  await until(() => f.requests.length === 2)
  expect(f.input).toEqual(['open'])
  const id = f.pill.snapshot!.id
  f.say('draw a blue rectangle')
  f.say('put a circle next to it')
  expect(f.state.transcript).toBe('put a circle next to it')
  expect(f.requests[1]!.signal?.aborted).toBeTrue()
  expect(f.state.handsFree).toBeTrue()
  expect(f.events.filter(e => e === 'open')).toHaveLength(1)
  const canvas: { left?: string; right?: string; arrow?: string } = {}
  f.control.afterInput = () => {
    switch (f.input.at(-1)) {
      case 'blue rectangle':
        canvas.left = 'blue rectangle'
        f.say('actually make the rectangle red')
        break
      case 'recolor red': canvas.left = canvas.left?.replace('blue', 'red'); break
      case 'adjacent square': canvas.right = 'square'; break
      case 'connect': canvas.arrow = canvas.left + ' → ' + canvas.right; break
    }
  }
  pending.resolve(decision(1, [open], type('obsolete')))
  await f.settled()
  expect(f.state.reply).toBe('Rectangle updated.')
  expect(f.input).toEqual(['open', 'blue rectangle', 'recolor red'])
  expect(f.pill.snapshot!.progress[1]).toMatchObject({ stepId: 'rect', outcome: 'dispatched' })
  expect(JSON.stringify(f.requests[3]!.body.input)).toContain('dispatched')
  expect(f.events.filter(e => e === 'open')).toHaveLength(1)
  f.say('replace the circle with a square')
  f.say('connect them with an arrow')
  await f.settled()
  expect(f.state.reply).toBe('Connected.')
  expect(canvas).toEqual({ left: 'red rectangle', right: 'square', arrow: 'red rectangle → square' })
  expect(f.input).toEqual(['open', 'blue rectangle', 'recolor red', 'adjacent square', 'connect'])
  expect(f.pill.snapshot).toMatchObject({ id, attempt: 2, plan: { version: 6 } })
  expect(f.pill.snapshot!.plan!.steps.map(s => [s.id, s.goal, s.status])).toEqual([
    ['open', 'Open Excalidraw', 'done'], ['rect', 'red rectangle', 'done'], ['circle', 'adjacent circle', 'superseded'],
    ['square', 'adjacent square', 'done'], ['arrow', 'connect them', 'done']
  ])
  expect(f.pill.snapshot!.instructions.map(i => i.text)).toEqual(['Open Excalidraw', 'draw a blue rectangle',
    'put a circle next to it', 'actually make the rectangle red', 'replace the circle with a square', 'connect them with an arrow'])
  expect(JSON.stringify(f.requests.map(r => r.body.input))).not.toMatch(/Unsubmitted|obsolete/)
  expect(f.events.filter(e => e === 'open')).toHaveLength(2)
  f.pill.endListening()
  expect(f.pill.snapshot).toBeUndefined()
  expect(f.events.slice(-2)).toEqual(['disconnect', 'cancel'])
})

for (const interruption of ['spoken stop', 'mouse', 'recognition error']) {
  test(interruption + ' pauses pending work, ignores late speech, and requires a fresh explicit resume', async () => {
    process.env.TOMO_DESKTOP_MODE = 'planned'
    const old = Promise.withResolvers<Response>()
    const f = fixture(() => old.promise, decision(0, [step('a', 'append')], type('new')), text('Done.'))
    f.pill.listen()
    f.say('Start')
    await until(() => f.requests.length === 1)
    f.say('And continue')
    const late = f.emit
    if (interruption === 'mouse') f.take()
    else if (interruption === 'recognition error') f.emit('error', 'Connection lost')
    else f.emit('partial', 'Stop!')
    expect(f.state.handsFree).toBeFalse()
    await f.settled()
    expect(f.state.phase).toBe(interruption === 'mouse' ? 'takeover' : 'paused')
    f.input.push('manual')
    const manual = f.image()
    f.pill.listen()
    late('final', 'late words')
    f.say('Preserve my edit')
    old.resolve(decision(0, [step('bad', 'obsolete')], type('obsolete')))
    expect(f.requests).toHaveLength(1)
    await f.pill.resume()
    await f.settled()
    expect(JSON.stringify(f.requests[1]!.body.input)).toContain(manual)
    expect(f.input).toEqual(['manual', 'new'])
    expect(f.pill.snapshot!.instructions.map(i => i.text)).toEqual(['Start', 'And continue', 'Preserve my edit'])
    f.say('stop.')
    expect(f.state.phase).toBe('paused')
    f.pill.stop()
    expect(f.pill.snapshot?.status).toBe('stopped')
  })
}

test('review, preflight cancellation, and late speech cannot start a task', async () => {
  const f = fixture()
  f.pill.reviewVoice(true)
  f.pill.listen()
  expect(f.state.handsFree).toBeFalse()
  f.pill.reviewVoice(false)
  const gate = Promise.withResolvers<boolean>()
  f.control.check = () => gate.promise
  f.pill.listen()
  f.say('Try')
  f.say('Again')
  f.pill.endListening()
  gate.resolve(true)
  f.emit('final', 'Late')
  await Bun.sleep(10)
  expect(f.requests).toHaveLength(0)
  expect(f.state).toMatchObject({ handsFree: false, busy: false, active: false })
})

test('no stale completion after a burst and no dispatch without a current plan', async () => {
  process.env.TOMO_DESKTOP_MODE = 'planned'
  const first = Promise.withResolvers<Response>()
  const f = fixture(() => first.promise, call(computer, { actions: [type('rejected')] }),
    decision(0, [step('a', 'latest')], type('only once')), text('Current'))
  f.pill.listen()
  f.say('Start')
  await until(() => f.requests.length === 1)
  for (let i = 0; i < 30; i++) f.say('Addition ' + i)
  first.resolve(text('Obsolete completion'))
  await f.settled()
  expect(f.state.reply).toBe('Current')
  expect(f.requests).toHaveLength(4)
  expect(f.pill.snapshot!.instructions).toHaveLength(31)
  expect(f.requests[1]!.body.input.filter((item: { role?: string }) => item.role === 'user')).toHaveLength(1)
  expect(JSON.stringify(f.requests[1]!.body.input)).toMatch(/Start.*Addition 0.*Addition 29/)
  expect(f.events.filter(e => e === 'open')).toHaveLength(1)
  expect(f.input).toEqual(['only once'])
  f.pill.stop()
})

test('stop during preflight keeps confirmed instructions and invalidates the pending focus check', async () => {
  const gate = Promise.withResolvers<boolean>()
  const f = fixture(text('Resumed'))
  f.control.check = () => gate.promise
  f.pill.listen()
  f.say('Start')
  await until(() => f.events.includes('check'))
  f.say('Add a title')
  f.say('Stop!')
  gate.resolve(true)
  await Bun.sleep(5)
  expect(f.pill.snapshot?.instructions.map(i => i.text)).toEqual(['Start', 'Add a title'])
  expect(f.state).toMatchObject({ phase: 'paused', busy: false, handsFree: false })
  expect(f.requests).toHaveLength(0)
  f.pill.listen()
  const second = Promise.withResolvers<boolean>()
  f.control.check = () => second.promise
  const resuming = f.pill.resume()
  f.say('pause')
  second.resolve(true)
  await resuming
  expect(f.requests).toHaveLength(0)
  f.control.check = async () => true
  await f.pill.resume()
  await f.settled()
  expect(f.state).toMatchObject({ reply: 'Resumed', handsFree: false })
})

test('turns during desktop close wait for exclusive access and obsolete text stays hidden', async () => {
  const gate = Promise.withResolvers<void>()
  const f = fixture(text('Old answer'), text('Current answer'))
  f.control.close = () => gate.promise
  f.pill.listen()
  f.say('Start')
  await until(() => f.events.includes('close'))
  f.say('Also this')
  expect(f.events.filter(e => e === 'open')).toHaveLength(1)
  gate.resolve()
  await f.settled()
  expect(f.state.reply).toBe('Current answer')
  expect(f.events.filter(e => e === 'open' || e === 'close')).toEqual(['open', 'close', 'open', 'close'])
  expect(JSON.stringify(f.requests[1]!.body.input)).toContain('Also this')
  f.pill.stop()
})

for (const backend of ['moonshine', 'elevenlabs'] as const) {
  for (const mode of ['minimal', 'planned'] as const) {
    test(`${backend} ${mode} hands-free uses the current profile choices in the next decision`, async () => {
      const log = await createDiagnostics('windows', tempDir())
      const choices = ['Singularity', 'Test', 'You']
      const question = 'Which profile?'
      const f = listeningSession(backend, log, call('mcp__task__ask_user', { question, choices }), ({ body }) => {
        // Simulate the model selecting the suggested profile only with the original transcript present.
        const prompt: string = body.input[0].content[0].text
        if (!prompt.includes('"text":"u."') || !prompt.includes('"matchedChoice":"You"')) return text('Missing context')
        return mode === 'minimal' ? call(computer, { batch: { actions: [type('You')] } })
          : decision(0, [step('select', 'Choose profile')], type('You'))
      }, text('Selected.'), text('Updated.'))
      process.env.TOMO_DESKTOP_MODE = mode
      f.pill.reviewVoice(false)
      f.pill.listen()
      f.say('Open a profile')
      await f.settled()
      expect(f.state.question).toBe(question + ' Singularity / Test / You')
      if (backend === 'elevenlabs') f.emit('partial', 'unfinished')
      expect(f.requests).toHaveLength(1)
      f.say('u.')
      await f.settled()
      expect(f.pill.snapshot!.instructions.at(-1)).toMatchObject({
        kind: 'answer', text: 'u.', question, source: 'speech', choices, matchedChoice: 'You'
      })
      expect(f.input).toEqual(['You'])
      expect(f.requests).toHaveLength(3)
      expect(f.events.filter(event => event === 'listen')).toHaveLength(1)
      expect(JSON.stringify(f.requests[1]!.body.input)).not.toContain('unfinished')
      f.say('type u literally')
      await f.settled()
      const next = f.pill.snapshot!.instructions.at(-1)!
      expect(next).toMatchObject({ kind: 'guidance', text: 'type u literally' })
      expect(next).not.toHaveProperty('source')
      f.pill.endListening()
      expect(JSON.stringify(await rows(log))).not.toMatch(/Singularity|matchedChoice|unfinished|type u literally/)
    })
  }
}

test('competing homophones leave the selection open, and later guidance overrides a spoken answer', async () => {
  const choices = ['You', 'U', 'Test']
  const ask = 'mcp__task__ask_user'
  const f = fixture(call(ask, { question: 'Which profile?', choices }),
    call(ask, { question: 'Which spelling?', choices }), text('Understood.'))
  f.pill.listen()
  f.say('Open a profile')
  await f.settled()
  expect(f.state.question).toContain('You / U / Test')
  f.say('u')
  await f.settled()
  const ambiguous = f.pill.snapshot!.instructions.at(-1)!
  expect(ambiguous).toMatchObject({ choices, source: 'speech', text: 'u' })
  expect(ambiguous).not.toHaveProperty('matchedChoice')
  const prompt = f.requests[1]!.body.input[0].content[0].text
  expect(prompt).toContain('ask_user before acting')
  expect(prompt).toContain(JSON.stringify(choices))
  f.say('test!')
  f.say('Actually cancel that')
  await f.settled()
  expect(f.pill.snapshot!.instructions.slice(-2)).toMatchObject([
    { kind: 'answer', text: 'test!', source: 'speech', matchedChoice: 'Test' },
    { kind: 'guidance', text: 'Actually cancel that' }
  ])
  expect(f.requests[2]!.body.input[0].content[0].text).toMatch(/matchedChoice.*Test.*Actually cancel that/)
  expect(f.input).toEqual([])
  f.pill.stop()
})

test('answering a question rechecks access, and loss of scope blocks the next queued decision', async () => {
  const pending = Promise.withResolvers<Response>()
  const f = fixture(call('mcp__task__ask_user', { question: 'Which shape?' }), () => pending.promise)
  f.pill.listen()
  f.say('Draw it')
  await f.settled()
  expect(f.state.question).toBe('Which shape?')
  f.say('A square')
  await until(() => f.requests.length === 2)
  expect(f.pill.snapshot!.instructions.at(-1)).toMatchObject({ kind: 'answer', question: 'Which shape?', text: 'A square' })
  f.control.target = false
  f.say('Use red')
  pending.resolve(decision(0, [step('a', 'Draw')], type('obsolete')))
  await f.settled()
  expect(f.input).toEqual([])
  expect(f.state).toMatchObject({ phase: 'paused', handsFree: false })
  expect(f.requests).toHaveLength(2)
})

test('terminal Stop invalidates a pending decision and all future input for its task', async () => {
  const pending = Promise.withResolvers<Response>()
  const f = fixture(() => pending.promise)
  f.pill.listen()
  f.say('Draw')
  await until(() => f.requests.length === 1)
  f.say('Make it red')
  f.pill.stop()
  pending.resolve(decision(0, [step('a', 'Draw')], type('obsolete')))
  f.say('Late')
  await f.pill.resume()
  await f.settled()
  expect(f.pill.snapshot).toMatchObject({ status: 'stopped', progress: [] })
  expect(f.pill.snapshot!.instructions).toHaveLength(2)
  expect(f.requests).toHaveLength(1)
  expect(f.input).toEqual([])
  expect(f.state.handsFree).toBeFalse()
})

test('hands-free diagnostics omit speech drafts, direct transcripts and plan arguments', async () => {
  process.env.TOMO_DESKTOP_MODE = 'planned'
  const log = await createDiagnostics('windows', tempDir())
  const f = setup(log, call(planName, { version: 0, steps: [step('a', 'private goal')] }), text('Done'))
  f.pill.listen()
  f.emit('partial', 'private draft')
  f.say('private instruction')
  await f.settled()
  f.pill.endListening()
  await log.flush()
  const events = await Bun.file(log.directory + '/events.jsonl').text()
  expect(events).toContain('mcp__plan__update_plan')
  expect(events).not.toContain('private')
  const history = f.requests[1]!.body.input
  expect(JSON.stringify(history.filter((item: { type: string }) => item.type !== 'message'))).not.toContain('private')
  expect(JSON.stringify(history.filter((item: { role?: string }) => item.role === 'assistant'))).toContain('private goal')
})

const stroke = (x: number) => ({ kind: 'pointer_path', mode: 'drag', paths: [{ points: [[x, 20], [x, 50]] }] })
const rows = async (log: Diagnostics) => {
  await log.flush()
  return (await Bun.file(log.directory + '/events.jsonl').text()).trim().split('\n').map(line => JSON.parse(line))
}

test('content diagnostics associate only accepted speech with each turn and task revision', async () => {
  const log = await createDiagnostics('windows', tempDir(), { captureContent: true })
  const focus = Promise.withResolvers<boolean>()
  const first = Promise.withResolvers<Response>()
  const f = listeningSession('moonshine', log, () => first.promise,
    call('mcp__task__ask_user', { question: 'Which size?', choices: ['Small', 'Large'] }), text('Done'))
  f.control.check = () => focus.promise
  f.pill.reviewVoice(false)
  f.pill.listen()
  f.emit('partial', 'discarded draft')
  f.say('Draw a triangle')
  await until(() => f.events.includes('check'))
  f.say('Make it blue')
  focus.resolve(true)
  await until(() => f.requests.length === 1)
  f.say('Actually use orange')
  first.resolve(text('Obsolete'))
  await f.settled()
  f.say('Large')
  await f.settled()
  const task = f.pill.snapshot!
  f.pill.endListening()
  const history = await rows(log)
  expect(history.find(e => e.event === 'listen.start')?.backend).toBe('moonshine')
  const submissions = history.filter(e => e.event === 'listen.submit')
  expect(submissions.map(e => [e.voiceTurn, e.kind, e.text, e.attempt])).toEqual([
    [1, 'instruction', 'Draw a triangle', null],
    [2, 'guidance', 'Make it blue', null],
    [3, 'guidance', 'Actually use orange', 1],
    [4, 'answer', 'Large', null]
  ])
  expect(submissions.map(e => [e.taskId, e.version])).toEqual(task.instructions.map(i => [task.id, i.version]))
  expect(JSON.stringify(history)).not.toContain('discarded draft')
})

test('unsubmitted speech stays private even with content diagnostics', async () => {
  const log = await createDiagnostics('windows', tempDir(), { captureContent: true })
  const f = setup(log)
  f.control.check = async () => false
  f.pill.listen()
  f.say('unconfirmed request')
  await f.settled()
  const history = await rows(log)
  expect(history.some(e => e.event === 'listen.commit')).toBeTrue()
  expect(history.some(e => e.event === 'listen.submit')).toBeFalse()
  expect(JSON.stringify(history)).not.toContain('unconfirmed request')
})

for (const interrupt of ['correction', 'takeover', 'spoken pause', 'terminal stop']) {
  test(interrupt + ' mid-stroke keeps uncertain input and never replays a partial path', async () => {
    process.env.TOMO_DESKTOP_MODE = 'planned'
    const log = await createDiagnostics('windows', tempDir())
    const first = step('a', 'first mark')
    const next = step('b', 'second mark')
    const f = setup(log,
      decision(0, [first, next], stroke(10)),
      decision(1, [{ ...first, status: 'done' }, { ...next, goal: 'shift second mark' }], stroke(60)),
      text('Checked.'))
    const terminal = interrupt === 'terminal stop'
    const correction = interrupt === 'correction'
    f.control.stroke = (x, signal) => {
      if (x === 60) return void f.input.push('shifted')
      f.input.push('prefix')
      if (correction) f.say('private correction')
      else if (terminal) f.pill.stop()
      else if (interrupt === 'takeover') f.take()
      else f.emit('partial', 'pause')
      if (!signal.aborted) f.input.push('suffix')
    }
    f.pill.listen()
    f.say('private request')
    await f.settled()
    if (!correction) {
      expect(f.input).toEqual(['prefix'])
      expect(f.state.handsFree).toBeFalse()
      expect(f.requests).toHaveLength(1)
      expect(f.pill.snapshot!.status).toBe(terminal ? 'stopped' : interrupt === 'takeover' ? 'takeover' : 'paused')
      f.input.push('manual repair')
      const repaired = f.image()
      if (!terminal) {
        f.pill.listen()
        f.say('private correction')
        expect(f.requests).toHaveLength(1)
      }
      await f.pill.resume()
      await f.settled()
      if (!terminal) expect(JSON.stringify(f.requests[1]!.body.input)).toContain(repaired)
    }
    expect(f.input).toEqual(terminal ? ['prefix', 'manual repair'] :
      ['prefix', correction ? 'suffix' : 'manual repair', 'shifted'])
    expect(f.pill.snapshot!.progress[0]).toMatchObject({ stepId: 'a', outcome: 'dispatched' })
    expect(f.requests).toHaveLength(terminal ? 1 : 3)
    const history = await rows(log)
    expect(history.filter(e => e.event === 'desktop.release')[0]).toMatchObject({
      outcome: 'posted', nativeStopToReleaseMs: correction ? null : 3
    })
    expect(history.filter(e => e.event === 'desktop.closed')[0]).toMatchObject({
      outcome: 'closed', stopToCloseMs: correction ? null : expect.any(Number)
    })
    expect(history.filter(e => e.event === 'model.end')[0]).toMatchObject({ pairing: 'plan-action' })
    if (correction) {
      expect(history.find(e => e.event === 'decision.invalidate')).toMatchObject({ previous: 1, version: 2 })
      expect(history.find(e => e.event === 'model.refresh')).toMatchObject({ version: 2 })
      expect(history.filter(e => e.event === 'desktop.action').map(e => e.version)).toEqual([1, 2, 2])
    }
    expect(JSON.stringify(history)).not.toContain('private')
    f.pill.stop()
    await log.flush()
  })
}

for (const minimal of [false, true]) {
  test(`${minimal ? 'minimal' : 'planned'} pill steers an active response with only confirmed additions and the latest permitted screen`, async () => {
    process.env.TOMO_CONCURRENT = '0'
    const log = await createDiagnostics('windows', tempDir())
    const f = setup(log)
    f.control.websocket = true
    const wire: Record<string, any>[] = []
    await withResponsesSocket((send, body) => {
      wire.push(body)
      if (wire.length === 1) return send({ type: 'response.created', response: { id: 'original' } })
      send({ type: 'response.steer.accepted', steer: { id: 'private-steer-id', previous_response_id: 'original' } })
      send({ type: 'response.incomplete', response: { id: 'original', output: [], incomplete_details: { reason: 'steered' } } })
      textEvents(['Current reply']).forEach(send)
    }, async () => {
      try {
        if (!minimal) process.env.TOMO_DESKTOP_MODE = 'planned'
        f.pill.listen()
        f.say('Read the title')
        await until(() => wire.length === 1)
        f.emit('partial', 'private draft')
        expect(f.pill.snapshot?.version).toBe(1)
        let captures = 0
        f.control.afterCapture = () => {
          if (++captures === 1) {
            f.input.push('changed screen')
            f.say('Use the second window')
          }
        }
        f.say('Include the date')
        await f.settled()
        expect(captures).toBe(2)
        expect(wire.map(item => item.type)).toEqual(['response.create', 'response.steer'])
        expect(wire[1]!.previous_response_id).toBe('original')
        const update = JSON.stringify(wire[1]!.input)
        expect(update).toMatch(/Include the date.*Use the second window/)
        expect(update).toContain(f.image())
        expect(update).not.toMatch(/Read the title|private draft/)
        expect(f.state).toMatchObject({ handsFree: true, reply: 'Current reply' })
        expect(f.pill.snapshot).toMatchObject({ attempt: 1, status: 'returned' })
        expect(f.events.filter(e => e === 'open')).toHaveLength(1)
        const history = await rows(log)
        expect(history.filter(e => e.event === 'model.steer')).toMatchObject([
          { phase: 'sent', request: 1, version: 3 }, { phase: 'accepted', request: 1 }
        ])
        expect(history.filter(e => e.event === 'model.start').map(e => e.version)).toEqual([1, 3])
        expect(history.filter(e => e.event === 'model.end').map(e => e.outcome)).toEqual(['incomplete', 'completed'])
        expect(JSON.stringify(history)).not.toMatch(/private|Read the title|Include the date|Use the second window/)
        if (minimal) expect(readdirSync(log.directory)).toEqual(['events.jsonl'])
        else expect(history.filter(e => e.event === 'desktop.observe').map(e => e.request)).toEqual([0, 1])
      } finally { await f.pill.close(); await log.flush() }
    })
  })
}

test('a response that ends during capture leaves one fresh observation for the next full request', async () => {
  process.env.TOMO_CONCURRENT = '0'
  const f = fixture()
  f.control.websocket = true
  const wire: Record<string, any>[] = []
  await withResponsesSocket((send, body) => {
    wire.push(body)
    if (wire.length === 1) {
      // Both events are in flight when the client starts observing. Complete
      // the capture on the next event loop turn, after the terminal frame.
      textEvents(['Obsolete']).forEach(send)
      f.input.push('new pixels')
      f.control.afterCapture = () => new Promise(resolve => setImmediate(resolve))
      f.say('Check the date too')
    } else textEvents(['Current']).forEach(send)
  }, async () => {
    try {
      f.pill.listen()
      f.say('Read the title')
      await f.settled()
      expect(wire.map(b => b.type)).toEqual(['response.create', 'response.create'])
      expect(wire[1]!.previous_response_id).toBeUndefined()
      const input = JSON.stringify(wire[1]!.input)
      expect(input).toContain(f.image())
      expect(input).toContain('Check the date too')
      expect(input).not.toContain('Obsolete')
      expect(f.events.filter(e => e === 'look_at_screen')).toHaveLength(2)
      expect(f.state.reply).toBe('Current')
    } finally { await f.pill.close() }
  })
})

for (const end of ['scope', 'takeover', 'spoken pause', 'terminal stop']) {
  test(end + ' during a WebSocket steering capture withholds the update and ends listening', async () => {
    process.env.TOMO_CONCURRENT = '0'
    const f = fixture()
    f.control.websocket = true
    const wire: string[] = []
    await withResponsesSocket((send, body) => {
      wire.push(body.type)
      send({ type: 'response.created', response: { id: 'original' } })
    }, async () => {
      try {
        f.pill.listen()
        f.say('Read the title')
        await until(() => wire.length === 1)
        f.control.afterCapture = () => {
          if (end === 'scope') f.control.target = false
          else if (end === 'takeover') f.take()
          else if (end === 'spoken pause') f.emit('partial', 'stop')
          else f.pill.stop()
        }
        f.say('Include the date')
        await f.settled()
        expect(wire).toEqual(['response.create'])
        expect(f.pill.snapshot?.status).toBe(end === 'takeover' ? 'takeover' : end === 'terminal stop' ? 'stopped' : 'paused')
        expect(f.state.handsFree).toBeFalse()
        expect(f.events.filter(e => e === 'look_at_screen')).toHaveLength(2)
        expect(f.input).toEqual([])
      } finally { await f.pill.close() }
    })
  })
}

for (const end of ['takeover', 'spoken stop', 'terminal stop']) {
  test(end + ' interrupts an accepted steer before the successor starts', async () => {
    process.env.TOMO_CONCURRENT = '0'
    const log = await createDiagnostics('windows', tempDir())
    let accepted = false
    const f = setup({ ...log, record(event) {
      log.record(event)
      if (event.event === 'model.steer' && event.phase === 'accepted') accepted = true
    } })
    f.control.websocket = true
    const wire: string[] = []
    await withResponsesSocket((send, body) => {
      wire.push(body.type)
      if (body.type === 'response.create') {
        send({ type: 'response.created', response: { id: 'original' } })
        f.say('Select blue instead')
      } else send({ type: 'response.steer.accepted', steer: { id: 'queued', previous_response_id: 'original' } })
    }, async () => {
      try {
        f.pill.listen()
        f.say('Select red')
        await until(() => accepted)
        if (end === 'takeover') f.take()
        else if (end === 'spoken stop') f.say('Stop!')
        else f.pill.stop()
        f.say('Late correction')
        await f.settled()
        expect(f.pill.snapshot?.status).toBe(end === 'takeover' ? 'takeover' : end === 'spoken stop' ? 'paused' : 'stopped')
        expect(f.pill.snapshot?.instructions.map(i => i.text)).toEqual(['Select red', 'Select blue instead'])
        expect(f.state.handsFree).toBeFalse()
        expect(wire).toEqual(['response.create', 'response.steer'])
        expect(f.input).toEqual([])
        expect(f.events.filter(e => e === 'look_at_screen')).toHaveLength(2)
      } finally { await f.pill.close(); await log.flush() }
    })
  })
}

for (const minimal of [false, true]) {
  test(`${minimal ? 'minimal' : 'planned'} pairs committed speech with pixels captured after the last change`, async () => {
    if (!minimal) process.env.TOMO_DESKTOP_MODE = 'planned'
    const held = Promise.withResolvers<Response>()
    const f = fixture(() => held.promise, ({ body }) => {
      const context = JSON.stringify(body.input.findLast((item: { role?: string }) => item.role === 'user'))
      const correct = context.includes('Actually type B') && context.includes('Use the other field') && context.includes(f.image())
      const action = type(correct ? 'B' : 'wrong')
      return minimal ? call(computer, { batch: { actions: [action] } }) : decision(0, [step('edit', 'edit field')], action)
    }, text('Checked'))
    let captures = 0
    f.control.afterCapture = () => {
      if (++captures === 1) {
        f.input.push('field open')
        f.say('Use this field')
      } else if (captures === 3) {
        f.input.push('field changed')
        f.say('Use the other field')
        f.emit('partial', 'unconfirmed')
      }
    }
    f.pill.listen()
    f.say('Type A')
    await until(() => f.requests.length === 1)
    expect(JSON.stringify(f.requests[0]!.body.input)).toContain(f.image())
    f.say('Actually type B')
    held.resolve(text('obsolete'))
    await f.settled()
    expect(f.input).toEqual(['field open', 'field changed', 'B'])
    expect(f.requests).toHaveLength(3)
    expect(captures).toBe(5)
    expect(JSON.stringify(f.requests[1]!.body.input).match(/input_image/g)).toHaveLength(2)
    expect(JSON.stringify(f.requests.map(r => r.body.input))).not.toMatch(/unconfirmed|obsolete/)
    expect(f.pill.snapshot?.instructions.map(i => i.text)).toEqual([
      'Type A', 'Use this field', 'Actually type B', 'Use the other field'
    ])
    f.pill.endListening()
  })
}

const clickAt = (x: number) => ({ kind: 'click', x, y: 20, button: null, count: null, expect: null })

for (const minimal of [false, true]) {
  test(`${minimal ? 'minimal' : 'planned'} pill replaces a decision on visual change, then coalesces speech before dispatch`, async () => {
    if (!minimal) process.env.TOMO_DESKTOP_MODE = 'planned'
    const f = fixture()
    f.control.websocket = true
    const original = screen(10)
    const changed = screen(310)
    const selected = screen(310, false, 210)
    f.control.size = { width: original.width, height: original.height }
    const wire: Record<string, any>[] = []
    const guidance = ['Use the new position', 'Select it just once']
    f.control.view = () => (f.input.length ? selected : wire.length ? changed : original).data
    try {
      await withResponsesSocket((send, body) => {
        const turn = wire.push(body)
        if (turn > 3) return textEvents(['Selected']).forEach(send)
        const id = 'decision' + turn
        send({ type: 'response.created', response: { id } })
        // Leave both obsolete responses open. Neither can be needed for progress.
        if (turn === 1) return
        if (turn === 2) {
          f.emit('partial', 'unconfirmed')
          for (const phrase of guidance) f.say(phrase)
          return
        }
        const batch = { actions: [{ ...clickAt(332), y: 172 }] }
        const output = [{ type: 'function_call', name: computer, call_id: 'click',
          arguments: JSON.stringify(minimal ? { batch } : batch), status: 'completed' }]
        if (!minimal) output.unshift({ type: 'function_call', name: planName, call_id: 'plan',
          arguments: JSON.stringify({ version: 0, steps: [step('select', 'Select the blue control')] }), status: 'completed' })
        send({ type: 'response.completed', response: { id, output } })
      }, async () => {
        f.pill.listen()
        f.say('Select the blue control')
        await f.settled()
        expect(wire.map(body => body.type)).toEqual(Array(4).fill('response.create'))
        expect(JSON.stringify(wire[0]!.input)).toContain(original.data)
        expect(JSON.stringify(wire[1]!.input)).toContain(changed.data)
        const corrected = JSON.stringify(wire[2]!.input)
        expect(corrected.split(changed.data)).toHaveLength(2)
        for (const phrase of guidance) expect(corrected.split(phrase)).toHaveLength(2)
        expect(JSON.stringify(wire)).not.toContain('unconfirmed')
        expect(f.input).toEqual(['click 332'])
        expect(JSON.stringify(wire[3]!.input)).toContain(selected.data)
        expect(f.pill.snapshot?.instructions.map(i => i.text)).toEqual(['Select the blue control', ...guidance])
        expect(f.pill.snapshot?.progress.map(p => p.outcome)).toEqual(['sent'])
        expect(f.state.reply).toBe('Selected')
      })
    } finally {
      await f.pill.close()
    }
  })
}

for (const minimal of [false, true]) {
  test(`${minimal ? 'minimal' : 'planned'} pill steers consecutive decisions across a delivered click`, async () => {
    process.env.TOMO_CONCURRENT = '0'
    const f = fixture()
    f.control.websocket = true
    const wire: Record<string, any>[] = []
    const updates = ['Select blue instead', 'Now also select green']
    const screens: string[] = []
    let target = 10
    f.control.view = () => Buffer.from(JSON.stringify({ target, clicks: f.input })).toString('base64')
    await withResponsesSocket((send, body) => {
      wire.push(body)
      const index = f.input.length
      const id = 'parent' + index
      if (body.type === 'response.create') {
        if (index >= 2 || wire.length > 4) return textEvents(['Both selected']).forEach(send)
        send({ type: 'response.created', response: { id } })
        f.emit('partial', 'unconfirmed')
        target = index === 0 ? 50 : 75
        screens.push(f.control.view())
        f.say(updates[index]!)
        return
      }
      send({ type: 'response.steer.accepted', steer: { id: 'update' + index, previous_response_id: id } })
      send({ type: 'response.incomplete', response: { id, output: [], incomplete_details: { reason: 'steered' } } })
      const successor = 'successor' + index
      send({ type: 'response.created', response: { id: successor } })
      const call = (name: string, args: object) => ({
        type: 'function_call', name, call_id: name + index, arguments: JSON.stringify(args), status: 'completed'
      })
      const batch = { actions: [clickAt(target)] }
      const blue = step('blue', 'Select blue', index ? 'done' : 'pending')
      const steps = index ? [blue, step('green', 'Select green')] : [blue]
      const output = minimal ? [call(computer, { batch })]
        : [call(planName, { version: index, steps }), call(computer, batch)]
      send({ type: 'response.completed', response: { id: successor, output } })
    }, async () => {
      try {
        if (!minimal) process.env.TOMO_DESKTOP_MODE = 'planned'
        f.pill.listen()
        f.say('Select red')
        await f.settled()
        expect(wire.map(item => item.type)).toEqual([
          'response.create', 'response.steer', 'response.create', 'response.steer', 'response.create'
        ])
        for (const [index, update] of updates.entries()) {
          const steer = wire[index * 2 + 1]!
          expect(steer.previous_response_id).toBe('parent' + index)
          const input = JSON.stringify(steer.input)
          expect(updates.filter(text => input.includes(text))).toEqual([update])
          expect(input).toContain(screens[index]!)
        }
        expect(JSON.stringify(wire)).not.toContain('unconfirmed')
        expect(JSON.stringify(wire.at(-1)!.input)).toContain(f.control.view())
        expect(f.input).toEqual(['click 50', 'click 75'])
        expect(f.pill.snapshot?.progress.map(p => [p.version, p.outcome])).toEqual([[2, 'sent'], [3, 'sent']])
        expect(f.pill.snapshot).toMatchObject({ attempt: 1, status: 'returned' })
        expect(f.state).toMatchObject({ handsFree: true, reply: 'Both selected' })
      } finally { await f.pill.close() }
    })
  })
}

for (const minimal of [false, true]) for (const spoken of [false, true]) {
  test(`${minimal ? 'minimal' : 'planned'} replans a moving target ${spoken ? 'with' : 'without'} speech`, async () => {
    process.env.TOMO_CHECK_CLICKS = '1'
    const held = Promise.withResolvers<Response>()
    const proposal = (x: number, version: number) => minimal
      ? call(computer, { batch: { actions: [clickAt(x)] } })
      : decision(version, [step('select', 'Select the target')], clickAt(x))
    const f = fixture(() => held.promise, ({ body }) => {
      const context = JSON.stringify(body.input)
      const current = context.includes(f.control.view()) && context.includes(spoken ? 'Select blue instead' : 'Select red')
      return proposal(current ? (spoken ? 75 : 50) : 10, 1)
    }, text('Checked'))
    let screen = 'red at 10'
    const probes: number[] = []
    f.control.view = () => Buffer.from(screen + JSON.stringify(f.input)).toString('base64')
    f.control.checkClick = async x => {
      probes.push(x)
      if (spoken && x === 10) {
        screen = 'red at 50, blue at 75'
        f.say('Select blue instead')
      }
      return x !== 10
    }
    if (!minimal) process.env.TOMO_DESKTOP_MODE = 'planned'
    f.pill.listen()
    f.say('Select red')
    await until(() => f.requests.length === 1)
    screen = 'red at 50'
    held.resolve(proposal(10, 0))
    await f.settled()
    const target = spoken ? 75 : 50
    expect(probes).toEqual([10, target])
    expect(f.input).toEqual(['click ' + target])
    expect(f.pill.snapshot?.progress.map(p => p.outcome)).toEqual(['sent'])
    expect(f.requests).toHaveLength(3)
    expect(f.events.filter(e => e === 'click reference')).toHaveLength(3)
    const revised = JSON.stringify(f.requests[1]!.body.input)
    expect(revised).toContain(spoken ? 'Select blue instead' : 'No inputs sent')
    expect(revised).not.toContain('Screenshot failed')
    expect(JSON.stringify(f.requests[2]!.body.input)).toContain(f.control.view())
    f.pill.stop()
  })
}

test('ordinary hands-free clicks need no pre-dispatch check by default', async () => {
  process.env.TOMO_DESKTOP_MODE = 'planned'
  const f = fixture(decision(0, [step('select', 'Select')], clickAt(10)), text('Checked'))
  f.control.checkClick = async () => false
  f.pill.listen()
  f.say('Select red')
  await f.settled()
  expect(f.input).toEqual(['click 10'])
  expect(f.events).not.toContain('click reference')
  expect(f.events.filter(e => e === 'look_at_screen')).toHaveLength(2)
  f.pill.stop()
})

test('an animated target yields a question after one fresh decision and never clicks blindly', async () => {
  process.env.TOMO_CHECK_CLICKS = '1'
  process.env.TOMO_DESKTOP_MODE = 'planned'
  const f = fixture(decision(0, [step('select', 'Select')], clickAt(10)), call(computer, { actions: [clickAt(20)] }))
  f.control.checkClick = async () => false
  f.pill.listen()
  f.say('Select red')
  await f.settled()
  expect(f.pill.snapshot).toMatchObject({ status: 'waiting', progress: [] })
  expect(f.state.question).toContain('click target')
  expect(f.requests).toHaveLength(2)
  expect(f.input).toEqual([])
  f.pill.stop()
})

for (const end of ['takeover', 'stop', 'scope'] as const) {
  test(end + ' during a click check prevents input and further capture', async () => {
    process.env.TOMO_CHECK_CLICKS = '1'
    process.env.TOMO_DESKTOP_MODE = 'planned'
    const f = fixture(decision(0, [step('select', 'Select')], clickAt(10)))
    f.control.checkClick = async () => {
      if (end === 'takeover') f.take()
      else if (end === 'stop') f.pill.stop()
      else f.control.target = false
      return true
    }
    f.pill.listen()
    f.say('Select red')
    await f.settled()
    expect(f.input).toEqual([])
    expect(f.requests).toHaveLength(1)
    expect(f.events.filter(e => e === 'look_at_screen')).toHaveLength(1)
    expect(f.pill.snapshot?.status).toBe(end === 'scope' ? 'paused' : end === 'stop' ? 'stopped' : 'takeover')
    f.pill.stop()
  })
}

async function startStrokeBatch(f: ReturnType<typeof setup>, minimal = false) {
  if (!minimal) process.env.TOMO_DESKTOP_MODE = 'planned'
  f.pill.listen()
  f.say('private request')
  await until(() => f.requests.length > 0)
}

const checkedStroke = (x: number) => ({ ...stroke(x), expect: { mode: 'same', application: 'Paint' } })
const strokeDecision = () => calls([
  { id: 'initial', name: planName, args: { version: 0, steps: [step('bars', 'private marks')] } },
  { id: 'draw', name: computer, args: { independent_strokes: true, actions: [checkedStroke(10), checkedStroke(20), stroke(30)] } }
])

test('losing scope during stroke verification pauses despite a successful same-window check', async () => {
  const f = fixture(strokeDecision(), text('Unconfirmed'))
  f.control.stroke = x => { f.input.push(String(x)) }
  f.control.verify = async () => { f.control.target = false }
  await startStrokeBatch(f)
  await f.settled()
  expect(f.pill.snapshot).toMatchObject({ status: 'paused', progress: [{ outcome: 'dispatched' }] })
  expect(f.state.handsFree).toBeFalse()
  await f.pill.resume()
  await f.settled()
  expect(f.pill.snapshot?.status).toBe('paused')
  expect(f.events.filter(e => e === 'look_at_screen')).toHaveLength(1)
  expect(f.input).toEqual(['10'])
  expect(f.requests).toHaveLength(1)
  f.pill.stop()
})

const simpleStrokes = (...xs: number[]) => call(computer, { batch: { strokes: xs.map(x => [[x, 20], [x, 50]]) } })

for (const minimal of [false, true]) for (const [interrupt, stage] of [
  ['correction', 'dispatch'], ['correction', 'wait'], ['correction', 'verify'],
  ['pause', 'dispatch'], ['spoken stop', 'dispatch'], ['takeover', 'dispatch'], ['terminal stop', 'dispatch']
] as const) {
  test(`${minimal ? 'minimal' : 'planned'} independent strokes yield to ${interrupt} during second stroke ${stage}`, async () => {
    const log = await createDiagnostics('windows', tempDir())
    const f = setup(log, minimal ? simpleStrokes(10, 20, 30) : strokeDecision(),
      minimal ? simpleStrokes(60) : decision(1, [step('bars', 'private revision')], stroke(60)),
      text('Checked.'))
    const correction = interrupt === 'correction'
    const terminal = interrupt === 'terminal stop'
    const gate = Promise.withResolvers<void>()
    let pending: AbortSignal | undefined
    const second: string[] = []
    let activeStroke = 0
    const hold = async (at: string, signal: AbortSignal) => {
      if (activeStroke !== 20) return
      second.push(at)
      if (at === stage && !pending) {
        pending = signal
        await gate.promise
      }
    }
    f.control.wait = signal => hold('wait', signal)
    f.control.verify = signal => hold('verify', signal)
    f.control.stroke = async (x, signal) => {
      activeStroke = x
      if (x !== 20) return void f.input.push(String(x))
      f.input.push('prefix')
      await hold('dispatch', signal)
      if (!signal.aborted) f.input.push('suffix')
    }

    try {
      await startStrokeBatch(f, minimal)
      await until(() => !!pending)
      expect(f.events.filter(e => e.startsWith('preflight:') || e.startsWith('stroke:'))).toEqual([
        'preflight:3', 'stroke:first:same', 'stroke:next:same'
      ])
      expect(f.pill.snapshot!.progress.map(p => [p.version, p.stepId, p.outcome])).toEqual([
        [1, minimal ? undefined : 'bars', 'confirmed'],
        [1, minimal ? undefined : 'bars', 'dispatched']
      ])
      if (correction) f.say('private correction')
      else if (terminal) f.pill.stop()
      else if (interrupt === 'takeover') f.take()
      else if (interrupt === 'pause') f.pill.pause()
      else f.emit('partial', 'Stop!')
      expect(pending!.aborted).toBe(!correction)
      expect(f.pill.snapshot!.version).toBe(2)
      expect(f.requests).toHaveLength(1)
    } finally {
      gate.resolve()
    }
    await f.settled()
    const stages = ['dispatch', 'wait', 'verify']
    expect(second).toEqual(stages.slice(0, stages.indexOf(stage) + 1))
    if (!correction) {
      expect(f.input).toEqual(['10', 'prefix'])
      expect(f.state.handsFree).toBeFalse()
      expect(f.pill.snapshot!.status).toBe(terminal ? 'stopped' : interrupt === 'takeover' ? 'takeover' : 'paused')
      f.input.push('manual repair')
      if (!terminal) {
        f.pill.listen()
        f.say('private correction')
        f.control.check = async () => false
        await f.pill.resume()
        f.control.check = async () => true
      }
      expect(f.requests).toHaveLength(1)
      expect(f.events.filter(e => e === 'look_at_screen')).toHaveLength(1)
      await f.pill.resume()
      await f.settled()
    }
    const observed = ['10', 'prefix', correction ? 'suffix' : 'manual repair']
    expect(f.input).toEqual(terminal ? observed : [...observed, '60'])
    expect(f.requests).toHaveLength(terminal ? 1 : 3)
    if (!terminal) {
      const input = JSON.stringify(f.requests[1]!.body.input)
      expect(input).toContain(Buffer.from(JSON.stringify(observed)).toString('base64'))
      expect(input).toContain('dispatched')
      expect(input).toContain('private correction')
    }
    const history = await rows(log)
    expect(history.find(e => e.event === 'run.start')).toMatchObject({ strokeBatch: true })
    expect(history.filter(e => e.event === 'computer.strokes')).toMatchObject([
      { status: 'proposed', count: 3 }, { status: 'accepted', count: 3 }
    ])
    expect(history.filter(e => e.event === 'desktop.release')[1]).toMatchObject({
      outcome: 'posted', nativeStopToReleaseMs: correction ? null : 3
    })
    expect(history.filter(e => e.event === 'desktop.action' && e.version === 1).map(e => e.outcome))
      .toEqual(['dispatched', 'confirmed', 'dispatched'])
    expect(JSON.stringify(history)).not.toContain('private')
    f.pill.stop()
    await log.flush()
  })
}

test('aborting a pending request records unknown usage once even if a response arrives later', async () => {
  const log = await createDiagnostics('windows', tempDir())
  const late = Promise.withResolvers<Response>()
  const f = setup(log, () => late.promise)
  f.pill.listen()
  f.say('Start')
  await until(() => f.requests.length === 1)
  f.take()
  await f.settled()
  late.resolve(text('Obsolete'))
  const history = await rows(log)
  expect(history.find(e => e.event === 'run.stop')).toMatchObject({ source: 'physical', request: 1 })
  expect(history.filter(e => e.event === 'model.end')).toMatchObject([
    { run: 1, request: 1, outcome: 'aborted', usage: null, firstOutputMs: null }
  ])
})

test('native release telemetry never completes a drag or authorizes another input', async () => {
  const helper = ['--no-env-file', '-e', `
    import { createInterface } from 'node:readline'
    createInterface({ input: process.stdin }).on('line', line => {
      const action = JSON.parse(line)
      if (action.start) console.log('{"ready":true}')
      else {
        if (action.reportRelease) console.log('{"released":true,"stopToReleaseMs":4}')
        console.log('{"error":"Partial path"}')
      }
    })`]
  const desktop = await openNative('macos', process.execPath, helper, '{"start":true}', () => {})
  const releases: unknown[] = []
  desktop.onDragRelease!((...args) => releases.push(args))
  try {
    const result = await desktop.perform({ kind: 'drag', from_x: 1, from_y: 1, x: 2, y: 2 },
      new AbortController().signal).catch(error => error)
    expect(result.message).toBe('Partial path')
    expect(releases).toEqual([['posted', 4]])
  } finally { await desktop.close() }
})

test('new speech replaces pending input with both separate and paired plans', async () => {
  process.env.TOMO_STROKE_BATCH = '0'
  process.env.TOMO_DESKTOP_MODE = 'planned'
  for (const prompt of ['baseline', 'example']) for (const scenario of ['addition', 'correction', 'burst']) {
    process.env.TOMO_PLAN_PROMPT = prompt
    const log = await createDiagnostics('windows', tempDir())
    const old = Promise.withResolvers<Response>()
    const correction = scenario !== 'addition'
    const addition = scenario !== 'correction'
    const first = step('first', correction ? 'red box' : 'blue box')
    const steps = addition ? [first, step('second', 'square')] : [first]
    const changes = [correction ? 'red box' : 'blue box', ...(addition ? ['square'] : [])]
    const responses: Responder[] = [() => old.promise]
    for (const [version, mark] of changes.entries()) {
      const plan = steps.map((s, i) => i < version ? { ...s, status: 'done' } : s)
      if (prompt === 'example') responses.push(decision(version, plan, type(mark)))
      else responses.push(call(planName, { version, steps: plan }), call(computer, { actions: [type(mark)] }))
    }
    responses.push(text('Done'))
    const f = setup(log, ...responses)
    f.pill.listen()
    f.say('blue box')
    await until(() => f.requests.length === 1)
    if (addition) f.say('add a square')
    if (correction) f.say('make the box red')
    old.resolve(decision(0, [first], type('obsolete')))
    await f.settled()
    expect(f.input).toEqual(changes)
    expect(f.requests[0]!.body.instructions.includes('Example only.')).toBe(prompt === 'example')
    expect(f.requests[0]!.body.instructions).toContain('Draw one stroke per decision')
    expect(JSON.stringify(f.requests.at(-1)!.body.input)).toContain(f.image())
    f.pill.endListening()
    await log.flush()
  }
})

test('Moonshine final turns respect minimal look-only access and a decoder failure pauses the task', async () => {
  const pending = Promise.withResolvers<Response>()
  const f = listeningSession('moonshine', undefined,
    call(computer, { batch: { actions: [type('unauthorized')] } }), () => pending.promise, text('Updated.'))
  f.control.input = false
  f.pill.listen()
  expect(f.state.handsFree).toBeFalse()
  expect(f.events).not.toContain('listen')
  f.pill.reviewVoice(false)
  f.pill.listen()
  f.say('Describe the drawing')
  await until(() => f.requests.length === 2)
  const { body } = f.requests[0]!
  expect(body.tools.map((tool: { name: string }) => tool.name)).not.toContain(planName)
  expect(body.parallel_tool_calls).toBeFalse()
  f.say('Include the labels')
  f.emit('error', 'Moonshine stopped')
  f.say('Late result')
  pending.resolve(text('Stale reply'))
  await f.settled()
  expect(f.state).toMatchObject({ phase: 'paused', handsFree: false, error: 'Moonshine stopped' })
  expect(f.events).toContain('disconnect')
  expect(f.requests).toHaveLength(2)
  expect(f.pill.snapshot!.instructions.map(i => i.text)).toEqual(['Describe the drawing', 'Include the labels'])
  await f.pill.resume()
  await f.settled()
  expect(f.state).toMatchObject({ handsFree: false, reply: 'Updated.' })
  expect(f.input).toEqual([])
  expect(f.events.filter(e => e === 'listen')).toHaveLength(1)
})

test('minimal hands-free keeps working through drafts and discards obsolete questions and corrections before dispatch', async () => {
  const pending = Promise.withResolvers<Response>()
  const next = Promise.withResolvers<Response>()
  const f = fixture(() => pending.promise, () => next.promise,
    call(computer, { batch: { actions: [{ ...type('first'), expect: { focused: true } }, type('obsolete tail')] } }),
    call(computer, { batch: { actions: [type('corrected')] } }), text('Current reply'))
  f.pill.listen()
  f.say('Open draft')
  await until(() => f.requests.length === 1)
  f.emit('partial', 'unconfirmed')
  pending.resolve(call(computer, { batch: { actions: [type('open')] } }))
  await until(() => f.requests.length === 2)
  expect(f.input).toEqual(['open'])
  f.say('Add heading')
  f.say('Add body')
  next.resolve(call('mcp__task__ask_user', { question: 'obsolete question' }))
  f.control.afterInput = () => { if (f.input.at(-1) === 'first') f.say('Change body') }
  await f.settled()
  expect(f.input).toEqual(['open', 'first', 'corrected'])
  const refreshed = f.requests[2]!.body.input
  expect(JSON.stringify(refreshed).match(/input_image/g)).toHaveLength(2)
  expect(JSON.stringify(refreshed.at(-1))).toContain(Buffer.from('["open"]').toString('base64'))
  expect(JSON.stringify(refreshed)).toContain('Executor recorded v1 type_text sent')
  expect(JSON.stringify(f.requests[3]!.body.input)).not.toContain('Screenshot failed')
  expect(f.state.reply).toBe('Current reply')
  expect(f.pill.snapshot).toMatchObject({ status: 'returned', question: null, attempt: 1 })
  expect(f.pill.snapshot).not.toHaveProperty('plan')
  expect(f.pill.snapshot!.instructions.map(i => i.text)).toEqual(['Open draft', 'Add heading', 'Add body', 'Change body'])
  expect(f.events.filter(e => e === 'open')).toHaveLength(1)
  expect(JSON.stringify(f.requests.map(r => r.body))).not.toMatch(/update_plan|working plan|pending step|unconfirmed|obsolete/i)
  for (const { body } of f.requests)
    expect(body).toMatchObject({ model: 'gpt-6.1-terra', reasoning: { effort: 'medium' }, parallel_tool_calls: false })
  f.say('pause')
  expect(f.state).toMatchObject({ phase: 'paused', canListen: true, handsFree: false })
  f.pill.stop()
})

test('minimal hands-free retains a versioned clarification across replies with content-free local diagnostics', async () => {
  const log = await createDiagnostics('windows', tempDir())
  const ask = 'mcp__task__ask_user'
  const f = setup(log, call(ask, { question: 'private invalid', extra: 'private constraint' }),
    call(ask, { question: 'private question?' }), call(computer, { batch: { actions: [type('private input')] } }),
    text('private reply'), text('continued'))
  f.pill.listen()
  f.say('private instruction')
  await f.settled()
  expect(f.state.question).toBe('private question?')
  expect(JSON.stringify(f.requests[1]!.body.input)).not.toContain('private invalid')
  const id = f.pill.snapshot!.id
  f.say('private choice')
  await f.settled()
  expect(f.state.reply).toBe('private reply')
  expect(f.input).toEqual(['private input'])
  f.say('private addition')
  await f.settled()
  expect(f.pill.snapshot).toMatchObject({ id, attempt: 3, status: 'returned' })
  expect(f.pill.snapshot!.instructions[1]).toMatchObject({ kind: 'answer', question: 'private question?', text: 'private choice' })
  const context = JSON.stringify(f.requests[4]!.body.input)
  expect(context).toMatch(/private instruction.*private question.*private choice.*type_text.*sent.*private addition/)
  expect(context).not.toMatch(/private input|private reply/)
  f.pill.endListening()
  const history = await rows(log)
  expect(history.find(e => e.event === 'task.question')).toMatchObject({ text: '[hidden]' })
  expect(history.filter(e => e.event === 'run.start').map(e => e.desktopMode)).toEqual(['minimal', 'minimal', 'minimal'])
  expect(JSON.stringify(history)).not.toContain('private')
  expect(readdirSync(log.directory)).toEqual(['events.jsonl'])
})

test('minimal Pause during the first foreground check preserves speech and requires explicit Resume', async () => {
  const gate = Promise.withResolvers<boolean>()
  const f = fixture(text('Resumed'))
  f.control.check = () => gate.promise
  f.pill.listen()
  f.say('Start')
  await until(() => f.events.includes('check'))
  f.emit('partial', 'stop')
  gate.resolve(true)
  expect(f.pill.snapshot).toMatchObject({ status: 'paused', attempt: 0, instructions: [{ text: 'Start' }] })
  expect(f.requests).toHaveLength(0)
  f.pill.listen()
  f.say('Add title')
  expect(f.requests).toHaveLength(0)
  await f.pill.resume()
  await f.settled()
  expect(f.state.reply).toBe('Resumed')
  expect(JSON.stringify(f.requests[0]!.body.input)).toMatch(/Start.*Add title/)
  f.pill.stop()
})
