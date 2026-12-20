import { expect, test } from 'bun:test'
import { parseKeyterms, Scribe } from '../src/main/pill/scribe'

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
  }, {
    timeoutMs: 1500,
    connect(url, options) {
      const target = new URL(url)
      expect(target.origin).toBe('wss://api.elevenlabs.io')
      return new WebSocket('ws://127.0.0.1:' + server.port + target.pathname + target.search, options)
    }
  })
  try {
    client.audio(frame)
    client.audio(frame)
    client.audio(tail)
    await done.promise
    expect(requests).toHaveLength(1)
    expect(requests[0]!.headers.get('xi-api-key')).toBe('fixture')
    const url = new URL(requests[0]!.url)
    expect(url.pathname).toBe('/v1/speech-to-text/realtime')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      model_id: 'scribe_v3_live', language_code: 'en', multilang_mode: 'false',
      commit_strategy: 'manual', audio_format: 'pcm_16000', enable_logging: 'false'
    })
    expect(chunks).toEqual([frame, Buffer.concat([frame, tail])].map((data, i) => ({
      message_type: 'input_audio_chunk', sample_rate: 16000, audio_base_64: Buffer.from(data).toString('base64'),
      commit: i === 1
    })))
    expect(events).toEqual(['partial Keep', 'final Keep it.'])
  } finally {
    client.cancel()
    await server.stop(true)
  }
})

function fixture(options: ConstructorParameters<typeof Scribe>[2] = {}) {
  const sent: { audio_base_64: string; commit: boolean }[] = []
  const events: string[] = []
  let closed = 0
  const socket = {
    onmessage: null as WebSocket['onmessage'], onerror: null as WebSocket['onerror'], onclose: null as WebSocket['onclose'],
    bufferedAmount: 0, close() { closed++ },
    send(data: string) { sent.push(JSON.parse(data)) }
  }
  let endpoint = ''
  const client = new Scribe('fixture', (kind, text) => events.push(kind + ' ' + text), {
    ...options, connect(url) { endpoint = url; return socket }
  })
  function deliver(message_type: string, text?: string) {
    socket.onmessage!.call(socket as WebSocket, new MessageEvent('message', {
      data: JSON.stringify({ message_type, text, error: 'sensitive failure details' })
    }))
  }
  return { sent, socket, client, events, endpoint, get closed() { return closed }, deliver }
}

test('hands-free streams every frame and only independent committed turns become final', () => {
  let ready = 0
  const f = fixture({ keyterms: ['Excalidraw'], continuous: true, onReady: () => ready++ })
  expect(Object.fromEntries(new URL(f.endpoint).searchParams)).toEqual({
    model_id: 'scribe_v3_live', language_code: 'en', multilang_mode: 'false',
    commit_strategy: 'turn_prediction', audio_format: 'pcm_16000',
    enable_logging: 'false', filter_background_audio: 'true', keepalive_interval_ms: '2000', keyterms: 'Excalidraw'
  })
  f.client.audio(frame)
  expect(f.sent).toHaveLength(0)
  expect(ready).toBe(0)
  f.deliver('session_started')
  expect(ready).toBe(1)
  expect(f.sent).toHaveLength(1)
  f.deliver('partial_transcript', 'Open X')
  f.deliver('eager_end_of_turn', 'Open X')
  f.deliver('turn_resumed', 'Open Excalidraw')
  f.deliver('committed_transcript', ' Open Excalidraw ')
  f.deliver('committed_transcript_with_timestamps', 'Open Excalidraw')
  for (let i = 0; i < 300; i++) f.client.audio(frame)
  expect(f.sent).toHaveLength(301)
  expect(f.sent.some(chunk => chunk.commit)).toBe(false)
  f.deliver('committed_transcript', '   ')
  f.deliver('partial_transcript', 'Blue')
  f.deliver('committed_transcript', 'Blue rectangle.')
  f.deliver('partial_transcript', 'Unfinished')
  expect(f.closed).toBe(0)
  f.client.end()
  f.deliver('committed_transcript', 'Late')
  expect(f.closed).toBe(1)
  expect(f.events).toEqual([
    'partial Open X', 'final Open Excalidraw', 'partial ', 'partial Blue', 'final Blue rectangle.', 'partial Unfinished'
  ])
})

test('hands-free closes once on backpressure and drops any later transcript', () => {
  const f = fixture({ continuous: true })
  f.deliver('session_started')
  f.socket.bufferedAmount = 1_000_000
  f.client.audio(frame)
  f.deliver('committed_transcript', 'Late')
  f.client.cancel()
  expect(f.closed).toBe(1)
  expect(f.sent).toHaveLength(0)
  expect(f.events).toHaveLength(1)
  expect(f.events[0]).toStartWith('error ')
})

test('optional keyterms are individually encoded and never rewrite the transcript', () => {
  expect(parseKeyterms(undefined)).toEqual([])
  expect(parseKeyterms(', ,')).toEqual([])
  const terms = parseKeyterms(' Excalidraw, ,Excalidraw, 東京, A&B+C #1, X&enable_logging=true ')
  expect(terms).toEqual(['Excalidraw', '東京', 'A&B+C #1', 'X&enable_logging=true'])
  const f = fixture({ keyterms: terms })
  const url = new URL(f.endpoint)
  expect(url.searchParams.getAll('keyterms')).toEqual(terms)
  expect(url.searchParams.getAll('enable_logging')).toEqual(['false'])
  expect(f.endpoint).not.toContain('fixture')
  f.deliver('session_started')
  f.client.audio(frame)
  f.client.end()
  f.deliver('committed_transcript', 'X Kill a draw')
  expect(f.events).toEqual(['final X Kill a draw'])
})

test('keyterm limits apply to distinct terms and Unicode characters without exposing the list', () => {
  const terms = Array.from({ length: 100 }, (_, i) => 'term' + i)
  expect(parseKeyterms([...terms, terms[0]].join(','))).toEqual(terms)
  const long = '𐐀'.repeat(1000)
  expect(parseKeyterms(long)).toEqual([long])
  for (const input of [terms.join(','), long]) {
    expect(() => parseKeyterms(input + ',PrivateTerm')).toThrow(/^TOMO_VOICE_KEYTERMS allows up to 100 terms and 1,000 characters in total\.$/)
  }
})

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

test('a short release tail stays with the held frame even at a segment boundary', () => {
  const f = fixture()
  f.deliver('session_started')
  for (let i = 0; i < 250; i++) f.client.audio(frame)
  f.client.audio(tail)
  f.client.end()
  expect(f.sent.filter(x => x.commit)).toHaveLength(1)
  expect(f.sent.at(-1)).toMatchObject({
    audio_base_64: Buffer.concat([frame, tail]).toString('base64'), commit: true
  })
  f.deliver('committed_transcript', 'Keep the draft.')
  expect(f.events).toEqual(['final Keep the draft.'])
})

test('a boundary commit in flight at release cannot submit a truncated instruction', () => {
  const f = fixture()
  f.deliver('session_started')
  for (let i = 0; i < 251; i++) f.client.audio(frame)
  f.client.audio(tail)
  f.client.end()
  expect(f.sent.filter(x => x.commit)).toHaveLength(2)
  f.deliver('committed_transcript', 'Keep the draft.')
  f.deliver('partial_transcript', 'Do')
  expect(f.events).toEqual(['partial Keep the draft.', 'partial Keep the draft. Do'])
  f.deliver('committed_transcript', 'Do not send.')
  expect(f.events.at(-1)).toBe('final Keep the draft. Do not send.')
})

test('long holds preserve all samples and commit before the automatic split', () => {
  const f = fixture()
  const samples = Array.from({ length: 520 }, (_, i) => Buffer.alloc(frame.length, i % 256))
  for (const [i, data] of samples.entries()) {
    f.client.audio(data)
    if (i === 3) f.deliver('session_started')
    if (i === 252) f.deliver('committed_transcript', 'First.')
    if (i === 505) f.deliver('committed_transcript', 'Second.')
  }
  f.client.audio(tail)
  f.client.end()
  expect(f.sent.flatMap((x, i) => x.commit ? [i + 1] : [])).toEqual([250, 500, 520])
  const received = Buffer.concat(f.sent.map(x => Buffer.from(x.audio_base_64, 'base64')))
  expect(received.equals(Buffer.concat([...samples, tail]))).toBe(true)
  f.deliver('partial_transcript', 'Draft')
  f.deliver('committed_transcript', 'Last.')
  expect(f.events).toEqual([
    'partial First.', 'partial First. Second.', 'partial First. Second. Draft', 'final First. Second. Last.'
  ])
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
  new Scribe('fixture', (kind, text) => events.push(kind + ' ' + text), {
    keyterms: ['PrivateTerm'],
    connect(url, options) { throw Error(url + options.headers['xi-api-key']) }
  })
  expect(events).toHaveLength(0)
  await Promise.resolve()
  expect(events[0]).toStartWith('error ')
  expect(events[0]).not.toMatch(/PrivateTerm|fixture/)
})

test('setup and commitment timeouts discard partials, and audio backlog is bounded', async () => {
  const pending = fixture({ timeoutMs: 10 })
  const stalled = fixture({ timeoutMs: 10, continuous: true })
  stalled.deliver('session_started')
  stalled.client.audio(frame)
  stalled.deliver('partial_transcript', '')
  const waiting = fixture({ timeoutMs: 10 })
  waiting.deliver('session_started')
  waiting.client.audio(frame)
  waiting.deliver('partial_transcript', 'not final')
  waiting.client.end()
  await Bun.sleep(30)
  for (const f of [pending, waiting, stalled]) {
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
