import { expect, test } from 'bun:test'
import { Scribe } from '../src/main/pill/scribe'

const frame = new Uint8Array(3200).fill(7)
const tail = new Uint8Array([1, 2, 3, 4])

test('Bun authenticates on upgrade and streams a held utterance to a loopback Scribe server', async () => {
  const requests: Request[] = []
  const chunks: object[] = []
  const done = Promise.withResolvers<void>()
  const events: string[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      requests.push(request)
      if (!server.upgrade(request)) return new Response(null, { status: 400 })
    },
    websocket: {
      open(ws) { ws.send(JSON.stringify({ message_type: 'session_started' })) },
      message(ws, data) {
        const chunk = JSON.parse(String(data))
        chunks.push(chunk)
        if (!chunk.commit) ws.send(JSON.stringify({ message_type: 'partial_transcript', text: 'Keep' }))
        else ws.send(JSON.stringify({ message_type: 'committed_transcript', text: 'Keep it.' }))
      }
    }
  })
  const client = new Scribe('fixture', (kind, text) => {
    events.push(kind + ' ' + text)
    if (kind === 'partial') client.end()
    else done.resolve()
  }, (url, options) => {
    const target = new URL(url)
    expect(target.origin).toBe('wss://api.elevenlabs.io')
    return new WebSocket('ws://127.0.0.1:' + server.port + target.pathname + target.search, options)
  }, 1500)
  try {
    client.audio(frame)
    client.audio(tail)
    await done.promise
    expect(requests).toHaveLength(1)
    expect(requests[0]!.headers.get('xi-api-key')).toBe('fixture')
    const url = new URL(requests[0]!.url)
    expect(url.pathname).toBe('/v1/speech-to-text/realtime')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      model_id: 'scribe_v3_live', commit_strategy: 'manual', audio_format: 'pcm_16000', enable_logging: 'false'
    })
    expect(chunks).toEqual([frame, tail].map((data, i) => ({
      message_type: 'input_audio_chunk', sample_rate: 16000, audio_base_64: Buffer.from(data).toString('base64'),
      commit: i === 1
    })))
    expect(events).toEqual(['partial Keep', 'final Keep it.'])
  } finally {
    client.cancel()
    await server.stop(true)
  }
})

function fixture(timeoutMs?: number) {
  const sent: { audio_base_64: string; commit: boolean }[] = []
  const events: string[] = []
  let closed = 0
  const socket = {
    onmessage: null as WebSocket['onmessage'], onerror: null as WebSocket['onerror'], onclose: null as WebSocket['onclose'],
    bufferedAmount: 0, close() { closed++ },
    send(data: string) { sent.push(JSON.parse(data)) }
  }
  const client = new Scribe('fixture', (kind, text) => events.push(kind + ' ' + text), () => socket, timeoutMs)
  function deliver(message_type: string, text?: string) {
    socket.onmessage!.call(socket as WebSocket, new MessageEvent('message', {
      data: JSON.stringify({ message_type, text, error: 'sensitive failure details' })
    }))
  }
  return { sent, socket, client, events, get closed() { return closed }, deliver }
}

test('quick release before session start commits only the last chunk, even for a short hold', () => {
  const f = fixture()
  f.client.audio(tail)
  f.client.end()
  f.client.end()
  f.client.audio(frame)
  expect(f.sent).toHaveLength(0)
  f.deliver('session_started')
  f.deliver('warning')
  expect(f.sent).toHaveLength(1)
  expect(f.sent[0]).toMatchObject({ commit: true, audio_base_64: 'AQIDBA==' })
  f.deliver('partial_transcript', 'wrong')
  f.deliver('final_transcript', 'not committed')
  f.deliver('committed_transcript', 'yes')
  f.deliver('committed_transcript', 'duplicate')
  expect(f.events).toEqual(['partial wrong', 'final yes'])
  expect(f.closed).toBe(1)
})

test('a boundary commit in flight at release cannot submit a truncated instruction', () => {
  const f = fixture()
  f.deliver('session_started')
  for (let i = 0; i < 250; i++) f.client.audio(frame)
  f.client.audio(tail)
  f.client.end()
  expect(f.sent.filter(x => x.commit)).toHaveLength(2)
  f.deliver('committed_transcript', 'Keep the draft.')
  f.deliver('partial_transcript', 'Do')
  expect(f.events).toEqual(['partial Keep the draft.', 'partial Keep the draft. Do'])
  f.deliver('committed_transcript', 'Do not send.')
  expect(f.events.at(-1)).toBe('final Keep the draft. Do not send.')
})

test('server segments stay provisional until the final manual commit, even if the tail is silent', () => {
  const f = fixture()
  f.deliver('session_started')
  f.client.audio(frame)
  f.client.audio(frame)
  f.deliver('committed_transcript', 'Shorter')
  expect(f.events).toEqual(['partial Shorter'])
  f.client.end()
  f.deliver('committed_transcript', '')
  expect(f.events.at(-1)).toBe('final Shorter')
})

test('cancellation drops queued audio and ignores late events before and after release', () => {
  for (const connected of [false, true]) {
    const f = fixture()
    if (connected) f.deliver('session_started')
    else Object.assign(f.socket, { terminate() { throw Error('still connecting') } })
    f.client.audio(frame)
    f.client.end()
    f.client.cancel()
    f.client.cancel()
    f.deliver('session_started')
    f.deliver('committed_transcript', 'late')
    f.deliver('auth_error')
    expect(f.events).toEqual([])
    expect(f.sent).toHaveLength(connected ? 1 : 0)
    expect(f.closed).toBe(1)
  }
})

test('every error is terminal and omits server or transport details', async () => {
  for (const type of ['quota_exceeded', 'auth_error', 'unaccepted_terms', 'rate_limited', 'queue_overflow',
    'commit_throttled', 'transcriber_error', 'insufficient_audio_activity', 'input_error', 'error', 'close']) {
    const f = fixture()
    f.deliver('session_started')
    f.client.audio(tail)
    f.client.end()
    if (type === 'close') f.socket.onclose!.call(f.socket as WebSocket, new CloseEvent('close'))
    else f.deliver(type)
    f.deliver('committed_transcript', 'late')
    expect(f.events).toHaveLength(1)
    expect(f.events[0]).toStartWith('error ')
    expect(f.events[0]).not.toContain('sensitive')
    expect(f.closed).toBe(1)
  }
  const events: string[] = []
  new Scribe('fixture', (kind, text) => events.push(kind + ' ' + text), () => { throw Error('sensitive') })
  expect(events).toHaveLength(0)
  await Promise.resolve()
  expect(events[0]).toStartWith('error ')
  expect(events[0]).not.toContain('sensitive')
})

test('setup and commitment timeouts discard partials, and audio backlog is bounded', async () => {
  const pending = fixture(10)
  const waiting = fixture(10)
  waiting.deliver('session_started')
  waiting.client.audio(frame)
  waiting.deliver('partial_transcript', 'not final')
  waiting.client.end()
  await Bun.sleep(30)
  for (const f of [pending, waiting]) {
    f.deliver('committed_transcript', 'late')
    expect(f.closed).toBe(1)
    expect(f.events.at(-1)).toStartWith('error ')
  }
  const f = fixture()
  for (let i = 0; i < 101; i++) f.client.audio(frame)
  f.deliver('session_started')
  expect(f.sent).toHaveLength(0)
  expect(f.events[0]).toStartWith('error ')
})
