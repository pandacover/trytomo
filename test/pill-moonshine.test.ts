import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { parsePillArgs, voiceBackend } from '../src/main/pill/cli'
import { checkMoonshine, moonshine } from '../src/main/pill/moonshine'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-moonshine-')

// Exercise real child pipes without installing Python, opening a microphone or
// connecting to any provider. Simulate a worker that exits on malformed input.
function worker(body: string, timeoutMs?: number, apps?: string[], earlyLaunch = false) {
  return moonshine(['Café'], { timeoutMs, apps, earlyLaunch, command: [process.execPath, '--no-env-file', '-e', `
    import { createInterface } from 'node:readline'
    const send = event => console.log(JSON.stringify(event))
    let config
    createInterface({input: process.stdin}).on('line', line => {
      const msg = JSON.parse(line)
      if (!config) {
        config = msg
        if (JSON.stringify(config.keyterms) !== '["Café"]' || process.argv.includes('Café')) process.exit(2)
        send({ready:true})
        return
      }
      ${body}
    })`] })
}

test('ElevenLabs stays the default and a typo cannot select a cloud backend', () => {
  expect(voiceBackend()).toBe('elevenlabs')
  expect(voiceBackend('elevenlabs')).toBe('elevenlabs')
  expect(voiceBackend('moonshine')).toBe('moonshine')
  expect(() => voiceBackend('moonshne')).toThrow('--voice-backend')
})

test('an absent local installation fails readiness without reading a cloud key or retrying', async () => {
  const home = tempDir()
  const result = Bun.spawn([process.execPath, '--no-env-file', '-e', `
    import { recognizer } from './src/main/pill/cli'
    import { checkMoonshine } from './src/main/pill/moonshine'
    const local = recognizer('moonshine', [], () => { throw Error('unexpected key access') })
    console.log(await checkMoonshine(local))
  `], { cwd: join(import.meta.dir, '..'), env: { ...process.env, HOME: home, USERPROFILE: home }, stdout: 'pipe' })
  expect(await result.exited).toBe(0)
  expect(await new Response(result.stdout).text()).toContain('scripts/moonshine/setup.py')
})

test('readiness requires model load and a short hold delivers the tail before the only final', async () => {
  const recognize = worker(`
    if (config.continuous) process.exit(3)
    if (msg.audio) {
      config.frames = [...(config.frames ?? []), msg.audio]
      send({ack:true})
    } else if (msg.end) {
      send({final:config.frames.join(',')})
      send({final:'duplicate'})
    }
  `)
  expect(await checkMoonshine(recognize)).toBeUndefined()
  const done = Promise.withResolvers<void>()
  const events: string[] = []
  const stream = recognize((kind, text) => {
    events.push(kind, text)
    done.resolve()
  }, false, () => events.push('ready'))
  stream.audio(Uint8Array.of(0, 1, 2, 3))
  stream.audio(Uint8Array.of(4, 5))
  stream.end()
  stream.end()
  stream.audio(Uint8Array.of(6, 7))
  await done.promise
  expect(events).toEqual(['ready', 'final', 'AAECAw==,BAU='])
})

test('hands-free delivers distinct turns and cancellation discards events already in the pipe', async () => {
  const recognize = worker(`
    if (!config.continuous) process.exit(3)
    send({final:msg.audio})
    send({ack:true})
  `)
  const done = Promise.withResolvers<void>()
  const events: string[] = []
  const stream = recognize((kind, text) => {
    events.push(kind, text)
    if (events.length === 4 || kind === 'error') {
      stream.cancel()
      done.resolve()
    }
  }, true)
  for (const n of [0, 1, 2]) stream.audio(Uint8Array.of(n, n))
  await done.promise
  expect(events).toEqual(['final', 'AAA=', 'final', 'AQE='])
})

test('indexed hands-free prefixes reject stale guesses and preserve the empty final boundary', async () => {
  const recognize = worker(`
    if (!config.earlyLaunch) process.exit(2)
    send({partial:'Open Figma and'})
    config.count = (config.count || 0) + 1
    if (config.count === 2) send({final:''})
    send({ack:true})
  `, undefined, ['Figma'], true)
  const done = Promise.withResolvers<void>()
  const events: string[] = []
  const stream = recognize((kind, text) => {
    events.push(kind, text)
    if (kind !== 'partial') {
      stream.cancel()
      done.resolve()
    }
  }, true)
  // Simulate a 400 ms queue during worker startup. Only the first guess is stale.
  for (let i = 0; i < 4; i++) stream.audio(Buffer.alloc(3200))
  await done.promise
  expect(events).toEqual(['partial', '', 'partial', 'Open Figma and', 'final', ''])
})

test('unexpected partials fail closed for holds, ordinary listening and missing indexes', async () => {
  for (const [continuous, earlyLaunch, apps] of [
    [false, true, ['Figma']], [true, false, ['Figma']], [true, true, []]
  ] as const) {
    const recognize = worker(`
      if (config.earlyLaunch) send({final:'unexpected'})
      send({partial:'Open Figma and'})
      send({ack:true})
    `, undefined, [...apps], earlyLaunch)
    const done = Promise.withResolvers<string>()
    const stream = recognize(kind => done.resolve(kind), continuous)
    stream.audio(Buffer.alloc(3200))
    expect(await done.promise).toBe('error')
    stream.cancel()
  }
})

test('early finals, malformed replies, process loss and a stalled worker fail closed', async () => {
  for (const body of [
    "send({final:'private'})", "console.log('private')", "process.exit(3)", ''
  ]) {
    const done = Promise.withResolvers<[string, string]>()
    const stream = worker(body, 500)((kind, text) => done.resolve([kind, text]))
    stream.audio(Uint8Array.of(1, 2))
    const [kind, message] = await done.promise
    expect(kind).toBe('error')
    expect(message).not.toContain('private')
  }
})

test('an unresponsive process cannot queue unbounded microphone audio', () => {
  const events: string[] = []
  const stream = worker('')((kind) => events.push(kind), true)
  for (let i = 0; i < 105; i++) stream.audio(Buffer.alloc(3200))
  stream.end()
  expect(events).toEqual(['error'])
})

test('app names travel in the local pipe separately from ordinary keyterms', async () => {
  const done = Promise.withResolvers<string>()
  const apps = ['Excalidraw', 'Editor Plus']
  const stream = worker(`
    if (config.apps.some(app => process.argv.includes(app))) process.exit(3)
    if (msg.audio) send({ack:true})
    if (msg.end) send({final:JSON.stringify(config.apps)})
  `, undefined, apps)((_, text) => done.resolve(text))
  stream.audio(Uint8Array.of(0, 1))
  stream.end()
  expect(await done.promise).toBe(JSON.stringify(apps))
})

test('Moonshine indexes apps by default without enabling voice, input or early launch', () => {
  const local = ['--voice-backend', 'moonshine']
  const look = parsePillArgs([...local, '--look'])!
  expect(look).toMatchObject({ indexApps: true, early: false })
  expect(look.values.allow).toBeFalsy()
  expect(look.values.voice).toBeFalsy()
  const allow = (...args: string[]) => parsePillArgs([...local, '--allow', ...args])
  expect(allow()).toMatchObject({ indexApps: true, early: false })
  expect(allow('--index-apps')).toMatchObject({ indexApps: true, early: false })
  expect(allow('--early-launch')).toMatchObject({ indexApps: true, early: true })
  expect(allow('--no-index-apps')).toMatchObject({ indexApps: false, early: false })
  expect(() => allow('--no-index-apps', '--index-apps')).toThrow('--no-index-apps')
  expect(() => allow('--early-launch', '--no-index-apps')).toThrow('--no-index-apps')
  expect(parsePillArgs(['--allow'])).toMatchObject({ backend: 'elevenlabs', indexApps: false, early: false })
})

test('indexing cannot be enabled for a cloud backend', async () => {
  const child = Bun.spawn([process.execPath, '--no-env-file', 'src/main/pill/cli.ts', '--index-apps'], {
    cwd: join(import.meta.dir, '..'), stderr: 'pipe', stdout: 'ignore'
  })
  expect(await child.exited).toBe(1)
  expect(await new Response(child.stderr).text()).toContain('--index-apps requires --voice-backend moonshine')
})

test('early launch requires explicit input access and the local recognizer', async () => {
  for (const args of [['--look', '--voice-backend', 'moonshine'], ['--allow']]) {
    const child = Bun.spawn([process.execPath, '--no-env-file', 'src/main/pill/cli.ts', '--early-launch', ...args], {
      cwd: join(import.meta.dir, '..'), stderr: 'pipe', stdout: 'ignore'
    })
    expect(await child.exited).toBe(1)
    expect(await new Response(child.stderr).text()).toContain('--early-launch requires --allow and --voice-backend moonshine')
  }
})
