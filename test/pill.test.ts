import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { createDiagnostics, type Diagnostics } from '../src/main/computer/diagnostics'
import { Pill, type PillState } from '../src/main/pill/controller'
import type { VoiceBackend } from '../src/main/pill/voice'
import { fakeApi, call, text, hanging, textEvents, type Responder } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-pill-')
const waiting = () => hanging(textEvents(['obsolete'], { complete: false }))
const question = () => call('mcp__task__ask_user', { question: 'Keep the original?' })
const profiles = () => call('mcp__task__ask_user', {
  question: 'Which profile?', choices: ['Singularity', 'Test', 'You']
})

async function until(condition: () => boolean) {
  for (let i = 0; i < 500 && !condition(); i++) await Bun.sleep(2)
  expect(condition()).toBe(true)
}

function fixture(...replies: Responder[]) {
  return setup(undefined, ...replies)
}

function setup(diagnostics: Diagnostics | undefined, ...replies: Responder[]) {
  return voiceFixture('elevenlabs', diagnostics, ...replies)
}

function voiceFixture(backend: VoiceBackend, diagnostics: Diagnostics | undefined, ...replies: Responder[]) {
  const api = fakeApi(...replies)
  const events: string[] = []
  let state!: PillState
  let takeover!: (shortcut?: string) => void
  let token = 0
  let views = 0
  const gates = { check: async () => true, review: async () => true, restore: true, confirm: true }
  const pill = new Pill({
    backend, diagnostics,
    request: () => ({
      auth: { kind: 'apiKey', key: 'fake' }, fetch: api.fetch, sessionsDir: tempDir(),
      signal: new AbortController().signal, permissions: { input: true, screenshots: true },
      checkTarget: () => true,
      open: async take => {
        events.push('open')
        takeover = take
        return {
          platform: 'windows',
          async perform(action) {
            expect(action.kind).toBe('look_at_screen')
            views++
            return { width: 2, height: 2, mimeType: 'image/png', data: 'YWJj' }
          },
          async close() { events.push('close') }
        }
      }
    }),
    display(view) { state = view },
    shortcut: 'Ctrl + Alt',
    audio(command, id) { events.push(command); token = id },
    async window(command) {
      events.push(command)
      if (command === 'review') return gates.review()
      if (command === 'confirm') return gates.confirm
      if (command === 'restore') return gates.restore
      return command !== 'check' || gates.check()
    }
  })
  pill.render()
  return {
    pill, gates, events, requests: api.requests, get views() { return views },
    get state() { return state }, get token() { return token },
    take(stamp?: string) { takeover(stamp) },
    async type(value: string) {
      pill.begin(false)
      await until(() => state.editing)
      pill.draft(value)
      expect(state.transcript).toBe(value)
      pill.submit(value)
      pill.submit(value)
    },
    say(value: string) {
      pill.level(token, .4)
      pill.speech(token, 'partial', 'draft')
      expect(state.transcript).toBe('draft')
      expect(state.levels).toEqual([.4])
      pill.release()
      pill.release()
      pill.speech(token, 'final', value)
      pill.speech(token, 'final', 'duplicate')
      pill.keysClear()
    },
    async settled() { await until(() => !state.busy && state.phase !== 'finishing') }
  }
}

async function readEvents(log: Diagnostics) {
  await log.flush()
  const lines = await Bun.file(join(log.directory, 'events.jsonl')).text()
  return lines.trim().split('\n').map(line => JSON.parse(line))
}

test('hands-free receipts are immediate, ordered and separate from admission and speech detection', async () => {
  const log = await createDiagnostics('windows', tempDir())
  const f = setup(log, waiting())
  const focus = Promise.withResolvers<boolean>()
  f.gates.check = () => focus.promise
  f.pill.listen()
  const listenId = f.token
  f.pill.level(listenId, 0)
  f.pill.level(listenId, .234567)
  f.pill.recognitionReady(listenId)
  const say = (kind: 'partial' | 'final', text: string) => f.pill.speech(listenId, kind, text)
  say('partial', ' ')
  say('partial', 'private draft')
  say('partial', 'private update')
  expect(f.state.transcript).toBe('')
  expect(f.requests).toHaveLength(0)
  say('final', 'private instruction')
  expect(f.state.transcript).toBe('private instruction')
  say('final', 'private addition')
  expect(f.state.transcript).toBe('private addition')
  expect(f.pill.snapshot).toBeUndefined()
  focus.resolve(true)
  await until(() => f.requests.length === 1)
  say('partial', 'Stop drawing that')
  expect(f.state.handsFree).toBeTrue()
  say('final', 'private correction')
  expect(f.state.transcript).toBe('private correction')
  say('partial', 'Pause!')
  say('final', 'private late')
  f.pill.recognitionReady(listenId)
  await f.settled()
  const { id: taskId, instructions } = f.pill.snapshot!
  expect(f.state).toMatchObject({ phase: 'paused', handsFree: false, transcript: '' })
  expect(instructions.map(i => i.text)).toEqual(['private instruction', 'private addition', 'private correction'])
  const rows = await readEvents(log)
  const events = (name: string) => rows.filter(row => row.event === name)
  const voice = rows.filter(row => row.event.startsWith('listen.'))
  expect(voice.every(r => r.listenId === listenId)).toBeTrue()
  expect(voice.map(r => r.event)).toEqual([
    'listen.start', 'listen.audio', 'listen.ready', 'listen.detected', 'listen.commit', 'listen.ack',
    'listen.commit', 'listen.ack', 'listen.submit', 'listen.submit', 'listen.detected',
    'listen.commit', 'listen.submit', 'listen.ack', 'listen.detected', 'listen.pause', 'listen.end'
  ])
  expect(events('listen.detected').map(r => r.voiceTurn)).toEqual([1, 3, 4])
  expect(events('listen.commit').map(r => r.detectedToCommitMs)).toEqual([expect.any(Number), null, expect.any(Number)])
  expect(events('listen.commit').every(r => r.acousticOnsetMs === null && !r.control)).toBeTrue()
  expect(events('listen.ack').map(r => r.voiceTurn)).toEqual([1, 2, 3])
  expect(events('listen.submit').map(r => [r.taskId, r.voiceTurn, r.attempt, r.version, r.kind])).toEqual(
    instructions.map((i, n) => [taskId, n + 1, n === 2 ? 1 : null, i.version, i.kind]))
  expect(events('listen.pause')[0]).toMatchObject({ origin: 'voice-partial', voiceTurn: 4 })
  expect(events('task.pause')[0]).toMatchObject({ taskId, attempt: 1, origin: 'voice-partial' })
  expect(rows.indexOf(events('listen.pause')[0])).toBeLessThan(rows.indexOf(events('run.stop')[0]))
  expect(JSON.stringify(rows)).not.toMatch(/private|0\.234567|Stop drawing|Pause!/)
})

test('hands-free distinguishes a committed pause, pending cancellation and failed audio without logging content', async () => {
  const log = await createDiagnostics('windows', tempDir())
  const f = setup(log)
  f.pill.listen()
  f.pill.speech(f.token, 'final', 'private pending')
  f.pill.endListening()
  f.pill.listen()
  f.pill.speech(f.token, 'error', 'private mic error', 'capture')
  f.pill.listen()
  f.pill.speech(f.token, 'error', 'private provider error')
  f.pill.listen()
  f.pill.speech(f.token, 'final', 'private instruction')
  f.pill.speech(f.token, 'final', 'Stop!')
  expect(f.state).toMatchObject({ phase: 'paused', handsFree: false })
  f.pill.listen()
  f.pill.speech(f.token, 'final', 'private while paused')
  expect(f.state.phase).toBe('paused')
  f.pill.stop()
  await f.settled()
  const rows = await readEvents(log)
  const events = (name: string) => rows.filter(r => r.event === name)
  expect(new Set(events('listen.start').map(r => r.listenId)).size).toBe(5)
  expect(events('listen.end').map(r => [r.reason, r.pending])).toEqual([
    ['end-mic', 1], ['pause', 0], ['pause', 0], ['pause', 0], ['stop', 0]
  ])
  expect(events('listen.pause').map(r => r.origin)).toEqual(['capture', 'recognition', 'voice-final'])
  expect(events('listen.commit').filter(r => r.control)).toHaveLength(1)
  expect(events('listen.submit').map(r => [r.kind, r.attempt])).toEqual([['instruction', null], ['guidance', null]])
  expect(events('task.stop')[0]).toMatchObject({ origin: 'control' })
  expect(f.requests).toHaveLength(0)
  expect(JSON.stringify(rows)).not.toMatch(/private|Stop!/)
})

test('pill diagnostics link reviewed speech, clarification and paused guidance across attempts', async () => {
  const log = await createDiagnostics('windows', tempDir())
  const f = setup(log, question(), waiting(), text('Updated'))
  f.pill.reviewVoice(true)
  f.pill.begin(true, '9')
  const entryId = f.token
  for (const amplitude of [.2, .5]) {
    f.pill.level(entryId, amplitude)
    f.pill.speech(entryId, 'partial', 'draft')
  }
  f.pill.release()
  f.pill.keysClear()
  f.pill.speech(entryId, 'final', 'Unedited recognition')
  await until(() => f.state.editing)
  f.pill.submit('Change it.')
  await f.settled()
  const taskId = f.pill.snapshot!.id
  await f.type('Keep it.')
  await until(() => f.requests.length === 2)
  f.pill.pause()
  await f.settled()
  f.pill.reviewVoice(false)
  f.pill.begin(true, '12')
  f.say('Shorter')
  await f.settled()
  expect(f.requests).toHaveLength(2)
  await f.pill.resume()
  await f.settled()
  expect(f.state.reply).toBe('Updated')

  const rows = await readEvents(log)
  const events = (name: string) => rows.filter(row => row.event === name)
  expect(events('entry.start')[0]).toMatchObject({ entryId, source: 'voice', review: true })
  for (const event of ['voice.audio', 'voice.partial', 'voice.release', 'voice.clear', 'voice.final'])
    expect(events(event).map(r => r.entryId)).toEqual([entryId, f.token])
  expect(events('voice.review').map(r => r.entryId)).toEqual([entryId])
  expect(events('task.question')[0]).toMatchObject({ taskId, text: 'Keep the original?' })
  expect(events('task.pause').map(r => r.taskId)).toEqual([taskId])
  expect(events('task.resume').map(r => r.taskId)).toEqual([taskId, taskId])
  const submitted = events('entry.submit')
  expect(submitted).toHaveLength(3)
  expect(submitted[0]).toMatchObject({ taskId, entryId, kind: 'instruction', source: 'voice', edited: true, text: 'Change it.' })
  expect(submitted[1]).toMatchObject({ taskId, kind: 'answer', source: 'typed', text: 'Keep it.' })
  expect(submitted[2]).toMatchObject({ taskId, entryId: f.token, kind: 'guidance', source: 'voice', text: 'Shorter' })
  const runs = events('run.start')
  expect(runs).toHaveLength(3)
  runs.forEach((run, i) => {
    expect(run).toMatchObject({ taskId, attempt: i + 1, instruction: '[task hidden]' })
    expect(run.version).toBeGreaterThan(submitted[i].version)
  })
  expect(events('run.end').map(r => r.outcome)).toEqual(['waiting', 'paused', 'returned'])
  expect(events('desktop.observe')).toHaveLength(2)
  expect(JSON.stringify(rows)).not.toMatch(/Unedited recognition|draft|duplicate/)
})

test('pill diagnostics omit cancelled drafts, rejected submissions, stale speech and raw errors', async () => {
  const log = await createDiagnostics('windows', tempDir())
  const f = setup(log)
  f.pill.reviewVoice(true)
  f.pill.begin(true, '4')
  const entryId = f.token
  f.say('private recognition')
  await until(() => f.state.editing)
  f.pill.draft('private edit')
  f.pill.cancel()
  f.pill.begin(true, '5')
  f.pill.speech(entryId, 'final', 'private stale result')
  f.pill.speech(f.token, 'error', 'private provider error')
  f.gates.restore = false
  await f.type('private rejected submission')
  await f.settled()
  const rows = await readEvents(log)
  expect(rows.find(r => r.event === 'entry.cancel')).toMatchObject({ entryId })
  expect(rows.filter(r => r.event === 'entry.error').map(r => r.stage)).toEqual(['recognition', 'target'])
  expect(rows.some(r => r.event === 'entry.submit' || r.event === 'run.start')).toBe(false)
  expect(JSON.stringify(rows)).not.toMatch(/private|draft|duplicate/)
})

test('tap, cancel, restore focus, type and answer a versioned question', async () => {
  const f = fixture(question(), text('Saved.'))
  f.pill.begin(false)
  await until(() => f.state.editing)
  f.pill.cancel()
  expect(f.events).toEqual(['focus', 'restore'])
  await f.type('Change it.')
  await f.settled()
  expect(f.events.slice(2, 6)).toEqual(['focus', 'restore', 'check', 'open'])
  expect(f.state.question).toBe('Keep the original?')
  await f.type('Keep it.')
  await f.settled()
  expect(f.state).toMatchObject({ phase: 'idle', reply: 'Saved.', question: '' })
  expect(f.views).toBe(1)
  expect(f.requests).toHaveLength(2)
  expect(JSON.stringify(f.requests[1]!.body.input)).toContain('Keep it.')
})

test('voice awaits final and all modifiers in either order and submits each turn once', async () => {
  const f = fixture(question(), text('Finished'))
  f.pill.begin(true, '9')
  f.say('Change it')
  await f.settled()
  expect(f.state.phase).toBe('waiting')
  f.pill.begin(true, '11')
  f.pill.speech(f.token, 'partial', 'yes')
  expect(f.state).toMatchObject({ question: 'Keep the original?', transcript: 'yes' })
  f.pill.release()
  f.pill.keysClear()
  expect(f.requests).toHaveLength(1)
  f.pill.speech(f.token, 'final', 'yes')
  await f.settled()
  expect(f.state.reply).toBe('Finished')
  expect(f.events.filter(e => e === 'end')).toHaveLength(2)
  expect(f.requests).toHaveLength(2)
})

for (const backend of ['elevenlabs', 'moonshine'] as const) {
  test(backend + ' push-to-talk matches only unedited speech against the offered profiles', async () => {
    const log = await createDiagnostics('windows', tempDir())
    const f = voiceFixture(backend, log, profiles(), question())
    await f.type('Open a profile')
    await f.settled()
    expect(f.state.question).toMatch(/Singularity.*Test.*You/)
    f.pill.begin(true, '3')
    f.say('u.')
    if (backend === 'moonshine') {
      await until(() => f.state.editing)
      expect(f.state.transcript).toBe('u.')
      expect(f.requests).toHaveLength(1)
      f.pill.submit('u.')
    }
    await f.settled()
    expect(f.requests).toHaveLength(2)
    expect(f.pill.snapshot!.instructions.at(-1)).toMatchObject({
      kind: 'answer', text: 'u.', source: 'speech', matchedChoice: 'You'
    })
    expect(JSON.stringify(f.requests[1]!.body.input)).toContain('matchedChoice')
    const rows = await readEvents(log)
    expect(rows.find(row => row.event === 'task.question').text).toBe('[hidden]')
    expect(rows.find(row => row.event === 'entry.submit' && row.kind === 'answer').text).toBe('[hidden]')
    expect(JSON.stringify(rows)).not.toMatch(/Singularity|matchedChoice/)
  })
}

test('typed and edited profile answers remain literal and discard the original draft', async () => {
  const f = fixture(profiles(), profiles(), question())
  await f.type('Open a profile')
  await f.settled()
  await f.type('u')
  await f.settled()
  f.pill.reviewVoice(true)
  f.pill.begin(true, '3')
  f.say('private recognition')
  await until(() => f.state.editing)
  f.pill.draft('u')
  f.pill.submit('u')
  await f.settled()
  expect(f.requests).toHaveLength(3)
  for (const answer of f.pill.snapshot!.instructions.slice(1)) {
    expect(answer).toMatchObject({ kind: 'answer', text: 'u' })
    expect(answer).not.toHaveProperty('source')
  }
  expect(JSON.stringify(f.requests[2]!.body.input)).not.toMatch(/private recognition|matchedChoice/)
})

test('speech predating a hands-free question cannot select a newly offered profile', async () => {
  const pending = Promise.withResolvers<Response>()
  const f = fixture(() => pending.promise, question())
  f.pill.listen()
  f.pill.speech(f.token, 'final', 'Open a profile')
  await until(() => f.requests.length === 1)
  f.pill.speech(f.token, 'partial', 'u')
  pending.resolve(profiles())
  await f.settled()
  f.pill.speech(f.token, 'final', 'u')
  await f.settled()
  expect(f.state.phase).toBe('waiting')
  expect(f.state.error).toContain('answer again')
  expect(f.pill.snapshot!.instructions).toHaveLength(1)
  expect(f.requests).toHaveLength(1)
  f.pill.speech(f.token, 'partial', 'test')
  f.pill.speech(f.token, 'final', 'test')
  await f.settled()
  expect(f.pill.snapshot!.instructions.at(-1)).toMatchObject({ text: 'test', source: 'speech', matchedChoice: 'Test' })
  f.pill.stop()
})

test('push-to-talk control words pause before matching even if offered as choices', async () => {
  for (const control of ['stop!', 'Pause.']) {
    const f = fixture(call('mcp__task__ask_user', { question: 'Which label?', choices: ['Stop', 'Pause'] }))
    await f.type('Find a label')
    await f.settled()
    f.pill.begin(true, '3')
    f.say(control)
    await f.settled()
    expect(f.state).toMatchObject({ phase: 'paused', question: '' })
    expect(f.pill.snapshot!.instructions).toHaveLength(1)
    expect(f.requests).toHaveLength(1)
  }
})

test('ending hands-free keeps push-to-talk answers hidden in task diagnostics', async () => {
  const log = await createDiagnostics('windows', tempDir())
  const f = setup(log, profiles(), question())
  f.pill.listen()
  f.pill.speech(f.token, 'final', 'Open a profile')
  await f.settled()
  f.pill.endListening()
  f.pill.begin(true, '3')
  f.say('u')
  await f.settled()
  expect(f.pill.snapshot!.instructions.at(-1)).toMatchObject({ text: 'u', source: 'speech', matchedChoice: 'You' })
  const rows = await readEvents(log)
  expect(rows.find(row => row.event === 'entry.submit')).toMatchObject({ kind: 'answer', text: '[hidden]' })
  expect(JSON.stringify(rows)).not.toContain('matchedChoice')
})

test('review is per hold and only edited text reaches a new task and its clarification', async () => {
  const f = fixture(question(), text('Finished'))
  f.pill.reviewVoice(true)
  f.pill.begin(true, '9')
  f.pill.reviewVoice(false)
  f.pill.release()
  f.pill.speech(f.token, 'final', 'Wrong phrase.')
  await Bun.sleep(0)
  expect(f.events).toEqual(['start', 'end'])
  f.pill.keysClear()
  f.pill.keysClear()
  await until(() => f.state.editing)
  expect(f.events).toEqual(['start', 'end', 'check', 'cancel', 'review'])
  expect(f.state.transcript).toBe('Wrong phrase.')
  f.pill.draft('Edited instruction.')
  f.pill.cancelVoice()
  f.pill.speech(f.token, 'final', 'stale')
  f.pill.keysClear()
  expect(f.state.transcript).toBe('Edited instruction.')
  expect(f.requests).toHaveLength(0)
  f.pill.submit('Edited instruction.')
  f.pill.submit('duplicate')
  await f.settled()
  expect(f.events.slice(5, 8)).toEqual(['restore', 'confirm', 'open'])
  expect(f.state.question).toBe('Keep the original?')
  expect(JSON.stringify(f.requests[0]!.body.input)).toContain('Edited instruction.')
  expect(JSON.stringify(f.requests[0]!.body.input)).not.toContain('Wrong phrase.')

  f.pill.reviewVoice(true)
  f.pill.begin(true, '10')
  f.pill.release()
  f.pill.keysClear()
  await Bun.sleep(0)
  expect(f.state.editing).toBe(false)
  f.pill.speech(f.token, 'final', 'Maybe')
  await until(() => f.state.editing)
  expect(f.state).toMatchObject({ question: 'Keep the original?', transcript: 'Maybe' })
  expect(f.requests).toHaveLength(1)
  f.pill.submit('Yes')
  await f.settled()
  expect(f.requests).toHaveLength(2)
  expect(JSON.stringify(f.requests[1]!.body.input)).toContain('Yes')
  expect(f.state).toMatchObject({ reply: 'Finished', transcript: '', editing: false })
})

test('review requires the original target throughout focus and restore', async () => {
  for (const step of ['check', 'review', 'restore', 'confirm']) {
    const f = fixture()
    f.pill.reviewVoice(true)
    f.pill.begin(true, '3')
    if (step === 'check') f.gates.check = async () => false
    if (step === 'review') f.gates.review = async () => false
    if (step === 'restore') f.gates.restore = false
    if (step === 'confirm') f.gates.confirm = false
    f.say('Wrong app')
    if (step === 'restore' || step === 'confirm') {
      await until(() => f.state.editing)
      f.pill.submit('Wrong app')
    }
    await until(() => !!f.state.error)
    expect(f.state).toMatchObject({ editing: false, transcript: '' })
    expect(f.events.includes('review')).toBe(step !== 'check')
    expect(f.events).not.toContain('open')
  }
})

test('Stop during focus and Esc during review restore the target and discard the draft', async () => {
  const f = fixture()
  const gate = Promise.withResolvers<boolean>()
  f.gates.review = () => gate.promise
  f.pill.reviewVoice(true)
  f.pill.begin(true, '12')
  f.say('Discard this')
  await until(() => f.events.includes('review'))
  f.pill.stop()
  gate.resolve(true)
  await Bun.sleep(0)
  expect(f.state).toMatchObject({ editing: false, transcript: '' })
  f.pill.begin(true, '14')
  f.say('Discard too')
  await until(() => f.state.editing)
  f.pill.cancel()
  f.pill.submit('stale')
  f.pill.begin(false)
  await until(() => f.state.editing)
  expect(f.state.transcript).toBe('')
  expect(f.events.filter(e => e === 'restore')).toHaveLength(2)
  expect(f.requests).toHaveLength(0)
  f.pill.cancel()
})

test('reviewed interruption resumes once with the corrected words', async () => {
  const f = fixture(waiting(), text('Corrected'))
  await f.type('Draft')
  await until(() => f.requests.length === 1)
  f.pill.reviewVoice(true)
  f.pill.begin(true, '20')
  f.take('20')
  f.say('Longer')
  await until(() => f.state.editing)
  expect(f.state.resumeOnSubmit).toBe(true)
  expect(f.requests).toHaveLength(1)
  f.pill.submit('Shorter')
  await f.settled()
  expect(f.state.reply).toBe('Corrected')
  expect(f.requests).toHaveLength(2)
  expect(JSON.stringify(f.requests[1]!.body.input)).toContain('Shorter')
})

test('review after unrelated takeover saves the correction without restarting', async () => {
  const f = fixture(waiting())
  await f.type('Draft')
  await until(() => f.requests.length === 1)
  f.take('4')
  await f.settled()
  f.pill.reviewVoice(true)
  f.pill.begin(true, '5')
  f.say('Longer')
  await until(() => f.state.editing)
  expect(f.state.resumeOnSubmit).toBe(false)
  f.pill.submit('Shorter')
  await f.settled()
  expect(f.state.phase).toBe('takeover')
  expect(f.requests).toHaveLength(1)
  expect(f.state.reply).toContain('Resume')
})

for (const order of ['shortcut first', 'desktop first', 'shortcut only']) {
  test('active correction yields, releases, re-observes and continues without Resume: ' + order, async () => {
    const f = fixture(waiting(), text('Corrected'))
    await f.type('Make a draft')
    await until(() => f.requests.length === 1)
    if (order === 'desktop first') {
      f.take('321')
      await f.settled()
    }
    f.pill.begin(true, '321')
    if (order === 'shortcut first') f.take('321')
    expect(f.pill.snapshot?.status).not.toBe('running')
    f.pill.release()
    f.pill.speech(f.token, 'final', 'Make it shorter')
    await Bun.sleep(10)
    expect(f.requests).toHaveLength(1)
    f.pill.keysClear()
    await f.settled()
    expect(f.views).toBe(1)
    expect(f.state.reply).toBe('Corrected')
    expect(f.events.indexOf('close')).toBeLessThan(f.events.lastIndexOf('open'))
    expect(JSON.stringify(f.requests[1]!.body.input)).toContain('Make it shorter')
  })
}

for (const mode of ['pause', 'takeover', 'different key']) {
  test(mode + ' stays distinct and needs explicit resume after guidance', async () => {
    const f = fixture(waiting(), text('Updated'))
    await f.type('Draft')
    await until(() => f.requests.length === 1)
    if (mode === 'pause') f.pill.pause()
    else f.take(mode === 'takeover' ? undefined : '11')
    await f.settled()
    const phase = mode === 'pause' ? 'paused' : 'takeover'
    expect(f.state.phase).toBe(phase)
    f.pill.begin(true, '12')
    f.say('Shorter')
    await f.settled()
    expect(f.state.phase).toBe(phase)
    expect(f.requests).toHaveLength(1)
    await f.pill.resume()
    await f.settled()
    expect(f.state.reply).toBe('Updated')
    expect(f.views).toBe(1)
  })
}

test('Esc, Stop, changed clarification and blocked restoration cannot submit a late answer', async () => {
  const f = fixture(question())
  f.gates.restore = false
  await f.type('Wrong target')
  await f.settled()
  expect(f.requests).toHaveLength(0)
  f.gates.restore = true
  await f.type('Draft')
  await f.settled()
  f.pill.begin(true, '2')
  const old = f.token
  f.pill.cancel()
  f.pill.begin(true, '5')
  f.pill.release()
  f.pill.keysClear()
  f.pill.speech(old, 'final', 'stale')
  expect(f.state.phase).toBe('finishing')
  f.pill.pause()
  f.pill.speech(f.token, 'final', 'stale')
  expect(f.state.question).toBe('')
  const gate = Promise.withResolvers<boolean>()
  f.gates.check = () => gate.promise
  f.pill.begin(true, '6')
  f.say('answer')
  await Bun.sleep(1)
  f.pill.stop()
  gate.resolve(true)
  await Bun.sleep(1)
  expect(f.requests).toHaveLength(1)
  expect(f.pill.snapshot?.status).toBe('stopped')
  expect(f.pill.snapshot?.instructions).toHaveLength(1)
})

test('geometry uses logical display coordinates, safe insets and a centered overlay', () => {
  const bounds = require('../gui/bounds.cjs')
  const b = { x: -1200, y: 100, width: 1200, height: 800 }
  const size = { width: 200, height: 50 }
  const result = bounds({ bounds: b, workArea: b }, 34, size)
  expect(result.pill).toEqual({ ...size, x: -700, y: 134 })
  expect(result.overlay).toEqual({ x: -980, y: 236, width: 760, height: 400 })
  expect(bounds({ bounds: b, workArea: { y: 140 } }, 0, size).pill.y).toBe(146)
})

test('a foreground change while the native desktop starts pauses before sending the request', async () => {
  const f = fixture(text('Finished'))
  f.gates.confirm = false
  await f.type('Change it')
  await f.settled()
  expect(f.state.phase).toBe('paused')
  expect(f.requests).toHaveLength(0)
  f.gates.confirm = true
  await f.pill.resume()
  await f.settled()
  expect(f.views).toBe(1)
  expect(f.state.reply).toBe('Finished')
})

test('Accounts waits for desktop teardown and invalidates pending resume without discarding work', async () => {
  const f = fixture(waiting(), text('Finished'))
  await f.type('Start')
  await until(() => f.requests.length === 1)
  await f.pill.suspendForSettings()
  expect(f.events.at(-1)).toBe('close')
  expect(f.state).toMatchObject({ phase: 'paused', busy: false })
  const check = Promise.withResolvers<boolean>()
  f.gates.check = () => check.promise
  const resume = f.pill.resume()
  await f.pill.suspendForSettings()
  check.resolve(true)
  await resume
  expect(f.requests).toHaveLength(1)
  await f.pill.resume()
  await f.settled()
  expect(f.state.reply).toBe('Finished')
})

test('Accounts cancels capture or editing, preserves clarification and honors Stop', async () => {
  const f = fixture(question())
  await f.type('Start')
  await f.settled()
  f.pill.begin(true, '2')
  f.pill.speech(f.token, 'partial', 'discard')
  await f.pill.suspendForSettings()
  expect(f.events.slice(-2)).toEqual(['cancel', 'done'])
  f.pill.speech(f.token, 'final', 'late')
  expect(f.state).toMatchObject({ transcript: '', question: 'Keep the original?', phase: 'waiting' })
  f.pill.begin(false)
  await until(() => f.state.editing)
  await f.pill.suspendForSettings()
  expect(f.events.at(-1)).toBe('restore')
  f.pill.stop()
  await f.pill.resume()
  expect(f.state.active).toBeFalse()
  expect(f.requests).toHaveLength(1)
})
