import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { createDiagnostics, type Diagnostics } from '../src/main/computer/diagnostics'
import type { AppTarget } from '../src/main/pill/apps'
import { Pill, type PillState } from '../src/main/pill/controller'
import { call, fakeApi, text, type Responder } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-direct-launch-')
const board: AppTarget = { name: 'Excalidraw', id: 'synthetic-board-id', platform: 'win32' }
const sheet: AppTarget = { name: 'Excel', id: 'synthetic-sheet-id', platform: 'win32' }
const compound = 'Open Excalidraw and draw a cat for me.'

async function until(condition: () => boolean) {
  for (let i = 0; i < 500 && !condition(); i++) await Bun.sleep(2)
  expect(condition()).toBe(true)
}

// Only the controller, task and query loop are real. No OS or speech provider
// is available here, even if the controller takes the wrong branch.
function fixture(options: {
  input?: boolean
  early?: boolean
  targets?: readonly AppTarget[]
  launch?: (signal: AbortSignal) => Promise<void>
  replies?: Responder[]
  diagnostics?: Diagnostics
} = {}) {
  const api = fakeApi(...(options.replies ?? [text('Model reply')]))
  const events: string[] = []
  const launches: AppTarget[] = []
  const gates = { check: async () => true, confirm: true }
  let token = 0
  let state!: PillState
  const pill = new Pill({
    backend: 'moonshine', shortcut: 'F8', diagnostics: options.diagnostics,
    apps: {
      targets: options.targets ?? [board, sheet],
      early: options.early,
      async launch(target, signal) {
        events.push('launch')
        launches.push(target)
        await options.launch?.(signal)
      }
    },
    request: () => ({
      auth: { kind: 'apiKey', key: 'fake' }, fetch: api.fetch, sessionsDir: tempDir(),
      permissions: { input: options.input ?? true, screenshots: true },
      signal: new AbortController().signal, checkTarget: () => true,
      open: async () => {
        events.push('desktop')
        return {
          platform: 'windows',
          async perform() { return { width: 2, height: 2, mimeType: 'image/png', data: 'YWJj' } },
          async close() {}
        }
      }
    }),
    display(view) { state = view },
    audio(_, id) { token = id },
    async window(command) {
      events.push(command)
      if (command === 'check') return gates.check()
      if (command === 'confirm') return gates.confirm
      return true
    }
  })
  pill.render()
  const speech = (kind: 'partial' | 'final', value: string) =>
    pill.speech(token, kind, value, undefined, undefined, state.questionVersion ?? 0)
  return {
    pill, launches, events, gates, requests: api.requests,
    get state() { return state },
    listen() { pill.reviewVoice(false); pill.listen(); expect(state.handsFree).toBe(true) },
    partial(value: string) { speech('partial', value) },
    linkedPartials() {
      speech('partial', 'Open Excalidraw and draw')
      speech('partial', 'Open Excalidraw and draw a')
    },
    final(value: string) { speech('final', value) },
    async settle() { await Bun.sleep(0); await until(() => !state.busy && state.phase !== 'finishing') }
  }
}

test('a committed launch requires a foreground check and skips desktop tools and inference', async () => {
  const f = fixture()
  f.listen()
  f.final('Open Excalidraw.')
  await f.settle()
  expect(f.launches).toEqual([board])
  // The OS adapter admits only the original target from its current snapshot.
  expect(f.launches[0]).toBe(board)
  expect(f.events.indexOf('check')).toBeGreaterThanOrEqual(0)
  expect(f.events.indexOf('check')).toBeLessThan(f.events.indexOf('launch'))
  expect(f.events).not.toContain('desktop')
  expect(f.requests).toHaveLength(0)
  expect(f.state.handsFree).toBe(true)
  f.final('Launch Excel')
  await f.settle()
  expect(f.launches).toEqual([board, sheet])
  expect(f.requests).toHaveLength(0)
  await f.pill.close()
})

test('typed and reviewed commands dispatch once, using the accepted edit only', async () => {
  for (const voice of [false, true]) {
    const f = fixture()
    f.pill.begin(voice)
    if (voice) {
      f.pill.release()
      f.final('Open Excel')
      f.pill.keysClear()
    }
    await until(() => f.state.editing)
    expect(f.launches).toHaveLength(0)
    f.pill.submit('Start Excalidraw')
    f.pill.submit('Start Excalidraw')
    await f.settle()
    expect(f.events).toContain(voice ? 'confirm' : 'check')
    expect(f.launches).toEqual([board])
    expect(f.requests).toHaveLength(0)
    await f.pill.close()
  }
})

test('a reviewed voice command cannot launch into a changed foreground', async () => {
  const f = fixture()
  f.pill.begin(true)
  f.pill.release()
  f.final('Open Excel')
  f.pill.keysClear()
  await until(() => f.state.editing)
  f.gates.confirm = false
  f.pill.submit('Open Excel')
  await f.settle()
  expect(f.state.error).toContain('target')
  expect(f.launches).toHaveLength(0)
  expect(f.requests).toHaveLength(0)
  await f.pill.close()
})

test('content diagnostics save only accepted voice commands for local launches and task submissions', async () => {
  const diagnostics = await createDiagnostics('windows', tempDir(), { captureContent: true })
  const f = fixture({ diagnostics })
  expect(f.state.captureContent).toBeTrue()
  f.pill.begin(true)
  f.pill.release()
  f.final('unreviewed draft')
  f.pill.keysClear()
  await until(() => f.state.editing)
  f.pill.submit('Open Excel')
  await f.settle()
  f.listen()
  f.final('Open Excalidraw')
  await f.settle()
  f.pill.pause()
  f.pill.begin(true)
  f.pill.release()
  f.final('Draw a triangle')
  f.pill.keysClear()
  await f.settle()
  await f.pill.close()
  await diagnostics.flush()
  const raw = await Bun.file(join(diagnostics.directory, 'events.jsonl')).text()
  expect(raw).not.toMatch(/unreviewed draft|synthetic-board-id|synthetic-sheet-id/)
  const submitted = raw.trim().split('\n').map(line => JSON.parse(line)).filter(r => r.event.endsWith('.submit'))
  expect(submitted.map(r => [r.event, r.kind, r.text])).toEqual([
    ['entry.submit', 'launch', 'Open Excel'],
    ['listen.submit', 'instruction', 'Open Excalidraw'],
    ['entry.submit', 'guidance', 'Draw a triangle']
  ])
  expect(submitted[0]).toMatchObject({ source: 'voice', edited: true })
})

test('compound command launches before handing off the rest once, without leaking IDs or the inventory', async () => {
  const f = fixture({ targets: [board, { ...sheet, name: 'Private Utility' }] })
  f.listen()
  f.linkedPartials()
  await f.settle()
  expect(f.launches).toHaveLength(0)
  f.final(compound)
  await f.settle()
  expect(f.launches).toEqual([board])
  expect(f.events.indexOf('launch')).toBeLessThan(f.events.indexOf('desktop'))
  expect(f.requests).toHaveLength(1)
  const input = JSON.stringify(f.requests[0]!.body.input)
  expect(input).toContain('Excalidraw')
  expect(input).toContain('draw a cat for me')
  expect(input).toContain('open_app')
  expect(input).toContain('Do not launch it again')
  expect(input).not.toMatch(/synthetic-board-id|synthetic-sheet-id|Private Utility/)
  await f.pill.close()
})

test('a stable linked command can launch during speech, and repeated partials and the final reuse it', async () => {
  const f = fixture({ early: true })
  f.listen()
  f.partial('Open Excalidraw')
  f.partial('Open Excalidraw')
  await Bun.sleep(0)
  expect(f.launches).toHaveLength(0)
  f.linkedPartials()
  await until(() => f.launches.length === 1)
  expect(f.state.transcript).toBe('')
  expect(f.requests).toHaveLength(0)
  f.partial(compound)
  f.final(compound)
  await f.settle()
  expect(f.launches).toEqual([board])
  expect(f.requests).toHaveLength(1)
  expect(JSON.stringify(f.requests[0]!.body.input)).toContain('draw a cat for me')
  await f.pill.close()
})

test('different destinations and empty finals break prefix agreement', async () => {
  const f = fixture({ early: true })
  f.listen()
  f.partial('Open Excel and draw')
  f.partial('Open Excalidraw and draw')
  f.final('')
  f.partial('Open Excalidraw and draw a')
  await Bun.sleep(0)
  expect(f.launches).toHaveLength(0)
  expect(f.requests).toHaveLength(0)
  await f.pill.close()
})

test('a later correction cannot dispatch a second app from the same voice turn', async () => {
  const f = fixture({ early: true })
  f.listen()
  f.linkedPartials()
  await until(() => f.launches.length === 1)
  f.partial('Open Excel and show')
  f.partial('Open Excel and show a')
  f.final('Open Excel and show a chart.')
  await f.settle()
  expect(f.launches).toEqual([board])
  expect(f.state.error).not.toBe('')
  expect(f.requests).toHaveLength(0)
  await f.pill.close()
})

test('losing the listening session while checking focus invalidates a pending launch', async () => {
  for (const reason of ['pause', 'mouse', 'stop', 'end', 'cancel', 'stale'] as const) {
    const f = fixture()
    const gate = Promise.withResolvers<boolean>()
    f.gates.check = () => gate.promise
    f.listen()
    f.final('Open Excalidraw')
    await until(() => f.events.includes('check'))
    if (reason === 'pause') f.pill.pause()
    if (reason === 'mouse') f.pill.pause('mouse')
    if (reason === 'stop') f.pill.stop()
    if (reason === 'end') f.pill.endListening()
    if (reason === 'cancel') f.pill.cancel()
    gate.resolve(reason !== 'stale')
    await f.settle()
    expect(f.launches).toHaveLength(0)
    expect(f.requests).toHaveLength(0)
    await f.pill.close()
  }
})

test('a changed partial during the foreground check suppresses the obsolete early launch', async () => {
  const f = fixture({ early: true })
  const gate = Promise.withResolvers<boolean>()
  f.gates.check = () => gate.promise
  f.listen()
  f.linkedPartials()
  await until(() => f.events.includes('check'))
  f.partial('Open Excalidraw and draw a cat, actually wait')
  gate.resolve(true)
  await Bun.sleep(0)
  expect(f.launches).toHaveLength(0)
  await f.pill.close()
})

test('an empty final invalidates an outstanding early check, even if the next turn sounds similar', async () => {
  const f = fixture({ early: true })
  const gate = Promise.withResolvers<boolean>()
  f.gates.check = () => gate.promise
  f.listen()
  f.linkedPartials()
  await until(() => f.events.includes('check'))
  f.final('')
  f.partial('Open Excalidraw and draw a square')
  gate.resolve(true)
  await Bun.sleep(0)
  expect(f.launches).toHaveLength(0)
  await f.pill.close()
})

test('local launch diagnostics track dispatch outcomes without storing names, IDs or commands', async () => {
  const diagnostics = await createDiagnostics('windows', tempDir())
  const f = fixture({ diagnostics, early: true })
  f.listen()
  f.final('Launch Excel')
  await f.settle()
  f.linkedPartials()
  await until(() => f.launches.length === 2)
  f.final('Open Excel and show a chart')
  await f.settle()
  await f.pill.close()
  await diagnostics.flush()
  const raw = await Bun.file(join(diagnostics.directory, 'events.jsonl')).text()
  expect(raw).not.toMatch(/Excel|Excalidraw|chart|synthetic-board-id|synthetic-sheet-id/i)
  const rows = raw.trim().split('\n').map(line => JSON.parse(line)).filter(r => r.event === 'app.launch')
  expect(rows.map(r => [r.phase, r.outcome, r.voiceTurn])).toEqual([
    ['final', 'dispatched', 1], ['final', 'sent', 1],
    ['early', 'dispatched', 2], ['early', 'sent', 2], ['early', 'mismatch', 2]
  ])
})

test('launch failure never retries through the model or exposes private OS errors', async () => {
  const f = fixture({ launch: async () => { throw new Error('private executable path') } })
  f.listen()
  f.final(compound)
  await f.settle()
  expect(f.launches).toEqual([board])
  expect(f.requests).toHaveLength(0)
  expect(f.state.error).not.toBe('')
  expect(f.state.error).not.toContain('private executable path')
  await f.pill.close()
})

test('read-only, ambiguous, unknown and non-command inputs never use the native launch port', async () => {
  for (const [input, options] of [
    ['Open Excalidraw', { input: false }],
    ['Open Excalidraw', { targets: [board, { ...board, id: 'other-board-id' }] }],
    ['Open Excel and Music', { targets: [sheet, { ...board, name: 'Excel and Music' }] }],
    ['Open Excalibur', {}],
    ['Open Excel?', {}],
    ['Do not open Excalidraw', {}],
    ['Type "Open Excalidraw"', {}],
    ['Open Excalidraw in Chrome', {}],
    ['Open Excalidraw and draw something if I confirm', {}],
    ['Open Excalidraw and draw a cat, actually open Excel instead', {}]
  ] as const) {
    const f = fixture({ ...options, early: true })
    f.listen()
    f.partial(input)
    f.partial(input)
    f.final(input)
    await f.settle()
    expect(f.launches).toHaveLength(0)
    expect(f.requests).toHaveLength(1)
    await f.pill.close()
  }
})

test('an app name in a clarification answer belongs to the existing question', async () => {
  const f = fixture({ early: true, replies: [
    call('mcp__task__ask_user', { question: 'What label should I use?' }), text('Recorded')
  ] })
  f.listen()
  f.final('Label the shape.')
  await f.settle()
  expect(f.state.question).toBe('What label should I use?')
  f.linkedPartials()
  f.final('Open Excalidraw')
  await f.settle()
  expect(f.launches).toHaveLength(0)
  expect(f.requests).toHaveLength(2)
  expect(f.pill.snapshot?.instructions.at(-1)?.kind).toBe('answer')
  await f.pill.close()
})

test('a final racing an in-flight launch waits for the dispatch receipt before the follow-up', async () => {
  const receipt = Promise.withResolvers<void>()
  const f = fixture({ early: true, launch: () => receipt.promise })
  f.listen()
  f.linkedPartials()
  await until(() => f.launches.length === 1)
  f.final(compound)
  await Bun.sleep(0)
  expect(f.requests).toHaveLength(0)
  expect(f.events).not.toContain('desktop')
  receipt.resolve()
  await f.settle()
  expect(f.launches).toEqual([board])
  expect(f.requests).toHaveLength(1)
  await f.pill.close()
})

test('pause aborts the pending request and a late launch receipt never starts the follow-up', async () => {
  const receipt = Promise.withResolvers<void>()
  let signal!: AbortSignal
  const f = fixture({ launch: async dispatch => { signal = dispatch; await receipt.promise } })
  f.listen()
  f.final(compound)
  await until(() => f.launches.length === 1)
  f.pill.pause()
  receipt.resolve()
  await f.settle()
  expect(signal.aborted).toBe(true)
  expect(f.requests).toHaveLength(0)
  expect(f.events).not.toContain('desktop')
  await f.pill.close()
})

test('an active attempt receives app commands as guidance without independent native input', async () => {
  const pending = Promise.withResolvers<Response>()
  const f = fixture({ early: true, replies: [() => pending.promise, text('Done')] })
  f.listen()
  f.final('Check the active window.')
  await until(() => f.requests.length === 1)
  f.linkedPartials()
  f.final(compound)
  pending.resolve(text('Superseded'))
  await f.settle()
  expect(f.launches).toHaveLength(0)
  expect(f.requests).toHaveLength(2)
  expect(f.pill.snapshot?.instructions.at(-1)).toMatchObject({ kind: 'guidance', text: compound })
  await f.pill.close()
})

test('a split follow-up retains the first local receipt without asking the model to launch again', async () => {
  const f = fixture()
  f.listen()
  f.final('Open Excalidraw')
  await f.settle()
  expect(f.requests).toHaveLength(0)
  expect(f.pill.snapshot?.progress).toMatchObject([{ kind: 'open_app', outcome: 'sent' }])
  f.final('Now draw a cat for me.')
  await f.settle()
  expect(f.launches).toEqual([board])
  expect(f.requests).toHaveLength(1)
  const prompt = JSON.stringify(f.requests[0]!.body.input)
  expect(prompt).toContain('Open Excalidraw')
  expect(prompt).toContain('draw a cat for me')
  expect(prompt).toContain('Do not launch it again')
  await f.pill.close()
})

test('an incomplete command, a changed target or a control breaks early agreement', async () => {
  for (const change of ['', 'Open Excel and draw', 'Open Excalidraw and draw, no, wait']) {
    const f = fixture({ early: true })
    f.listen()
    f.partial('Open Excalidraw and draw')
    f.partial(change)
    f.partial('Open Excalidraw and draw a cat')
    f.final('Open Excalidraw and')
    await f.settle()
    expect(f.launches).toHaveLength(0)
    await f.pill.close()
  }
})

test('failure to recheck the new foreground blocks the remaining instruction', async () => {
  const f = fixture()
  let checks = 0
  f.gates.check = async () => ++checks === 1
  f.listen()
  f.final(compound)
  await f.settle()
  expect(f.launches).toEqual([board])
  expect(f.state.error).not.toBe('')
  expect(f.requests).toHaveLength(0)
  await f.pill.close()
})
