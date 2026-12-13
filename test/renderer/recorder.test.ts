import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'

interface Recording {
  stop(): Promise<{ data: ArrayBuffer; mime: string }>
  cancel(): void
}
// By a path in a variable: the module is the renderer's (browser types), not this project's.
const recorderModule = '../../src/renderer/src/lib/recorder'
let startRecording: () => Promise<Recording>
beforeAll(async () => {
  ;({ startRecording } = await import(recorderModule))
})

const g = globalThis as unknown as Record<string, unknown>

let failOn: 'construct' | 'start' | null = null
let recorder: FakeRecorder
let tracksStopped = 0

class FakeRecorder {
  static isTypeSupported = () => false
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = ''
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor() {
    if (failOn === 'construct') throw new Error('NotSupportedError')
    recorder = this
  }
  start() {
    if (failOn === 'start') throw new Error('InvalidStateError')
    this.state = 'recording'
  }
  /** As the browser's: stopping a recorder that isn't recording throws. */
  stop() {
    if (this.state === 'inactive') throw new Error('InvalidStateError')
    this.state = 'inactive'
    queueMicrotask(() => this.onstop?.())
  }
  hears(text: string) {
    this.ondataavailable?.({ data: new Blob([text]) })
  }
  /** The microphone went away: the recorder stops by itself. */
  endsByItself() {
    this.state = 'inactive'
    this.onstop?.()
  }
}

const saved = { MediaRecorder: g.MediaRecorder, mediaDevices: Object.getOwnPropertyDescriptor(navigator, 'mediaDevices') }

beforeEach(() => {
  failOn = null
  tracksStopped = 0
  g.MediaRecorder = FakeRecorder
  const stream = { getTracks: () => [{ stop: () => void tracksStopped++ }] }
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => stream } })
})

afterEach(() => {
  g.MediaRecorder = saved.MediaRecorder
  if (saved.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', saved.mediaDevices)
  else delete (navigator as unknown as Record<string, unknown>).mediaDevices
})

const text = (data: ArrayBuffer) => new TextDecoder().decode(data)


describe('recording for push-to-talk', () => {
  test('stopping hands over what was recorded, and lets go of the microphone', async () => {
    const rec = await startRecording()
    recorder.hears('one ')
    recorder.hears('two')
    const { data, mime } = await rec.stop()
    expect(text(data)).toBe('one two')
    expect(mime).toStartWith('audio/webm')
    expect(tracksStopped).toBe(1)
  })

  test("a recorder that can't be made, or can't start, doesn't leave the microphone on", async () => {
    for (const step of ['construct', 'start'] as const) {
      failOn = step
      tracksStopped = 0
      await expect(startRecording()).rejects.toThrow()
      expect(tracksStopped).toBe(1)
    }
  })

  test('a recorder that stopped by itself still hands over what it recorded', async () => {
    const rec = await startRecording()
    recorder.hears('half a sentence')
    recorder.endsByItself()
    const { data } = await rec.stop()
    expect(text(data)).toBe('half a sentence')
    expect(tracksStopped).toBe(1)
  })

  test('cancelling lets go of the microphone, also after the recorder stopped by itself', async () => {
    const live = await startRecording()
    live.cancel()
    await Promise.resolve()
    expect(tracksStopped).toBe(1)

    tracksStopped = 0
    const gone = await startRecording()
    recorder.endsByItself()
    gone.cancel()
    expect(tracksStopped).toBe(1)
  })
})
