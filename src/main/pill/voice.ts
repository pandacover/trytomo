export type VoiceBackend = 'elevenlabs' | 'moonshine'

// A hold commits after the release tail drains. Hands-free sessions deliver
// multiple committed turns while the microphone stays open.
export type Recognize = (emit: (event: 'partial' | 'final' | 'error', text: string) => void,
  continuous?: boolean, onReady?: () => void) => {
  audio(data: Uint8Array): void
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
}

export class Voice {
  private current?: Capture

  constructor(
    private readonly recognize: Recognize,
    private readonly capture: (command: 'start' | 'listen' | 'end' | 'cancel', token: number) => void,
    private readonly result: (token: number, kind: 'partial' | 'final' | 'error', text: string, origin?: 'capture' | 'recognition') => void,
    private readonly level: (token: number, amplitude: number) => void,
    private readonly ready?: (token: number) => void
  ) {}

  command(command: 'start' | 'listen' | 'end' | 'cancel', token: number) {
    if (command === 'start' || command === 'listen') {
      if (this.current) this.command('cancel', this.current.token)
      this.current = { token, continuous: command === 'listen', ending: false, drained: false }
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

  receive(action: 'pcm' | 'drained' | 'mic-error', token: number, payload?: string) {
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
    let energy = 0
    for (let i = 0; i < pcm.length; i += 2) energy += pcm.readInt16LE(i) ** 2
    this.level(token, Math.min(1, Math.sqrt(energy * 2 / pcm.length) / 5000))
    // A denied device or a tap that ended before it opened makes no request.
    if (session !== this.current) return
    session.stream ??= this.recognize((kind, text) => {
      if (session !== this.current) return
      if (kind === 'error') return this.fail(token, text, 'recognition')
      if (kind !== 'final' || session.continuous || session.drained) this.result(token, kind, text)
    }, session.continuous, () => {
      if (session === this.current) this.ready?.(token)
    })
    if (session !== this.current) return session.stream.cancel()
    session.stream.audio(pcm)
  }
}
