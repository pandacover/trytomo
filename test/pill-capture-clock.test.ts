import { expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = (name: string) => readFileSync(new URL('../gui/' + name, import.meta.url), 'utf8')

// A real worklet, isolated preload and main-process microphone with a synthetic
// 16 kHz input. Hold the worklet's outbound queue across presentation changes.
async function capture(latency?: number) {
  const frames: { data: string, questionVersion: number }[] = []
  const renderer = Object.assign(new EventEmitter(), {
    send(_: string, ...args: unknown[]) {
      mic.receive({ sender: contents, senderFrame: contents.mainFrame }, ...args)
    }
  })
  const contents = {
    mainFrame: {}, isDestroyed: () => false,
    session: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} },
    send(channel: string, ...args: unknown[]) { renderer.emit(channel, {}, ...args) }
  }
  const mic = require('../gui/audio.cjs')(contents, (frame: typeof frames[number]) => frames.push(frame), '')
  const queue: unknown[] = []
  const port = {
    postMessage(data: unknown) { queue.push(data) },
    onmessage(_event: { data: unknown }) {}
  }
  const node = {
    disconnect() {},
    port: {
      close() {},
      postMessage(data: unknown) { port.onmessage({ data }) },
      onmessage(_event: { data: unknown }) {}
    }
  }
  let processor!: { process(inputs: Float32Array[][]): void }
  const clock = {
    currentFrame: 0, ArrayBuffer, DataView,
    AudioWorkletProcessor: class { port = port },
    registerProcessor(_: string, Microphone: new () => typeof processor) { processor = new Microphone() }
  }
  runInNewContext(source('audio-worklet.js'), clock)
  const track = { stop() {}, getSettings: () => ({ latency }) }
  runInNewContext(source('preload.cjs'), {
    require: () => ({ ipcRenderer: renderer, contextBridge: { exposeInMainWorld() {} } }),
    process: { argv: ['--pill'] }, window: { addEventListener() {} }, clearTimeout,
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } },
    AudioContext: class {
      sampleRate = 16000
      audioWorklet = { async addModule() {} }
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {} } }
    },
    AudioWorkletNode: class { constructor() { return node } }
  })
  mic.edge('listen')
  mic.command('listen', 7)
  await Bun.sleep(0)
  return {
    frames,
    show(version: number) { renderer.emit('question-version', {}, version) },
    record(blocks: number) {
      for (let i = 0; i < blocks; i++) {
        processor.process([[Float32Array.from({ length: 128 }, (_, j) => (clock.currentFrame + j) / 32768)]])
        clock.currentFrame += 128
      }
    },
    deliver() { while (queue.length) node.port.onmessage({ data: queue.shift() }) },
    pause() { mic.edge('pause') }
  }
}

test('delayed PCM retains its question even across a partial frame, device latency and replacement', async () => {
  const mic = await capture(0.016) // two 128-sample blocks of queued input
  mic.record(13)
  mic.show(5)
  mic.record(15)
  mic.show(0)
  mic.record(1)
  mic.show(8)
  mic.record(15)
  expect(mic.frames).toEqual([])
  mic.deliver()
  const received = mic.frames.map(frame => Buffer.from(frame.data, 'base64'))
  expect(mic.frames.map((frame, i) => [frame.questionVersion, received[i]!.length / 2])).toEqual([
    [0, 1600], [0, 320], [5, 1600], [5, 64], [0, 384], [8, 1600]
  ])
  const expected = Buffer.alloc((44 * 128 - 64) * 2)
  for (let i = 0; i < expected.length / 2; i++) expected.writeInt16LE(i, i * 2)
  expect(Buffer.concat(received)).toEqual(expected)
})

test('without reported latency, the next worklet block marks presentation and pause cancels delayed audio', async () => {
  const mic = await capture()
  mic.record(1)
  mic.show(2)
  mic.record(13)
  mic.deliver()
  expect(mic.frames.map(frame => frame.questionVersion)).toEqual([0, 2])
  mic.record(13)
  mic.pause()
  mic.deliver()
  expect(mic.frames).toHaveLength(2)
})
