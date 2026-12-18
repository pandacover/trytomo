import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = (file: string) => readFileSync(new URL('../gui/' + file, import.meta.url), 'utf8')

test('only a physical hold and its accepted token authorize audio from the pill main frame', () => {
  const url = 'file:///gui/index.html'
  const outputs: object[] = []
  const commands: unknown[][] = []
  let check!: (...args: unknown[]) => boolean
  let request!: (...args: unknown[]) => void
  const contents = {
    getURL: () => url, mainFrame: {}, isDestroyed: () => false,
    send(...args: unknown[]) { commands.push(args) },
    session: {
      setPermissionCheckHandler(handler: typeof check) { check = handler },
      setPermissionRequestHandler(handler: typeof request) { request = handler }
    }
  }
  const mic = require('../gui/audio.cjs')(contents, (value: object) => outputs.push(value), url)
  const frame = { sender: contents, senderFrame: contents.mainFrame }
  const audio = { isMainFrame: true, requestingUrl: url, mediaType: 'audio', mediaTypes: ['audio'] }
  const allowed = () => check(contents, 'media', 'file://', audio)
  mic.command('start', 1)
  expect(commands).toEqual([])
  expect(outputs.pop()).toEqual({ action: 'drained', token: 1 })
  mic.edge('down')
  expect(allowed()).toBe(false)
  mic.command('start', 2)
  expect(allowed()).toBe(true)
  expect(check({}, 'media', 'file://', audio)).toBe(false)
  expect(check(contents, 'media', 'file://', { ...audio, isMainFrame: false })).toBe(false)
  expect(check(contents, 'media', 'file://', { ...audio, requestingUrl: 'file:///other.html' })).toBe(false)
  let granted!: boolean
  const answer = (ok: boolean) => { granted = ok }
  request(contents, 'media', answer, audio)
  expect(granted).toBe(true)
  request(contents, 'media', answer, { ...audio, mediaTypes: ['audio', 'video'] })
  expect(granted).toBe(false)
  const data = new Uint8Array([1, 2]).buffer
  mic.receive({ ...frame, sender: {} }, 2, data)
  mic.receive({ ...frame, senderFrame: {} }, 2, data)
  mic.receive(frame, 1, data)
  expect(outputs).toEqual([])
  mic.edge('up')
  mic.command('end', 2)
  expect(allowed()).toBe(false)
  expect(commands).toEqual([['capture', 'start', 2], ['capture', 'end', 2]])
  mic.receive(frame, 2, data)
  mic.receive(frame, 2, 'drained')
  mic.receive(frame, 2, data)
  expect(outputs).toEqual([{ action: 'pcm', token: 2, data: 'AQI=' }, { action: 'drained', token: 2 }])
  mic.edge('down')
  mic.command('start', 3)
  mic.edge('cancel')
  mic.receive(frame, 3, data)
  mic.receive(frame, 3, 'drained')
  expect(commands.at(-1)).toEqual(['capture', 'cancel', 3])
  expect(outputs).toHaveLength(2)
})

test('worklet sends signed little-endian 16 kHz frames, clips peaks and drains a partial frame', () => {
  const events: (ArrayBuffer | null)[] = []
  const port = {
    postMessage(data: ArrayBuffer | null) { events.push(data) },
    onmessage() {}
  }
  let processor!: { process(channels: Float32Array[][]): boolean }
  runInNewContext(source('audio-worklet.js'), {
    AudioWorkletProcessor: class { port = port },
    registerProcessor(_: string, Node: new () => typeof processor) { processor = new Node() }
  })
  for (let i = 0; i < 12; i++) processor.process([[new Float32Array(128)]])
  expect(events).toHaveLength(0)
  const last = new Float32Array(128)
  last.set([-2, -.5, 0, .5, 2], 64)
  processor.process([[last]])
  expect(events[0]?.byteLength).toBe(3200)
  port.onmessage()
  expect(events[1]?.byteLength).toBe(128)
  expect(Array.from(new Uint8Array(events[1]!, 0, 10))).toEqual([0, 128, 0, 192, 0, 0, 0, 64, 255, 127])
  expect(events[2]).toBeNull()
  expect(processor.process([[last]])).toBe(false)
})

test('no mic on load, late permission after release or startup failure releases its track', async () => {
  type Stream = { getTracks(): { stop(): void }[] }
  let grant = Promise.withResolvers<Stream>()
  let starts = 0
  let stops = 0
  let workletFailed = false
  const messages: unknown[][] = []
  let capture!: (event: object, command: string, token: number) => void
  const ipcRenderer = {
    on(name: string, handler: typeof capture) { if (name === 'capture') capture = handler },
    send(...args: unknown[]) { messages.push(args) }
  }
  runInNewContext(source('preload.cjs'), {
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld() {} } }),
    process: { argv: ['--pill'] }, window: { addEventListener() {} }, clearTimeout,
    navigator: { mediaDevices: { getUserMedia() { starts++; return grant.promise } } },
    AudioContext: class {
      audioWorklet = { async addModule() { if (workletFailed) throw new Error('private path') } }
      async resume() {}
      async close() {}
    }
  })
  expect(starts).toBe(0)
  capture({}, 'start', 1)
  capture({}, 'end', 1)
  expect(messages).toEqual([['audio', 1, 'drained']])
  grant.resolve({ getTracks: () => [{ stop() { stops++ } }] })
  await Bun.sleep(0)
  expect(stops).toBe(1)
  grant = Promise.withResolvers<Stream>()
  capture({}, 'start', 2)
  grant.reject(new Error('private device name'))
  await Bun.sleep(0)
  expect(messages).toEqual([['audio', 1, 'drained'], ['audio', 2, 'mic-error']])
  grant = Promise.withResolvers<Stream>()
  workletFailed = true
  capture({}, 'start', 3)
  await Bun.sleep(0)
  expect(messages.at(-1)).toEqual(['audio', 3, 'mic-error'])
  grant.resolve({ getTracks: () => [{ stop() { stops++ } }] })
  await Bun.sleep(0)
  expect(stops).toBe(2)
  expect(messages).toHaveLength(3)
})

test('prepares the worklet during mic startup and delivers onset to release before draining', async () => {
  const grant = Promise.withResolvers<{ getTracks(): { stop(): void }[] }>()
  const frames: Buffer[] = []
  const events: string[] = []
  let capture!: (event: object, command: string, token: number) => void
  const ipcRenderer = {
    on(name: string, handler: typeof capture) { if (name === 'capture') capture = handler },
    send(_: string, token: number, data: ArrayBuffer | string) {
      expect(token).toBe(7)
      if (typeof data === 'string') events.push(data)
      else {
        frames.push(Buffer.from(data))
        events.push('pcm')
      }
    }
  }

  // Dispatch queued audio asynchronously, including the last partial frame.
  let processor!: { process(inputs: Float32Array[][]): boolean }
  const port = {
    onmessage() {},
    postMessage(data: ArrayBuffer | null) {
      queueMicrotask(() => node.port.onmessage({ data }))
    }
  }
  const node = {
    disconnect() {},
    port: {
      close() {},
      postMessage() { port.onmessage() },
      onmessage(_event: { data: ArrayBuffer | null }) {}
    }
  }
  class Context {
    constructor(options: { sampleRate: number }) { expect(options.sampleRate).toBe(16000) }
    audioWorklet = {
      async addModule() {
        events.push('prepare')
        runInNewContext(source('audio-worklet.js'), {
          AudioWorkletProcessor: class { port = port },
          registerProcessor(_: string, Node: new () => typeof processor) { processor = new Node() }
        })
      }
    }
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect() { events.push('connect') } } }
  }
  runInNewContext(source('preload.cjs'), {
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld() {} } }),
    process: { argv: ['--pill'] }, window: { addEventListener() {} }, clearTimeout, setTimeout,
    navigator: { mediaDevices: { getUserMedia: () => grant.promise } },
    AudioContext: Context,
    AudioWorkletNode: class { constructor() { return node } }
  })
  expect(events).toEqual([])
  capture({}, 'start', 7)
  await Bun.sleep(0)
  expect(events).toEqual(['prepare'])
  grant.resolve({ getTracks: () => [{ stop() { events.push('stop') } }] })
  await Bun.sleep(0)
  expect(events).toEqual(['prepare', 'connect'])

  const expected = Buffer.alloc(13 * 128 * 2)
  for (let i = 0; i < 13; i++) {
    const samples = Float32Array.from({ length: 128 }, (_, j) => {
      const value = 128 * i + j - 1024
      expected.writeInt16LE(value, 2 * (128 * i + j))
      return value / 32768
    })
    processor.process([[samples]])
  }
  capture({}, 'end', 7)
  expect(events.at(-1)).toBe('stop')
  await Bun.sleep(0)
  expect(events).toEqual(['prepare', 'connect', 'stop', 'pcm', 'pcm', 'drained'])
  expect(Buffer.concat(frames)).toEqual(expected)
})
