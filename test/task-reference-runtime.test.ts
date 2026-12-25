import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Action, DesktopPlatform } from '../src/main/computer/desktop'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask, type ComputerTaskRequest } from '../src/main/computer/run'
import { call, fakeApi, text, type Req, type Responder } from './fakeResponses'
import { useTempDirs } from './kit'
import { screen as rendered } from './visual-screen'

const { tempDir } = useTempDirs('tomo-reference-')
const strokes = (...lines: number[][][]) => call('mcp__computer__computer', { batch: { strokes: lines } })
const click = (x: number) => call('mcp__computer__computer', { batch: { actions: [{ kind: 'click', x, y: 10 }] } })
const clarify = () => call('mcp__task__ask_user', { question: 'Which lines should I remove?' })
const image = (name: string) => Buffer.from('canvas-' + name).toString('base64')
const options = { desktopMode: 'minimal', concurrent: true, continuousObservation: true } as const

function images({ body }: Req) {
  return [...JSON.stringify(body.input).matchAll(/data:image\/jpeg;base64,([^"]+)/g)].map(m => m[1])
}

function canvas(platform: DesktopPlatform, ...script: Responder[]) {
  const task = createComputerTask('Add a short line.', options)
  const api = fakeApi(...script)
  const inputs: Action[] = []
  const screen = { width: 320, name: 'blank', inScope: true, onInput(_takeover: () => void) {} }
  const request: ComputerTaskRequest = {
    auth: { kind: 'apiKey', key: 'fixture' }, sessionsDir: '', fetch: api.fetch,
    signal: new AbortController().signal, permissions: { screenshots: true, input: true },
    checkTarget: () => screen.inScope,
    open: async takeover => ({
      platform, async close() {}, async preflightStrokes() {},
      async verify() {
        return { verified: true, outcome: 'confirmed', reason: 'matched', sameWindow: true,
          hasKeyboardFocus: true, password: false, enabled: true }
      },
      async perform(action) {
        if (action.kind === 'look_at_screen')
          return { width: screen.width, height: 200, mimeType: 'image/jpeg', data: image(screen.name) }
        inputs.push(action)
        screen.name = 'after-input-' + inputs.length
        screen.onInput(takeover)
      }
    })
  }
  return { task, request, screen, inputs, requests: api.requests }
}

for (const platform of ['windows', 'macos'] as const) {
  test(platform + ' clarification recalls the pre-overdraw view after tool changes and an interrupted tail', async () => {
    const { task, request, screen, inputs, requests } = canvas(platform,
      strokes([[40, 60], [75, 60]]), text('Short line drawn.'),
      click(15), strokes(...[60, 70, 80, 90].map(y => [[40, y], [130, y]])),
      click(25), click(35), strokes([[190, 135], [240, 170]], [[190, 145], [240, 180]]),
      clarify(), text('I can compare the two views.'))
    await task.start(request)
    task.guide('Make the lines longer and add a tail.')
    screen.onInput = () => {
      if (inputs.length === 9) task.enqueue('Remove the old marks too.')
    }
    const waiting = await task.resume(request)
    expect(inputs).toHaveLength(9) // The queued second tail stroke was revoked.
    expect(waiting.status).toBe('waiting')
    const before = image('after-input-2') // After tool selection, before drawing the longer lines.
    const correction = images(requests.at(-1)!)
    expect(correction.slice(-2)).toEqual([before, image('after-input-9')])
    expect(correction.filter(data => data === before)).toHaveLength(1)
    task.answer(waiting.question!, 'Only the original short line.')
    screen.name = 'manual-edit'
    const resumed = await task.resume(request)
    expect(resumed.status).toBe('returned')
    const decision = requests.at(-1)!
    expect(images(decision)).toEqual([before, image('manual-edit')])
    const prompt = JSON.stringify(decision.body.input)
    expect(prompt).toMatch(/Historical pre-edit reference.*Current screenshot/i)
    expect(prompt).toContain('Only the original short line.')
    expect(prompt).not.toContain('[[40,60],[130,60]]')
    expect(JSON.stringify(resumed)).not.toContain(before)
    expect(JSON.stringify(resumed)).not.toContain(image('manual-edit'))
  })
}

for (const interruption of ['paused', 'takeover'] as const) {
  test(interruption + ' tasks withhold queued strokes and need a fresh view on explicit Resume', async () => {
    const { task, request, screen, inputs, requests } = canvas('macos',
      strokes([[40, 60], [110, 60]], [[40, 70], [110, 70]]), text('Checking your edits.'))
    screen.onInput = takeover => interruption === 'paused' ? task.pause() : takeover()
    expect((await task.start(request)).status).toBe(interruption)
    expect(requests).toHaveLength(1)
    expect(inputs).toHaveLength(1)
    screen.name = 'user-edited'
    expect((await task.resume(request)).status).toBe('returned')
    expect(images(requests[1]!)).toEqual([image('blank'), image('user-edited')])
    expect(inputs).toHaveLength(1)
  })
}

test('a different task cannot see a pending reference or displace it before the answer', async () => {
  const { task, request, screen, requests } = canvas('windows',
    call('mcp__computer__computer', { batch: { actions: [{ kind: 'type_text', text: 'private-input' }] } }),
    clarify(), text('Another task.'), text('Back in the first task.'))
  screen.name = 'document'
  const waiting = await task.start(request)
  screen.name = 'unrelated'
  await createComputerTask('Inspect another document.', options).start(request)
  expect(images(requests[2]!)).toEqual([image('unrelated')])
  screen.name = 'back'
  task.answer(waiting.question!, 'The first line.')
  await task.resume(request)
  expect(images(requests[3]!)).toEqual([image('document'), image('back')])
  expect(JSON.stringify([task.snapshot, ...requests.map(r => r.body.input)])).not.toContain('private-input')
})

test('a historical image cannot supply current input bounds', async () => {
  const { task, request, screen, inputs, requests } = canvas('windows',
    strokes([[40, 60], [250, 60]]), clarify(), click(250), click(50), text('Finished.'))
  const waiting = await task.start(request)
  task.answer(waiting.question!, 'Remove the line.')
  screen.width = 160
  screen.name = 'resized'
  await task.resume(request)
  expect(images(requests[2]!)).toEqual([image('resized')])
  expect(inputs.slice(1)).toEqual([{ kind: 'click', x: 50, y: 10, button: 'left', count: 1 }])
})

test('an interrupted dispatch cannot repopulate references after the target leaves scope', async () => {
  const { task, request, screen, requests } = canvas('windows',
    strokes([[40, 60], [110, 60]]), text('Fresh view only.'))
  screen.onInput = () => { screen.inScope = false }
  expect((await task.start(request)).status).toBe('paused')
  expect(requests).toHaveLength(1)
  screen.inScope = true
  screen.name = 'regained'
  await task.resume(request)
  expect(images(requests[1]!)).toEqual([image('regained')])
})

test('revoking screenshots while pausing also clears edits from earlier in the attempt', async () => {
  const { task, request, screen, inputs, requests } = canvas('macos',
    strokes([[40, 60], [110, 60]]), click(20), text('Checking again.'))
  screen.onInput = () => {
    if (inputs.length === 2) {
      request.permissions.screenshots = false
      task.pause()
    }
  }
  expect((await task.start(request)).status).toBe('paused')
  request.permissions.screenshots = true
  screen.name = 'regained'
  await task.resume(request)
  expect(images(requests.at(-1)!)).toEqual([image('regained')])
})

for (const lost of ['target', 'screenshots'] as const) {
  test('losing ' + lost + ' discards references even if the same task later regains access', async () => {
    const { task, request, screen, requests } = canvas('macos',
      strokes([[40, 60], [110, 60]]), clarify(), text('Fresh view only.'))
    const waiting = await task.start(request)
    task.answer(waiting.question!, 'Remove the original.')
    if (lost === 'target') screen.inScope = false
    else request.permissions.screenshots = false
    expect((await task.resume(request)).status).toBe('paused')
    expect(requests).toHaveLength(2)
    screen.inScope = request.permissions.screenshots = true
    screen.name = 'regained'
    await task.resume(request)
    expect(images(requests[2]!)).toEqual([image('regained')])
  })
}

test('Stop ends recall and the next task on the same desktop starts with its own view', async () => {
  const { task, request, screen, requests } = canvas('windows',
    strokes([[40, 60], [110, 60]]), clarify(), text('A different task.'))
  await task.start(request)
  task.stop()
  await expect(task.resume(request)).rejects.toThrow('Task stopped')
  screen.name = 'unrelated'
  await createComputerTask('Inspect another document.', options).start(request)
  expect(images(requests[2]!)).toEqual([image('unrelated')])
})

for (const captureContent of [false, true]) {
  test(`reference metadata leaves screenshot logging unchanged with captureContent=${captureContent}`, async () => {
    const { task, request, screen, requests } = canvas('windows',
      strokes([[10, 20], [90, 30]]), clarify(), text('Checked.'))
    const log = request.diagnostics = await createDiagnostics('windows', tempDir(), { captureContent })
    const waiting = await task.start(request)
    task.answer(waiting.question!, 'The original.')
    screen.name = 'resume'
    await task.resume(request)
    expect(images(requests[2]!)).toEqual([image('blank'), image('resume')])
    const raw = readFileSync(join(log.directory, 'events.jsonl'), 'utf8')
    const events = raw.trim().split('\n').map(row => JSON.parse(row))
    const references = events.filter(row => row.event === 'desktop.reference')
    expect(references).toHaveLength(1)
    expect(references[0]).toMatchObject({
      run: 2, version: waiting.version + 2, sourceVersion: 1,
      kind: 'pointer_path', count: 1, bytes: image('blank').length
    })
    expect(references[0].sourceScreenshot).toBe(captureContent ? '001.jpg' : undefined)
    expect(raw).not.toContain(image('blank'))
    expect(readdirSync(log.directory).filter(file => file.endsWith('.jpg'))).toHaveLength(captureContent ? 3 : 0)
    if (captureContent) expect(events.filter(row => row.event === 'model.request').at(-1).latestObservation).toBe('003.jpg')
  })
}

test('planned steering keeps one historical PNG across clarification and eviction of recent observations', async () => {
  const task = createComputerTask('Move the control.', { desktopMode: 'planned', planAction: true, continuousObservation: false })
  const api = fakeApi(call('mcp__plan__update_plan', {
    version: 0, steps: [{ id: 'move', goal: 'Move control', status: 'pending' }],
    computer: { actions: [{ kind: 'drag', from_x: 40, from_y: 170, x: 110, y: 170 }] }
  }), clarify(), ...Array.from({ length: 10 }, () => call('mcp__computer__look_at_screen', {})), text('Checked.'))
  const frames = Array.from({ length: 13 }, (_, i) => rendered(20 + 20 * i))
  let i = 0
  const request: ComputerTaskRequest = {
    auth: { kind: 'apiKey', key: 'fixture' }, sessionsDir: '', fetch: api.fetch,
    signal: new AbortController().signal, permissions: { screenshots: true, input: true },
    checkTarget: () => true,
    open: async () => ({
      platform: 'windows', async close() {},
      async perform(action) { if (action.kind === 'look_at_screen') return frames[i++] }
    })
  }
  const waiting = await task.start(request)
  task.answer(waiting.question!, 'Check the previous position.')
  await task.resume(request)
  expect(i).toBe(frames.length)
  const last = JSON.stringify(api.requests.at(-1)!.body.input)
  expect(last.split(frames[0]!.data)).toHaveLength(2)
  expect(last).not.toContain(frames[3]!.data)
  expect(last).toContain(frames.at(-1)!.data)
})
