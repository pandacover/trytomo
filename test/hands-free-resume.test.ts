import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Desktop } from '../src/main/computer/desktop'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { Pill, type PillState } from '../src/main/pill/controller'
import { Voice, type Recognize } from '../src/main/pill/voice'
import { call, fakeApi, hanging, text, textEvents, type Req } from './fakeResponses'
import { useTempDirs } from './kit'
import { rgbScreen } from './visual-screen'

const { tempDir } = useTempDirs('tomo-resume-')
const goal = 'Draw two parallel bars at x=20 and x=40 from y=10 to y=70.'
const addition = 'Also add a third bar at x=60.'
const bar = (x: number) => [[x, 10], [x, 70]]
const draw = (...xs: number[]) => call('mcp__computer__computer', { batch: { strokes: xs.map(bar) } })
const canvas = (...xs: number[]) => rgbScreen(100, 80, (row, y) => {
  row.fill(255)
  if (y >= 10 && y <= 70) for (const x of xs) row.fill(0, x * 3, (x + 1) * 3)
})

async function until(predicate: () => boolean) {
  for (let i = 0; i < 500 && !predicate(); i++) await Bun.sleep(3)
  expect(predicate()).toBeTrue()
}

for (const [stop, captureContent, scenario] of [
  [true, false, 'yields immediately to spoken stop'],
  [false, false, 'resumes one remaining bar and honors the addition'],
  [false, true, 'links the spoken addition to the shared view and the resumed result']
] as const) {
  test('hands-free guidance mid-drag ' + scenario, async () => {
    const log = await createDiagnostics('synthetic', tempDir(), { captureContent })
    const verdict = Promise.withResolvers<Response>()
    const compete = ({ body }: Req) => body.model === 'gpt-6-luna'
      ? verdict.promise : hanging(textEvents(['Obsolete answer'], { complete: false }))
    const api = fakeApi(draw(20, 40), compete, compete, ({ body }) => {
      const input = JSON.stringify(body.input)
      return input.includes(addition) && input.includes(canvas(20, 40).data) ? draw(60) : text('Missing context')
    }, ({ body }) => text(JSON.stringify(body.input).includes(canvas(20, 40, 60).data) ? 'Three bars.' : 'Missing result'))

    let emit!: Parameters<Recognize>[0]
    let state!: PillState
    const bars: number[] = []
    const events: string[] = []
    // Model the binding consumed by the native "last" drag. A non-passive
    // observation or a second preflight would lose the original target.
    let bound = false
    const desktop: Desktop = {
      platform: 'macos', async close() {},
      async preflightStrokes() { bound = false; events.push('preflight') },
      async perform(action, signal, baseline, position) {
        if (action.kind === 'look_at_screen') {
          if (!action.passive) bound = false
          return canvas(...bars)
        }
        if (action.kind !== 'pointer_path' || action.mode !== 'drag') throw new Error('Expected a drag')
        if (position === 'last' && !bound) throw new Error('Lost verified target')
        bound = false
        const points = action.paths[0]!.points
        const x = points[0]!.x
        if (action.paths.length !== 1 || points[0]!.y !== 10 || points.at(-1)!.y !== 70 ||
            !points.every(point => point.x === x && point.y >= 10 && point.y <= 70))
          throw new Error('Expected one straight bar')
        events.push([x, position, baseline].join('/'))
        if (position === 'first') {
          emit('partial', 'Unconfirmed words')
          emit('final', addition)
          await Bun.sleep(0)
        }
        signal.throwIfAborted()
        bars.push(x)
      },
      async waitForUpdate() { events.push('wait') },
      async verify() {
        events.push('verify')
        bound = true
        return { verified: true, outcome: 'confirmed', reason: 'matched', sameWindow: true,
          enabled: true, hasKeyboardFocus: true, password: false }
      }
    }
    const voice: Voice = new Voice(callback => {
      emit = callback
      return { audio() {}, end() {}, cancel() {} }
    }, (command, id) => {
      if (command === 'listen') voice.receive('pcm', id, Buffer.alloc(3200, 1).toString('base64'))
    }, (id, kind, value) => pill.speech(id, kind, value), (id, level) => pill.level(id, level))

    const settings = ['TOMO_DESKTOP_MODE', 'TOMO_CONCURRENT', 'TOMO_CONTINUOUS_OBSERVATION']
    const defaults = settings.map(key => [key, process.env[key]] as const)
    for (const key of settings) delete process.env[key]
    const pill: Pill = new Pill({
      diagnostics: log, shortcut: 'F8', display(value) { state = value },
      window: async () => true, audio: (command, id) => voice.command(command, id),
      request: () => ({
        auth: { kind: 'login', account: { token: async () => 'fixture', refresh: async () => 'fixture', invalidate() {} } },
        fetch: api.fetch, sessionsDir: '', signal: AbortSignal.timeout(3500),
        permissions: { screenshots: true, input: true }, checkTarget: () => true, open: async () => desktop
      })
    })
    try {
      pill.listen()
      emit('final', goal)
      await until(() => api.requests.length >= 3)
      const pair = api.requests.slice(1, 3)
      const luna = pair.find(r => r.body.model === 'gpt-6-luna')!
      const terra = pair.find(r => r.body.model === 'gpt-6.1-terra')!
      expect(luna.body.reasoning).toEqual({ effort: 'none' })
      expect(terra.body.reasoning).toEqual({ effort: 'medium' })
      expect(pair.every(r => r.signal && !r.signal.aborted)).toBeTrue()
      expect(events).toEqual(['preflight', '20/first/same', 'wait', 'verify'])
      expect(bars).toEqual([20])
      expect(JSON.parse(luna.body.input[0].content[0].text)).toMatchObject({
        goal, guidance: addition,
        completed: [{ kind: 'pointer_path', paths: [{ points: bar(20) }] }],
        pending: [{ kind: 'pointer_path', paths: [{ points: bar(40) }] }]
      })
      for (const request of pair) {
        const context = JSON.stringify(request.body.input)
        expect(context).toContain(addition)
        expect(context).toContain(canvas(20).data)
        expect(context).not.toContain('Unconfirmed words')
      }
      if (stop) emit('partial', 'Stop!')
      verdict.resolve(text('A'))
      await until(() => !state.busy)
      expect(terra.signal?.aborted).toBeTrue()
      expect(pill.snapshot?.instructions.map(item => item.text)).toEqual([goal, addition])
      if (stop) {
        expect(state).toMatchObject({ phase: 'paused', handsFree: false })
        expect(luna.signal?.aborted).toBeTrue()
        expect(bars).toEqual([20])
        expect(api.requests).toHaveLength(3)
      } else {
        expect(state).toMatchObject({ handsFree: true, reply: 'Three bars.' })
        expect(pill.snapshot).toMatchObject({ status: 'returned', attempt: 1 })
        expect(pill.snapshot).not.toHaveProperty('plan')
        expect(pill.snapshot?.progress.map(p => p.outcome)).toEqual(['confirmed', 'sent', 'sent'])
        expect(bars).toEqual([20, 40, 60])
        expect(events.slice(4)).toEqual(['40/last/', 'wait', '60//', 'wait'])
        expect(api.requests).toHaveLength(5)
        expect(JSON.stringify(api.requests.slice(3).map(r => r.body.input))).not.toContain('Obsolete answer')
      }
      log.recordInteraction({ event: 'session.end', outcome: 'closed' })
      await log.flush()
      const diagnostics = readFileSync(join(log.directory, 'events.jsonl'), 'utf8')
      for (const secret of ['Unconfirmed words', canvas(20).data, 'Obsolete answer']) expect(diagnostics).not.toContain(secret)
      const rows = diagnostics.trim().split('\n').map(line => JSON.parse(line))
      if (captureContent) {
        const submissions = rows.filter(row => row.event === 'listen.submit')
        expect(submissions.map(row => row.text)).toEqual([goal, addition])
        const views = rows.filter(row => row.event === 'desktop.observe')
        expect(views.map(row => row.source)).toEqual(['initial', 'race', 'refresh', 'tool'])
        expect(views[1].version).toBe(submissions[1].version)
        const requests = rows.filter(row => row.event === 'model.request')
        expect(requests.map(row => row.latestObservation)).toEqual(views.map(row => row.screenshot))
        expect(requests.map(row => row.version)).toEqual(views.map(row => row.version))
        expect(rows.filter(row => row.event === 'model.response').map(row => row.summary))
          .toEqual(['Proposal · draw 2 strokes', 'Proposal · draw 1 stroke', 'Reply to user'])
        const pointers = rows.filter(row => row.event === 'desktop.pointer')
        expect(pointers.map(row => row.latestObservation)).toEqual(['001.png', '002.png', '003.png'])
        expect(pointers.map(row => row.resumed)).toEqual([false, true, false])
        expect(views[1].visualChange).toMatchObject({ status: 'compared', previousScreenshot: '001.png' })
        expect(views[1].visualChange.changedPercent).toBeGreaterThan(0)
        const replay = readFileSync(join(log.directory, 'replay.html'), 'utf8')
        for (const evidence of [goal, addition, 'Luna chose append', 'Proposal · draw 2 strokes', '004.png'])
          expect(replay).toContain(evidence)
        for (const secret of ['Unconfirmed words', 'Obsolete answer', 'Three bars.', canvas(20).data])
          expect(replay).not.toContain(secret)
        const images = views.map(row => readFileSync(join(log.directory, row.screenshot), 'base64'))
        expect(images).toEqual([canvas(), canvas(20), canvas(20, 40), canvas(20, 40, 60)].map(frame => frame.data))
      } else {
        expect(readdirSync(log.directory)).toEqual(['events.jsonl'])
        for (const secret of [goal, addition]) expect(diagnostics).not.toContain(secret)
      }
      if (!stop) {
        expect(rows.filter(row => row.event === 'guidance.race')).toMatchObject([
          { outcome: 'resumed', version: 2, verdict: 'append', pending: 1, attempted: 1 }
        ])
      }
    } finally {
      for (const [key, value] of defaults) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      verdict.resolve(text('A'))
      await pill.close()
      await log.flush()
    }
  })
}
