const endpoint = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime' +
  '?model_id=scribe_v3_live&language_code=en&multilang_mode=false' +
  '&audio_format=pcm_16000&commit_strategy=manual&enable_logging=false'
const bytesPerSecond = 16000 * 2
const connectionError = 'Could not connect to ElevenLabs. Check your network and the key in Accounts, or type instead.'

type Socket = Pick<WebSocket, 'onmessage' | 'onerror' | 'onclose' | 'send' | 'close' | 'bufferedAmount'> &
  Partial<Pick<WebSocket, 'terminate'>>
type Connect = (url: string, options: { headers: Record<string, string> }) => Socket
type Emit = (kind: 'partial' | 'final' | 'error', value: string) => void
interface ScribeOptions {
  continuous?: boolean
  onReady?: () => void
  keyterms?: readonly string[]
  connect?: Connect
  timeoutMs?: number
}

// Realtime keyterm prompting costs extra. Only include explicit, nonempty terms.
export function parseKeyterms(raw: string | undefined): string[] {
  const terms = [...new Set((raw ?? '').split(',').map(term => term.trim()).filter(Boolean))]
  if (terms.length > 100 || terms.reduce((sum, term) => sum + [...term].length, 0) > 1000) {
    throw Error('TOMO_VOICE_KEYTERMS allows up to 100 terms and 1,000 characters in total.')
  }
  return terms
}

// Never forward server messages, transport diagnostics or close reasons to the UI.
function failure(type: string) {
  switch (type) {
    case 'auth_error': return 'Check the ElevenLabs key in Accounts and its speech-to-text access.'
    case 'unaccepted_terms': return 'Review the Scribe terms in the ElevenLabs dashboard before using voice.'
    case 'quota_exceeded': return 'Check your ElevenLabs quota or click to type.'
    case 'rate_limited': case 'commit_throttled': case 'resource_exhausted': case 'queue_overflow':
      return 'ElevenLabs is busy or rate limited. Try again in a moment or type instead.'
    case 'insufficient_audio_activity': return 'No speech detected. Check your microphone and try again.'
    default: return 'ElevenLabs could not transcribe this recording. Try again or click to type.'
  }
}

/** One authenticated connection per hold or listening session. No retry or replay. */
export class Scribe {
  private readonly timeoutMs: number
  private readonly continuous: boolean
  private readonly onReady?: () => void
  private socket?: Socket
  private timer?: ReturnType<typeof setTimeout>
  private ready = false
  private released = false
  private closed = false
  private readonly frames: Buffer[] = []
  private queuedBytes = 0
  private segmentBytes = 0
  private commitsPending = 0
  private transcript = ''

  constructor(key: string, private readonly emit: Emit, options: ScribeOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 10_000
    this.continuous = !!options.continuous
    this.onReady = options.onReady
    try {
      const url = new URL(endpoint)
      if (this.continuous) {
        url.searchParams.set('commit_strategy', 'turn_prediction')
        url.searchParams.set('filter_background_audio', 'true')
        // Even in silence, loss of the recognition path must end capture.
        url.searchParams.set('keepalive_interval_ms', '2000')
      }
      for (const term of options.keyterms ?? []) url.searchParams.append('keyterms', term)
      const connect = options.connect ?? ((url, options) => new WebSocket(url, options))
      const socket = this.socket = connect(url.href, { headers: { 'xi-api-key': key } })
      socket.onerror = socket.onclose = () => this.fail(connectionError)
      socket.onmessage = event => this.receive(event.data)
      this.deadline()
    } catch {
      queueMicrotask(() => this.fail(connectionError))
    }
  }

  audio(data: Uint8Array) {
    if (this.closed || this.released || !data.length) return
    if (data.length % 2 || data.length > bytesPerSecond) return this.fail(failure('input_error'))
    this.queuedBytes += data.length
    if (this.queuedBytes > 10 * bytesPerSecond) return this.fail(connectionError)
    // Scribe recommends 100–1000 ms chunks. Keep a shorter release tail
    // with the retained frame so it can't trigger a second commit at 25 s.
    const last = this.frames.at(-1)
    if (last && data.length < bytesPerSecond / 10 && last.length + data.length <= bytesPerSecond) {
      this.frames[this.frames.length - 1] = Buffer.concat([last, data])
    } else {
      this.frames.push(Buffer.from(data))
    }
    this.drain()
  }

  end() {
    if (this.closed || this.released) return
    // Never turn an unfinished sentence into an instruction on exit.
    if (this.continuous) return this.cancel()
    this.released = true
    if (!this.frames.length) return this.fail(failure('insufficient_audio_activity'))
    this.drain()
  }

  cancel() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.frames.length = 0
    this.transcript = ''
    const socket = this.socket
    this.socket = undefined
    try { socket?.terminate ? socket.terminate() : socket?.close() }
    catch {
      // A connecting or already-closed transport can reject termination.
      try { socket?.close() } catch { /* callbacks already invalidated */ }
    }
  }

  private fail(message: string) {
    if (this.closed) return
    this.cancel()
    this.emit('error', message)
  }

  private deadline() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.fail('ElevenLabs timed out. Check the connection or click to type.'), this.timeoutMs)
  }

  private drain() {
    const socket = this.socket
    if (!socket || !this.ready) return
    // Only push-to-talk needs a retained release frame and manual segments.
    const retain = this.continuous || this.released ? 0 : 1
    while (!this.closed && this.frames.length > retain) {
      const frame = this.frames.shift()!
      this.queuedBytes -= frame.length
      if (!this.continuous) this.segmentBytes += frame.length
      const commit = !this.continuous && (!this.frames.length || this.segmentBytes >= 25 * bytesPerSecond)
      if (commit) {
        this.segmentBytes = 0
        if (++this.commitsPending === 1) this.deadline()
      }
      if (socket.bufferedAmount > 10 * bytesPerSecond * 4 / 3) return this.fail(connectionError)
      try {
        socket.send(JSON.stringify({
          message_type: 'input_audio_chunk', audio_base_64: frame.toString('base64'), sample_rate: 16000, commit
        }))
      } catch {
        return this.fail(connectionError)
      }
    }
  }

  private receive(data: unknown) {
    if (this.closed) return
    let event
    try { event = JSON.parse(String(data)) }
    catch { return this.fail(failure('error')) }
    const type = event?.message_type
    if (type === 'session_started' && !this.ready) {
      clearTimeout(this.timer)
      if (this.continuous) this.deadline()
      this.ready = true
      this.onReady?.()
      this.drain()
      return
    }
    // Accounts without zero retention may receive a warning after session_started.
    if (type === 'warning' || type === 'committed_transcript_with_timestamps' || type === 'final_transcript') return
    if (type === 'eager_end_of_turn' || type === 'turn_resumed') return
    if (!this.ready || (type !== 'partial_transcript' && type !== 'committed_transcript') ||
        typeof event.text !== 'string') return this.fail(failure(type))

    if (this.continuous) {
      this.timer?.refresh()
      // Even high-confidence partials can change. Treat each committed
      // segment independently and clear provisional captions on silence.
      const text = event.text.trim()
      this.emit(text && type === 'committed_transcript' ? 'final' : 'partial', text)
      return
    }

    const text = [this.transcript, event.text.trim()].filter(Boolean).join(' ')
    if (type === 'committed_transcript') {
      this.transcript = text
      if (this.commitsPending && --this.commitsPending === 0) {
        clearTimeout(this.timer)
        if (this.released && !this.frames.length) {
          this.cancel()
          this.emit('final', text)
          return
        }
      }
    }
    this.emit('partial', text)
  }
}
