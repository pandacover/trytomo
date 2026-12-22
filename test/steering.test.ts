import { expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'
import type { Desktop } from '../src/main/computer/desktop'
import { createComputerTask, type ComputerTaskOptions } from '../src/main/computer/run'
import { call, calls, fakeApi, text, type Responder } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-steering-')
const batch = (...actions: object[]) => call('mcp__computer__computer', { actions })
const minimalBatch = (...actions: object[]) => call('mcp__computer__computer', { batch: { actions } })
const type = (text: string) => ({ kind: 'type_text', text, expect: { focus: 'Draft' } })
const look = () => call('mcp__computer__look_at_screen', {})
const ask = 'mcp__task__ask_user'
const instruction = 'Finish the three entries in the open draft.'
// The scripted model reads the simulated editor contents from the image payload.
const image = (value: string) => Buffer.from('Draft: ' + value).toString('base64')

function draft(...responses: Responder[]) {
  return setup({}, ...responses)
}

function setup(options: ComputerTaskOptions, ...responses: Responder[]) {
  const task = createComputerTask(instruction, options)
  const api = fakeApi(...responses)
  const edits: string[] = []
  const views: string[] = []
  const editor = {
    value: '', active: true, closed: 0,
    onCapture() {},
    deliver(value: string) { editor.value += value }
  }
  const desktop: Desktop = {
    platform: 'windows',
    async perform(action) {
      if (action.kind === 'look_at_screen') {
        views.push(editor.value)
        editor.onCapture()
        return { width: 320, height: 200, mimeType: 'image/png', data: image(editor.value) }
      }
      if (action.kind !== 'type_text') throw new Error('Unexpected editor operation')
      edits.push(action.text)
      editor.deliver(action.text)
    },
    async verify() {
      return { verified: true, outcome: 'confirmed', reason: 'matched', password: false, enabled: true,
        hasKeyboardFocus: true, sameWindow: true, focus: 'match' }
    },
    async close() { editor.closed++ }
  }
  const request = {
    auth: { kind: 'apiKey' as const, key: 'fixture' }, sessionsDir: tempDir(), fetch: api.fetch,
    signal: new AbortController().signal, permissions: { screenshots: true, input: true },
    open: async () => desktop, checkTarget: (current: Desktop) => current === desktop && editor.active
  }
  return { task, request, editor, edits, views, requests: api.requests }
}

test('resume uses current evidence to finish partial input once and keep the human edit', async () => {
  const correction = 'Make the last entry shorter.'
  const deliveries = ['', 'Dra', 'Draft']
  for (const delivered of deliveries) {
    const f = draft(look(), batch(type('First. '), type('Draft'), type('. A very long third entry.')),
      ({ body }) => {
        const parts = body.input[0].content
        if (!JSON.stringify(parts).includes(correction)) return text('Missing correction.')
        const frame = parts.find((part: { type: string }) => part.type === 'input_image')
        for (const prefix of deliveries) {
          if (frame?.image_url === 'data:image/png;base64,' + image('First (edited). ' + prefix))
            return batch(type('Draft'.slice(prefix.length) + '. End.'))
        }
        return text('Current draft not visible.')
      }, text('Reviewed the result.'))
    const { task, request, editor } = f
    const { id } = task.snapshot
    editor.deliver = value => {
      editor.value += value === 'Draft' ? delivered : value
      // No receipt for this input. None, some or all of it may have arrived.
      if (value === 'Draft') task.pause()
    }
    const paused = await task.start(request)
    expect(paused).toMatchObject({ id, attempt: 1, status: 'paused' })
    expect(paused.progress.map(p => p.outcome)).toEqual(['confirmed', 'dispatched'])
    expect(editor.closed).toBe(1)
    editor.value = editor.value.replace('First', 'First (edited)')
    task.guide(correction)
    expect(task.snapshot.status).toBe('paused')
    expect(f.views).toEqual([''])
    expect(f.requests).toHaveLength(2)

    expect(await task.resume(request)).toMatchObject({ id, attempt: 2, status: 'returned' })
    const { input } = f.requests[2]!.body
    const prompt = input[0].content.find((part: { type: string }) => part.type === 'input_text').text
    for (const expected of [instruction, correction, ...paused.progress.map(p => JSON.stringify(p))])
      expect(prompt).toContain(expected)
    expect(prompt).not.toContain('First. ')
    expect(JSON.stringify(input)).not.toContain(image(''))
    expect(f.edits).toEqual(['First. ', 'Draft', 'Draft'.slice(delivered.length) + '. End.'])
    expect(editor.value).toBe('First (edited). Draft. End.')
    expect(f.views.at(-1)).toBe(editor.value)
    expect(JSON.stringify(f.requests.at(-1)!.body.input)).toContain(image(editor.value))
    expect(JSON.stringify(task.snapshot)).not.toContain('First')
    expect(readdirSync(request.sessionsDir)).toEqual([])
    expect(editor.closed).toBe(2)
  }
})

test('live correction discards the rest of a verifiable batch and replans in the same attempt', async () => {
  const f = draft(look(), batch(type('Intro. '), type('Large. ')), batch(type('Small. ')), text('Updated.'))
  f.editor.deliver = value => {
    f.editor.value += value
    if (value === 'Intro. ') f.task.guide('Make captions smaller.')
  }
  const result = await f.task.start(f.request)
  expect(result).toMatchObject({ status: 'returned', attempt: 1 })
  expect(f.edits).toEqual(['Intro. ', 'Small. '])
  expect(f.requests).toHaveLength(4)
  const context = JSON.stringify(f.requests[2]!.body.input)
  expect(context).toContain('Make captions smaller.')
  expect(context).toContain(image('Intro. '))
  expect(context).not.toContain('Large.')
})

test('resume rechecks target and permission before observation and target again before input', async () => {
  const f = draft(look(), batch(type('First. ')), () => {
    f.editor.active = false
    return batch(type('Wrong target'))
  }, text('Unexpected continuation.'))
  const { task, editor, request } = f
  editor.deliver = () => task.pause()
  await task.start(request)
  editor.active = false
  expect((await task.resume(request)).status).toBe('paused')
  editor.active = true
  request.permissions.screenshots = false
  expect((await task.resume(request)).status).toBe('paused')
  expect(f.requests).toHaveLength(2)
  expect(f.views).toEqual([''])
  request.permissions.screenshots = true
  editor.value = 'Wrong window'
  editor.onCapture = () => { editor.active = false }
  expect((await task.resume(request)).status).toBe('paused')
  expect(f.requests).toHaveLength(2)
  editor.value = ''
  editor.active = true
  editor.onCapture = () => {}
  expect((await task.resume(request)).status).toBe('paused')
  expect(f.requests).toHaveLength(3)
  expect(f.views).toEqual(['', 'Wrong window', ''])
  expect(JSON.stringify(f.requests)).not.toContain(image('Wrong window'))
  expect(f.edits).toEqual(['First. '])
})

test('clarification blocks queued input and only the current answer reaches the next attempt without granting permission', async () => {
  const question = 'Keep the existing entries?'
  const f = draft(calls([
    { id: 'ask', name: ask, args: { question } },
    { id: 'stale', name: 'mcp__computer__computer', args: { actions: [type('Premature')] } }
  ]), call(ask, { question }), batch(type('Unauthorized')), text('May I edit?'))
  const { task, request } = f
  const waiting = await task.start(request)
  expect(f.requests[0]!.body.tools).toContainEqual(expect.objectContaining({ name: ask }))
  expect(waiting.status).toBe('waiting')
  expect(waiting.question).toEqual({ taskId: waiting.id, version: waiting.version, question })
  expect(f.requests).toHaveLength(1)
  task.guide('Actually use the previous style.')
  const current = (await task.resume(request)).question!
  expect(current.version).not.toBe(waiting.version)
  expect(() => task.answer(waiting.question!, 'Overwrite everything.')).toThrow()
  expect(task.snapshot.question).toEqual(current)
  task.answer(current, 'Keep all three.')
  expect(task.snapshot.status).toBe('paused')
  expect(f.requests).toHaveLength(2)
  request.permissions.input = false
  const result = await task.resume(request)
  expect(result.status).toBe('returned')
  expect(result.question).toBeNull()
  expect(f.edits).toEqual([])
  expect(f.requests[3]!.body.input.at(-1).output).toContain('permission unavailable')
  const prompt = JSON.stringify(f.requests[2]!.body.input)
  expect(prompt).toContain('Actually use the previous style.')
  expect(prompt).toContain(question)
  expect(prompt).toContain('Keep all three.')
  expect(prompt).not.toContain('Overwrite everything.')
})

test('minimal binds both initial and refreshed decisions to a view taken under that revision', async () => {
  const f = setup({ desktopMode: 'minimal', planning: true, planAction: true, planReply: true, strokeBatch: false },
    () => {
      f.task.enqueue('Replace the last edit')
      return minimalBatch(type('obsolete'))
    }, minimalBatch(type('current')), text('obsolete answer'), text('current answer'))
  f.editor.onCapture = () => {
    if (f.views.length === 1 || f.views.length === 3) {
      f.editor.value += 'x'
      f.task.enqueue('Saw ' + f.editor.value)
    }
  }
  const replies: string[] = []
  const state = await f.task.start({
    ...f.request, onText: delta => replies.push(delta),
    open: async () => {
      const desktop = await f.request.open()
      return { ...desktop, async close() {
        await desktop.close()
        if (f.editor.closed === 1) f.task.enqueue('Just confirm')
      } }
    },
    checkTarget: () => f.editor.active
  })
  expect(state).toMatchObject({ status: 'returned', attempt: 1 })
  expect(state).not.toHaveProperty('plan')
  expect(state.instructions.map(i => i.text)).toEqual([instruction, 'Saw x', 'Replace the last edit', 'Saw xx', 'Just confirm'])
  expect(replies).toEqual(['current answer'])
  expect(f.edits).toEqual(['current'])
  expect(f.views).toEqual(['', 'x', 'x', 'xx', 'xxcurrent', 'xxcurrent'])
  expect(f.requests).toHaveLength(4)
  expect(JSON.stringify(f.requests[0]!.body.input)).toContain(image('x'))
  expect(JSON.stringify(f.requests[0]!.body.input)).not.toContain(image('') + '"')
  const revised = JSON.stringify(f.requests[1]!.body.input)
  expect(revised).toContain(image('xx'))
  expect(revised).toContain('Saw xx')
  expect(JSON.stringify(f.requests.map(r => r.body))).not.toMatch(/update_plan|obsolete|independent_strokes/)
  expect(readdirSync(f.request.sessionsDir)).toEqual([])
})

test('minimal resume rechecks authority, refuses stale answers and never grants input through clarification', async () => {
  const f = setup({ desktopMode: 'minimal' }, call(ask, { question: 'Keep the draft?', choices: ['Yes', 'No'] }),
    minimalBatch(type('unauthorized')), text('Cannot edit'))
  const first = await f.task.start(f.request)
  expect(first.status).toBe('waiting')
  f.task.answer(first.question!, 'yes.', 'speech')
  expect(f.task.snapshot.instructions.at(-1)?.matchedChoice).toBe('Yes')
  expect(() => f.task.answer(first.question!, 'No')).toThrow('Stale')
  f.editor.active = false
  expect((await f.task.resume(f.request)).status).toBe('paused')
  f.editor.active = true
  f.request.permissions.screenshots = false
  expect((await f.task.resume(f.request)).status).toBe('paused')
  expect(f.views).toEqual([''])
  expect(f.requests).toHaveLength(1)
  f.request.permissions = { screenshots: true, input: false }
  expect((await f.task.resume(f.request)).status).toBe('returned')
  expect(f.edits).toEqual([])
  expect(JSON.stringify(f.requests.at(-1)!.body.input)).toMatch(/Keep the draft.*Yes.*Tool denied/)
})

for (const desktopMode of ['minimal', 'planned'] as const) test(desktopMode + ' rechecks the host scope just before sharing a captured image', async () => {
  const f = setup({ desktopMode }, text('No access'))
  const state = await f.task.start({
    ...f.request,
    diagnostics: {
      directory: '', desktop: 'synthetic', async flush() {}, recordVerification() {}, recordInteraction() {},
      record(event) { if (event.event === 'model.request') f.editor.active = false }
    }
  })
  expect(state.status).toBe('paused')
  expect(f.requests).toHaveLength(0)
  expect(f.edits).toEqual([])
})
