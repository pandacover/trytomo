import { expect, test } from 'bun:test'
import { Pill, type PillState } from '../src/main/pill/controller'
import { moonshine } from '../src/main/pill/moonshine'
import { Voice } from '../src/main/pill/voice'
import { call, fakeApi, text, type Responder } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-question-clock-')
const question = () => call('mcp__task__ask_user', { question: 'Which profile?', choices: ['Test', 'You'] })

async function until(check: () => boolean) {
  for (let i = 0; i < 1000 && !check(); i++) await Bun.sleep(2)
  expect(check()).toBeTrue()
}

// Script just the recognizer's JSON lines. Audio, worker queues, controller,
// foreground checks and desktop attempts use their ordinary production paths.
function fixture(events: Record<number, object[]> = {}, next: Responder = text('Updated')) {
  const api = fakeApi(question(), next)
  const windows: string[] = []
  const gates = { check: async () => true, close: async () => {} }
  let token = 0
  let state!: PillState
  let takeover!: () => void
  const recognize = moonshine([], { command: [process.execPath, '--no-env-file', '-e', `
    import { createInterface } from 'node:readline'
    let index = 0
    const events = ${JSON.stringify(events)}
    for await (const line of createInterface({ input: process.stdin })) {
      const message = JSON.parse(line)
      if (!message.audio) {
        if (!message.continuous || message.earlyLaunch) process.exit(1)
        console.log('{"ready":true}')
        continue
      }
      if ('questionVersion' in message) process.exit(2)
      for (const event of events[++index] ?? []) console.log(JSON.stringify(event))
      console.log('{"ack":true}')
    }
  `] })
  const voice: Voice = new Voice(recognize, (_, id) => { token = id },
    (...args) => pill.speech(...args), (id, amplitude) => pill.level(id, amplitude))
  const pill: Pill = new Pill({
    backend: 'moonshine', shortcut: 'F8', display: view => { state = view },
    audio: (command, id) => voice.command(command, id),
    async window(command) {
      windows.push(command)
      return command !== 'check' || gates.check()
    },
    request: () => ({
      auth: { kind: 'apiKey', key: 'fixture' }, fetch: api.fetch, sessionsDir: tempDir(),
      permissions: { input: true, screenshots: true }, signal: new AbortController().signal,
      checkTarget: () => true,
      open: async take => {
        takeover = take
        return {
          platform: 'windows',
          async perform(action) {
            expect(action.kind).toBe('look_at_screen')
            return { width: 2, height: 2, mimeType: 'image/png', data: 'YWJj' }
          },
          close: () => gates.close()
        }
      }
    })
  })
  pill.reviewVoice(false)
  pill.listen()
  function say(value: string, owner?: number, kind: 'partial' | 'final' = 'final') {
    pill.speech(token, kind, value, undefined, undefined, owner)
  }
  return {
    pill, gates, windows, say, requests: api.requests, get state() { return state },
    take() { takeover() },
    start() { say('Choose the right profile', 0) },
    audio(owner: number | undefined, samples = 1600, byte = 0) {
      voice.receive('pcm', token, Buffer.alloc(samples * 2, byte).toString('base64'), owner)
    },
    settled: () => until(() => !state.busy)
  }
}

for (const startSample of [1536, 2048]) {
  test('delayed final-only speech at sample ' + startSample + ' uses the audio boundary even with older hum', async () => {
    const f = fixture({ 10: [{ final: 'u.', startSample }] })
    f.start()
    await f.settled()
    const version = f.state.questionVersion!
    expect(version).toBeGreaterThan(0)
    // An entire backlog reaches the host *after* presentation. The split at
    // 1664 is inside a Silero window. Energy is above threshold before speech.
    f.audio(0, 1600, 32)
    f.audio(0, 64)
    for (let i = 0; i < 8; i++) f.audio(version)
    await until(() => f.requests.length > 1)
    await f.settled()
    const update = f.pill.snapshot!.instructions[1]!
    const prompt = JSON.stringify(f.requests[1]!.body.input)
    if (startSample < 1664) {
      expect(update).toMatchObject({ kind: 'guidance', text: 'u.', unansweredClarification: true })
      expect(prompt).not.toMatch(/matchedChoice|Which profile|\bYou\b.*Test/)
      expect(prompt).toContain('never as a choice or confirmation')
    } else {
      expect(update).toMatchObject({ kind: 'answer', text: 'u.', source: 'speech', matchedChoice: 'You' })
    }
    expect(f.state.handsFree).toBeTrue()
    f.pill.stop()
  })
}

test('an empty prefix boundary clears ownership, and stale offsets cannot claim the next question', async () => {
  const recognize = moonshine([], { apps: ['Editor'], earlyLaunch: true,
    command: [process.execPath, '--no-env-file', '-e', `
      import { createInterface } from 'node:readline'
      const events = [
        [{ partial: 'draft', startSample: 0 }],
        [{ final: '', startSample: 0 }],
        [{ partial: 'u', startSample: 2048 }, { final: 'u', startSample: 2048 }],
        [{ final: 'late', startSample: 2048 }],
        [{ partial: 'other', startSample: 4096 }, { final: 'other', startSample: 4608 }]
      ]
      for await (const line of createInterface({ input: process.stdin })) {
        if (!JSON.parse(line).audio) { console.log('{"ready":true}'); continue }
        for (const event of events.shift()) console.log(JSON.stringify(event))
        console.log('{"ack":true}')
      }
    `] })
  const done = Promise.withResolvers<void>()
  const results: (number | undefined)[] = []
  const stream = recognize((kind, value, marker) => {
    if (kind === 'error') done.reject(new Error(value))
    results.push(marker)
    if (results.length === 7) done.resolve()
  }, true)
  try {
    for (const owner of [0, 7, 7, 9, 9]) stream.audio(Buffer.alloc(2048), owner)
    await done.promise
    expect(results).toEqual([0, 0, 7, 7, undefined, 9, undefined])
  } finally { stream.cancel() }
})

test('a question during teardown cannot consume an earlier partial or reorder pending guidance', async () => {
  const closing = Promise.withResolvers<void>()
  const f = fixture()
  f.gates.close = () => closing.promise
  f.start()
  f.say('unfinished', 0, 'partial')
  await until(() => f.pill.snapshot?.status === 'waiting')
  expect(f.state.question).toBe('')
  f.say('u', 0)
  f.say('keep both', 0)
  expect(f.requests).toHaveLength(1)
  closing.resolve()
  await f.settled()
  expect(f.pill.snapshot!.instructions.slice(1)).toMatchObject([
    { kind: 'guidance', text: 'u' }, { kind: 'guidance', text: 'keep both' }
  ])
  expect(f.requests).toHaveLength(2)
  expect(f.windows.filter(c => c === 'check')).toHaveLength(2)
  f.pill.stop()
})

test('a failed foreground check saves a crossing paused through a failed Resume', async () => {
  const f = fixture()
  f.start()
  await f.settled()
  f.gates.check = async () => false
  f.say('Test', 0)
  await f.settled()
  expect(f.state).toMatchObject({ phase: 'paused', handsFree: false })
  expect(f.pill.snapshot!.instructions.at(-1)).toMatchObject({ kind: 'guidance', text: 'Test' })
  await f.pill.resume()
  expect(f.requests).toHaveLength(1)
  f.gates.check = async () => true
  await f.pill.resume()
  await f.settled()
  expect(f.requests).toHaveLength(2)
  expect(JSON.stringify(f.requests[1]!.body.input)).not.toContain('matchedChoice')
  f.pill.stop()
})

for (const reason of ['Stop!', 'pause', 'mouse', 'terminal stop', 'end mic']) {
  test(reason + ' preempts a pending correction check without re-entry', async () => {
    const f = fixture()
    f.start()
    await f.settled()
    const focus = Promise.withResolvers<boolean>()
    f.gates.check = () => focus.promise
    f.say('u', 0)
    await until(() => f.windows.filter(c => c === 'check').length === 2)
    if (reason === 'terminal stop') f.pill.stop()
    else if (reason === 'mouse') f.pill.pause('mouse')
    else if (reason === 'end mic') f.pill.endListening()
    else f.say(reason, undefined, reason === 'pause' ? 'partial' : 'final')
    expect(f.state.handsFree).toBeFalse()
    focus.resolve(true)
    f.say('late', 0)
    await Bun.sleep(0)
    expect(f.requests).toHaveLength(1)
    if (reason === 'terminal stop' || reason === 'end mic') expect(f.pill.snapshot!.instructions).toHaveLength(1)
    else {
      expect(f.pill.snapshot!.status).toBe('paused')
      expect(f.pill.snapshot!.instructions[1]).toMatchObject({ kind: 'guidance', text: 'u' })
    }
    f.pill.stop()
  })
}

for (const timing of ['missing sample', 'future sample', 'missing capture', 'conflicting partial', 'earlier question']) {
  test(timing + ' cannot authorize a new choice or start the desktop', async () => {
    const f = fixture({ 1: [{ final: 'u', startSample: timing === 'missing sample' ? undefined :
      timing === 'future sample' ? 1600 : 0 }] }, question())
    f.start()
    await f.settled()
    const first = f.state.questionVersion!
    if (timing === 'earlier question') {
      f.say('Test', first)
      await f.settled()
      expect(f.state.questionVersion).not.toBe(first)
      f.say('u', first)
    } else if (timing === 'conflicting partial') {
      f.say('u', 0, 'partial')
      f.say('u', first)
    } else f.audio(timing === 'missing capture' ? undefined : first)
    await until(() => !f.state.handsFree)
    expect(f.state.phase).toBe('paused')
    expect(f.pill.snapshot!.instructions.at(-1)).toMatchObject({ kind: 'guidance', text: 'u', unansweredClarification: true })
    expect(f.requests).toHaveLength(timing === 'earlier question' ? 2 : 1)
    f.pill.stop()
  })
}

test('a physical takeover cancels buffered recognition after a genuine answer', async () => {
  const pending = Promise.withResolvers<Response>()
  const f = fixture({}, () => pending.promise)
  f.start()
  await f.settled()
  f.say('discard', 0, 'partial')
  f.say('', 0)
  f.say('Test', f.state.questionVersion)
  await until(() => f.requests.length === 2)
  f.take()
  f.say('late sample', 0)
  pending.resolve(text('Obsolete'))
  await f.settled()
  expect(f.state).toMatchObject({ phase: 'takeover', handsFree: false })
  expect(f.pill.snapshot!.instructions).toHaveLength(2)
  expect(f.pill.snapshot!.instructions[1]).toMatchObject({ kind: 'answer', matchedChoice: 'Test' })
  f.pill.stop()
})
