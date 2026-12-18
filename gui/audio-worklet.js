// The AudioContext resamples the chosen microphone to 16 kHz mono. Emit
// 100 ms chunks plus the last short frame when the user releases the key.
class PillMicrophone extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new DataView(new ArrayBuffer(3200))
    this.offset = 0
    this.done = false
    this.port.onmessage = () => {
      this.done = true
      this.flush()
      this.port.postMessage(null)
    }
  }

  flush() {
    if (!this.offset) return
    const bytes = this.frame.buffer.slice(0, this.offset)
    this.port.postMessage(bytes, [bytes])
    this.offset = 0
  }

  process(inputs) {
    if (this.done) return false
    const mono = inputs[0]?.[0]
    if (mono) for (const value of mono) {
      const pcm = Math.max(-32768, Math.min(32767, Math.round(value * 32768)))
      this.frame.setInt16(this.offset, pcm, true)
      this.offset += 2
      if (this.offset === this.frame.byteLength) this.flush()
    }
    return true
  }
}

registerProcessor('pill-microphone', PillMicrophone)
