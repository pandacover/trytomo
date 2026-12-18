// The microphone and recognizer have separate lifetimes. Stop recording at
// key-up, then commit once the last in-flight PCM frame reaches the host.
export type Recognize = (emit: (event: 'partial' | 'final' | 'error', text: string) => void) => {
  audio(data: Uint8Array): void
  end(): void
  cancel(): void
}

interface Hold {
  token: number
  ending: boolean
  drained: boolean
  stream?: ReturnType<Recognize>
  timeout?: ReturnType<typeof setTimeout>
}

export class Voice {
  private hold?: Hold

  constructor(
    private readonly recognize: Recognize,
    private readonly capture: (command: 'start' | 'end' | 'cancel', token: number) => void,
    private readonly result: (token: number, kind: 'partial' | 'final' | 'error', text: string) => void,
    private readonly level: (token: number, amplitude: number) => void
  ) {}

  command(command: 'start' | 'end' | 'cancel', token: number) {
    if (command === 'start') {
      if (this.hold) this.command('cancel', this.hold.token)
      this.hold = { token, ending: false, drained: false }
      this.capture('start', token)
      return
    }
    const hold = this.hold
    if (!hold || hold.token !== token) return
    if (command === 'cancel') {
      this.hold = undefined
      clearTimeout(hold.timeout)
      hold.stream?.cancel()
      this.capture('cancel', token)
    } else if (!hold.ending) {
      hold.ending = true
      hold.timeout = setTimeout(() => {
        if (this.hold === hold) this.result(token, 'error', 'Microphone did not stop cleanly. Try again or type.')
      }, 3000)
      this.capture('end', token)
    }
  }

  receive(action: 'pcm' | 'drained' | 'mic-error', token: number, payload?: string) {
    const hold = this.hold
    if (!hold || hold.token !== token || hold.drained) return
    if (action === 'mic-error') {
      this.result(token, 'error', payload || 'Check microphone access for Electron or click to type.')
      return
    }
    if (action === 'drained') {
      if (!hold.ending) return this.result(token, 'error', 'Microphone disconnected. Try again or type.')
      hold.drained = true
      clearTimeout(hold.timeout)
      if (hold.stream) hold.stream.end()
      else this.result(token, 'final', '')
      return
    }
    const pcm = Buffer.from(payload ?? '', 'base64')
    if (!pcm.length || pcm.length % 2) return this.result(token, 'error', 'Invalid microphone audio. Try again or type.')
    let energy = 0
    for (let i = 0; i < pcm.length; i += 2) energy += pcm.readInt16LE(i) ** 2
    this.level(token, Math.min(1, Math.sqrt(energy * 2 / pcm.length) / 5000))
    // A denied device or a tap that ended before it opened makes no request.
    hold.stream ??= this.recognize((kind, text) => {
      if (this.hold === hold && (kind !== 'final' || hold.drained)) this.result(token, kind, text)
    })
    hold.stream.audio(pcm)
  }
}
