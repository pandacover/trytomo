import { expect, test } from 'bun:test'
import { Voice, type Recognize } from '../src/main/pill/voice'
import { Pill, type PillState } from '../src/main/pill/controller'
import { fakeApi, text } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-voice-')
const frame = Buffer.from([0, 8, 0, 248]).toString('base64') // +2048, -2048

function setup() {
  const api = fakeApi(text('Done'))
  const sent: string[] = []
  const streams: Parameters<Recognize>[0][] = []
  let token = 0
  let state!: PillState
  const voice = new Voice(emit => {
    streams.push(emit)
    return {
      audio(data) { sent.push('audio ' + data.length) },
      end() { sent.push('commit') },
      cancel() { sent.push('closed') }
    }
  }, (action, id) => { token = id; sent.push(action) },
  (id, kind, value) => pill.speech(id, kind, value),
  (id, amplitude) => pill.level(id, amplitude))

  const pill: Pill = new Pill({
    shortcut: 'F8', display: view => { state = view }, window: async () => true,
    request: () => ({
      auth: { kind: 'apiKey', key: 'fixture' }, signal: new AbortController().signal,
      sessionsDir: tempDir(), permissions: { input: false, screenshots: true }, fetch: api.fetch,
      checkTarget: () => true, open: async () => ({ platform: 'windows', perform: async () => {}, close: async () => {} })
    }),
    audio: (command, id) => voice.command(command, id)
  })
  return { pill, voice, sent, streams, requests: api.requests, get state() { return state }, get token() { return token } }
}

test('no connection before capture, on denied microphone, or after release without samples', () => {
  const f = setup()
  f.voice.receive('pcm', 0, frame)
  f.pill.begin(true, '1')
  f.voice.receive('mic-error', f.token)
  expect(f.state.error).toContain('microphone')
  f.pill.begin(true, '2')
  f.pill.release()
  f.voice.receive('drained', f.token)
  f.voice.receive('pcm', f.token, frame)
  expect(f.state.error).toContain('No speech')
  expect(f.sent).toEqual(['start', 'cancel', 'start', 'end', 'cancel'])
  expect(f.streams).toHaveLength(0)
})

test('empty results distinguish digital silence from sound and include the release tail', () => {
  const f = setup()
  for (const tail of [undefined, frame]) {
    f.pill.begin(true, '8')
    f.voice.receive('pcm', f.token, Buffer.alloc(3200).toString('base64'))
    f.pill.release()
    f.pill.keysClear()
    if (tail) f.voice.receive('pcm', f.token, tail)
    f.voice.receive('drained', f.token)
    f.streams.at(-1)!('final', '')
    expect(f.state.error).toContain(tail ? 'ElevenLabs' : 'silent')
    expect(f.requests).toHaveLength(0)
  }
})

test('meter follows PCM before partials and the final short frame precedes the only commit', async () => {
  const f = setup()
  f.pill.begin(true, '11')
  f.voice.receive('pcm', f.token, frame)
  expect(f.state.levels[0]).toBeCloseTo(.4096)
  f.streams[0]!('partial', 'Working draft')
  expect(f.state.transcript).toBe('Working draft')
  f.pill.release()
  f.pill.keysClear()
  f.streams[0]!('final', 'Premature')
  f.voice.receive('pcm', f.token, 'AQA=')
  f.voice.receive('drained', f.token)
  f.voice.receive('drained', f.token)
  f.voice.receive('pcm', f.token, frame)
  expect(f.sent).toEqual(['start', 'audio 4', 'end', 'audio 2', 'commit'])
  expect(f.requests).toHaveLength(0)
  f.streams[0]!('final', 'Use my correction')
  f.streams[0]!('final', 'Duplicate')
  for (let i = 0; i < 100 && !f.state.reply; i++) await Bun.sleep(5)
  expect(f.state.reply).toBe('Done')
  expect(f.requests).toHaveLength(1)
  const input = JSON.stringify(f.requests[0]!.body.input)
  expect(input).toContain('Use my correction')
  expect(input).not.toMatch(/Working draft|Premature|Duplicate/)
})

test('stop, late capture frames and old sockets cannot interfere with a later hold', async () => {
  const f = setup()
  f.pill.begin(true, '12')
  const first = f.token
  f.voice.receive('pcm', first, frame)
  f.pill.release()
  f.pill.stop()
  expect(f.sent.slice(-2)).toEqual(['closed', 'cancel'])
  f.pill.begin(true, '13')
  f.voice.receive('pcm', f.token, frame)
  f.voice.receive('pcm', first, frame)
  f.voice.receive('drained', first)
  f.streams[0]!('partial', 'Stale')
  expect(f.state.transcript).toBe('')
  f.pill.release()
  f.pill.keysClear()
  f.voice.receive('drained', f.token)
  f.streams[0]!('final', 'Stale')
  f.streams[1]!('error', 'Quota exhausted')
  f.streams[1]!('final', 'Obsolete')
  await Bun.sleep(5)
  expect(f.state.error).toBe('Quota exhausted')
  expect(f.requests).toHaveLength(0)
  expect(f.sent.filter(e => e === 'commit')).toHaveLength(1)
})

test('hands-free turns share one stream until cancellation or failure, including across mode switches', () => {
  const events: string[] = []
  const streams: Parameters<Recognize>[0][] = []
  const voice = new Voice((emit, continuous) => {
    streams.push(emit)
    events.push(continuous ? 'automatic' : 'manual')
    return {
      audio: () => events.push('audio'), end: () => events.push('commit'), cancel: () => events.push('closed')
    }
  }, action => events.push(action), (_, kind, text) => events.push(kind + ' ' + text), () => {})

  voice.command('listen', 1)
  expect(streams).toHaveLength(0)
  voice.receive('pcm', 1, frame)
  streams[0]!('partial', 'Open')
  streams[0]!('final', 'Open Excalidraw')
  voice.receive('pcm', 1, frame)
  streams[0]!('final', 'Blue rectangle')
  expect(events).toEqual(['listen', 'automatic', 'audio', 'partial Open', 'final Open Excalidraw', 'audio', 'final Blue rectangle'])

  events.length = 0
  voice.command('start', 2)
  voice.receive('pcm', 1, frame)
  voice.receive('pcm', 2, frame)
  streams[0]!('final', 'Stale command')
  streams[0]!('error', 'Stale error')
  streams[1]!('final', 'Premature')
  voice.command('end', 2)
  voice.receive('drained', 2)
  streams[1]!('final', 'New hold')
  expect(events).toEqual(['closed', 'cancel', 'start', 'manual', 'audio', 'end', 'commit', 'final New hold'])

  events.length = 0
  voice.command('listen', 3)
  voice.receive('pcm', 3, frame)
  streams[2]!('error', 'Connection lost')
  streams[2]!('final', 'Late command')
  voice.receive('pcm', 3, frame)
  expect(events).toEqual(['closed', 'cancel', 'listen', 'automatic', 'audio', 'closed', 'cancel', 'error Connection lost'])
})
