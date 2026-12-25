export type VoiceBackend = 'elevenlabs' | 'moonshine'

// A hold commits after the release tail drains. Hands-free sessions deliver
// multiple committed turns while the microphone stays open.
// Moonshine carries the question shown at capture from PCM to speech onset.
// Zero means none was shown. An absent marker means timing is unknown.
export type Recognize = (emit: (event: 'partial' | 'final' | 'error', text: string, questionVersion?: number) => void,
  continuous?: boolean, onReady?: () => void) => {
  audio(data: Uint8Array, questionVersion?: number): void
  end(): void
  cancel(): void
}

interface Capture {
  token: number
  continuous: boolean
  ending: boolean
  drained: boolean
  stream?: ReturnType<Recognize>
  timeout?: ReturnType<typeof setTimeout>
  onset: AcousticOnset
}

// Diagnostic estimate only. The worklet delivers 100 ms of 16 kHz mono PCM16
// at a time, plus a short release tail. Keep no samples. Backdating from host
// receipt accounts for the chunk duration, but not device or IPC latency.
const bytesPerMs = 16 * 2
const windowBytes = 20 * bytesPerMs

class AcousticOnset {
  at?: number
  transcriptSeen = false
  private candidate = 0
  private active = 0
  private quiet = 0

  window(energy: number, start: number, continuous: boolean) {
    if (this.transcriptSeen) return
    // Three consecutive 20 ms windows above roughly -42 dBFS reject spikes.
    if (energy < windowBytes / 2 * 256 ** 2) {
      this.active = 0
      // Ambient noise may have no matching transcript or final to reset us.
      if (continuous && ++this.quiet >= 100) this.at = undefined
      return
    }
    this.quiet = 0
    if (!this.active) this.candidate = start
    if (++this.active === 3) this.at ??= this.candidate
  }
}

export class Voice {
  private current?: Capture

  constructor(
    private readonly recognize: Recognize,
    private readonly capture: (command: 'start' | 'listen' | 'end' | 'cancel', token: number) => void,
    private readonly result: (token: number, kind: 'partial' | 'final' | 'error', text: string,
      origin?: 'capture' | 'recognition', acousticOnsetAt?: number, questionVersion?: number) => void,
    private readonly level: (token: number, amplitude: number) => void,
    private readonly ready?: (token: number) => void
  ) {}

  command(command: 'start' | 'listen' | 'end' | 'cancel', token: number) {
    if (command === 'start' || command === 'listen') {
      if (this.current) this.command('cancel', this.current.token)
      this.current = { token, continuous: command === 'listen', ending: false, drained: false, onset: new AcousticOnset() }
      this.capture(command, token)
      return
    }
    const session = this.current
    if (!session || session.token !== token) return
    if (command === 'cancel' || session.continuous) {
      this.current = undefined
      clearTimeout(session.timeout)
      session.stream?.cancel()
      this.capture('cancel', token)
    } else if (!session.ending) {
      session.ending = true
      session.timeout = setTimeout(() => {
        if (this.current === session) this.fail(token, 'Microphone did not stop cleanly. Try again or type.')
      }, 3000)
      this.capture('end', token)
    }
  }

  private fail(token: number, message: string, origin: 'capture' | 'recognition' = 'capture') {
    this.command('cancel', token)
    this.result(token, 'error', message, origin)
  }

  receive(action: 'pcm' | 'drained' | 'mic-error', token: number, payload?: string, questionVersion?: number) {
    const session = this.current
    if (!session || session.token !== token || session.drained) return
    if (action === 'mic-error') {
      this.fail(token, payload || 'Check microphone access for Electron or click to type.')
      return
    }
    if (action === 'drained') {
      if (!session.ending) return this.fail(token, 'Microphone disconnected. Try again or type.')
      session.drained = true
      clearTimeout(session.timeout)
      if (session.stream) session.stream.end()
      else this.result(token, 'final', '')
      return
    }
    const pcm = Buffer.from(payload ?? '', 'base64')
    if (!pcm.length || pcm.length % 2) return this.fail(token, 'Invalid microphone audio. Try again or type.')
    const received = performance.now()
    let energy = 0
    for (let i = 0; i < pcm.length; i += windowBytes) {
      const end = Math.min(i + windowBytes, pcm.length)
      let windowEnergy = 0
      for (let j = i; j < end; j += 2) windowEnergy += pcm.readInt16LE(j) ** 2
      energy += windowEnergy
      if (end - i === windowBytes)
        session.onset.window(windowEnergy, received - (pcm.length - i) / bytesPerMs, session.continuous)
    }
    this.level(token, Math.min(1, Math.sqrt(energy * 2 / pcm.length) / 5000))
    // A denied device or a tap that ended before it opened makes no request.
    if (session !== this.current) return
    session.stream ??= this.recognize((kind, text, version) => {
      if (session !== this.current) return
      if (kind === 'error') return this.fail(token, text, 'recognition')
      if (kind === 'final' && !session.continuous && !session.drained) return
      const { at } = session.onset
      if (kind === 'final') session.onset = new AcousticOnset()
      else if (text.trim()) session.onset.transcriptSeen = true
      this.result(token, kind, text, undefined, at, version)
    }, session.continuous, () => {
      if (session === this.current) this.ready?.(token)
    })
    if (session !== this.current) return session.stream.cancel()
    session.stream.audio(pcm, questionVersion)
  }
}
