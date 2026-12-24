import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { createComputerTask, type ComputerTaskOptions } from '../src/main/computer/run'
import type { Desktop } from '../src/main/computer/desktop'
import { call, fakeApi, hanging, text, textEvents, type Req, type Responder } from './fakeResponses'
import { useTempDirs } from './kit'
import { withResponsesSocket } from './loopback'
import { screen } from './visual-screen'

const { tempDir } = useTempDirs('tomo-observation-')
const computer = 'mcp__computer__computer'
const look = 'mcp__computer__look_at_screen'

async function fixture(options: ComputerTaskOptions, ...responses: Responder[]) {
  const log = await createDiagnostics('windows', tempDir(), { captureContent: true })
  const task = createComputerTask('Draw bars', {
    desktopMode: 'minimal', continuousObservation: false, concurrent: true, ...options
  })
  const api = fakeApi(...responses)
  const permissions = { screenshots: true, input: true }
  async function run(adapter: Pick<Desktop, 'perform' | 'checkClick' | 'verify'>) {
    const result = await task.start({
      auth: { kind: 'login', account: { token: async () => 'fixture', refresh: async () => 'fixture', invalidate() {} } },
      fetch: responses.length ? api.fetch : undefined, diagnostics: log, checkTarget: () => true, permissions, sessionsDir: '',
      signal: AbortSignal.timeout(3500), open: async () => ({ platform: 'windows', async close() {}, ...adapter })
    })
    const raw = readFileSync(join(log.directory, 'events.jsonl'), 'utf8')
    const events = raw.trim().split('\n').map(line => JSON.parse(line))
    const views = events.filter(entry => entry.event === 'desktop.observe')
    const images = views.map(entry => readFileSync(join(log.directory, entry.screenshot), 'base64'))
    expect(readdirSync(log.directory).sort()).toEqual([...new Set(views.map(v => v.screenshot)), 'events.jsonl'].sort())
    for (const data of images) expect(raw).not.toContain(data)
    return { result, views, images, events }
  }
  return { task, permissions, requests: api.requests, run }
}

for (const desktopMode of ['minimal', 'planned'] as const) {
  test(desktopMode + ' saves each authorized prompt and tool view once, including a withheld click', async () => {
    const input = { actions: [{ kind: 'click', x: 25, y: 200 }] }
    const planned = desktopMode === 'planned'
    const f = await fixture({ desktopMode, planAction: true, checkClicks: true },
      call(look, {}),
      planned ? call('mcp__plan__update_plan', {
        version: 0, steps: [{ id: 'select', goal: 'Select the tool', status: 'pending' }], computer: input
      }) : call(computer, { batch: input }),
      call(computer, planned ? input : { batch: input }), text('Finished'))
    const frames = [screen(20), screen(60), screen(100), screen(140)]
    let i = 0, checks = 0
    const { result, views, images, events } = await f.run({
      async checkClick() { return ++checks === 2 },
      async perform(action) { if (action.kind === 'look_at_screen') return frames[i++] }
    })
    expect(result.status).toBe('returned')
    expect(checks).toBe(2)
    expect(events.filter(r => r.event === 'model.response').map(r => r.summary)).toEqual([
      'Inspect screen', planned ? 'Update plan · propose click' : 'Proposal · click', 'Proposal · click', 'Reply to user'
    ])
    expect(events.filter(r => r.event === 'desktop.pointer')).toMatchObject([
      { kind: 'click', latestObservation: '003.png', paths: [{ points: [{ x: 25, y: 200 }] }] }
    ])
    expect(views.map(v => v.source)).toEqual(['initial', 'tool', 'tool', 'tool'])
    expect(views.every(v => v.version === 1 && v.width === 640 && v.height === 384)).toBeTrue()
    expect(views.slice(1).map(v => v.callId)).toEqual(events.filter(e => e.event === 'tool.result').map(e => e.callId))
    expect(events.filter(e => e.event === 'model.request').map(e => e.latestObservation))
      .toEqual(views.map(v => v.screenshot))
    expect(images).toEqual(frames.map(frame => frame.data))
    images.forEach((data, n) => expect(JSON.stringify(f.requests[n]!.body.input)).toContain(data))
  })
}

test('steering logs the fresh authorized view, excluding polling and superseded captures', async () => {
  const f = await fixture({ continuousObservation: true }, hanging([]), text('Done'))
  let reads = 0
  const { images, views } = await f.run({
    async perform(action) {
      if (action.kind !== 'look_at_screen') throw Error()
      if (action.passive) return screen(200)
      if (++reads === 2) f.task.enqueue('Use the other one')
      return screen(reads * 40)
    }
  })
  expect(images).toEqual([screen(40).data, screen(120).data])
  expect(views).toMatchObject([{ source: 'initial', version: 1 }, { source: 'refresh', version: 3 }])
  expect(JSON.stringify(f.requests[1]!.body.input)).toContain(screen(120).data)
})

test('native steering logs both views sent on the same parent, before the successor commits', async () => {
  const f = await fixture({ concurrent: false })
  let count = 0, reads = 0
  const { events, views, images } = await withResponsesSocket(send => {
    if (++count === 1) {
      send({ type: 'response.created', response: { id: 'old', output: [], status: 'in_progress' } })
      return f.task.enqueue('Make them blue')
    }
    send({ type: 'response.steer.accepted', steer: { id: String(count), previous_response_id: 'old' } })
    if (count === 2) return f.task.enqueue('Make them red instead')
    send({ type: 'response.incomplete', response: { id: 'old', incomplete_details: { reason: 'steered' }, output: [] } })
    textEvents(['Done']).forEach(send)
  }, () => f.run({ async perform() { return screen(20 * ++reads) } }))
  expect(images).toEqual([screen(20).data, screen(40).data, screen(60).data])
  expect(views.map(v => v.version)).toEqual([1, 2, 3])
  expect(events.filter(e => e.event === 'model.request').map(e => e.latestObservation))
    .toEqual([views[0].screenshot, views[2].screenshot])
  expect(events.find(e => e.event === 'model.response')).toMatchObject({
    summary: 'Reply to user', latestObservation: views[2].screenshot, version: 3, revisionSource: 'guidance'
  })
})

test('only the shared race frame is saved, excluding the replacement target check', async () => {
  const tab = { kind: 'press_keys', combo: 'Tab' }
  const pending = Promise.withResolvers<Response>()
  const pair = (req: Req) => {
    if (req.body.model !== 'gpt-6-luna') return pending.promise
    setImmediate(() => pending.resolve(text('Updated')))
    return text('R')
  }
  const f = await fixture({}, call(computer, { batch: { actions: [
    { ...tab, expect: { mode: 'same', focused: true } }, tab
  ] } }), pair, pair)
  const reads: boolean[] = []
  const { images, views } = await f.run({
    async perform(action) {
      if (action.kind === 'look_at_screen') {
        reads.push(!!action.passive)
        return screen(reads.length === 1 ? 20 : 90)
      }
      f.task.enqueue('Actually stop here')
    },
    async verify() {
      return { verified: true, outcome: 'confirmed', reason: 'matched', sameWindow: true,
        hasKeyboardFocus: true, enabled: true, password: false }
    }
  })
  expect(reads).toEqual([false, true, false])
  expect(views).toMatchObject([{ source: 'initial', version: 1 }, { source: 'race', version: 2 }])
  expect(images).toEqual([screen(20).data, screen(90).data])
  expect(f.requests).toHaveLength(3)
  for (const req of f.requests.slice(1)) expect(JSON.stringify(req.body.input)).toContain(screen(90).data)
})

test('a tool capture losing permission before it returns leaves no screenshot', async () => {
  const f = await fixture({}, call(look, {}))
  let reads = 0
  const { images, result } = await f.run({
    async perform() {
      if (++reads === 2) f.permissions.screenshots = false
      return screen(reads * 80)
    }
  })
  expect(result.status).toBe('paused')
  expect(images).toEqual([screen(80).data])
})
