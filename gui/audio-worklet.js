// The AudioContext resamples the chosen microphone to 16 kHz mono. Emit
// 100 ms chunks, flushing early at question boundaries and on key release.
class PillMicrophone extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new DataView(new ArrayBuffer(3200))
    this.offset = 0
    this.done = false
    this.port.onmessage = event => {
      if (this.done) return
      if (event?.data?.questionVersion !== undefined) {
        // The microphone may have input queued before the worklet. Account
        // for reported device latency on the audio clock when available.
        const { questionVersion, inputFrames } = event.data
        this.question = { version: questionVersion, frame: currentFrame + inputFrames }
        return
      }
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
    if (this.question && currentFrame >= this.question.frame) {
      // The port is FIFO. Even if the renderer stalls, previously captured
      // samples (including a partial chunk) precede this question marker.
      this.flush()
      this.port.postMessage(this.question.version)
      this.question = undefined
    }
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
