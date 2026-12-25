import { expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decisionSummary } from '../src/main/agent/runtime/toolLog'
import { createDiagnostics } from '../src/main/computer/diagnostics'
import { writeReplay } from '../src/main/computer/replay'
import { useTempDirs } from './kit'
import { screen } from './visual-screen'

const { tempDir } = useTempDirs('tomo-replay-')
const payload = (html: string) => JSON.parse(html.match(/<script id="data"[^>]*>(.*?)<\/script>/s)![1]!)

test('offline replay aligns estimated onset and redacted submissions with comparisons, resetting views each run', async () => {
  const log = await createDiagnostics('synthetic', tempDir(), { captureContent: true })
  const acousticOnsetAt = performance.now()
  const voice = { listenId: 1, voiceTurn: 1, acousticOnsetAt }
  log.recordInteraction({ event: 'listen.detected', ...voice })
  log.recordInteraction({ event: 'listen.commit', ...voice, detectedToCommitMs: 0, control: false })
  const text = 'Go </script><script>alert(1)</script> $& Bearer secret'
  log.recordInteraction({ event: 'listen.submit', listenId: 1, voiceTurn: 1, taskId: 'task', version: 1, attempt: 1,
    kind: 'instruction', text })
  const start = { event: 'run.start', desktop: 'test', instruction: 'hidden prompt', model: 'test',
    permissions: { screenshots: true, input: true } } as const
  log.record(start)
  log.record({ event: 'desktop.observe', frame: screen(20) })
  log.record({ event: 'desktop.observe', frame: screen(40) })
  log.record(start)
  log.record({ event: 'desktop.observe', frame: screen(40) })
  log.recordInteraction({ event: 'session.end', outcome: 'closed' })
  await log.flush()
  const html = readFileSync(join(log.directory, 'replay.html'), 'utf8')
  expect(html).not.toContain('hidden prompt')
  expect(html).not.toContain('secret')
  expect(html).not.toContain('</script><script>')
  expect(html).not.toContain('REPLAY_NONCE')
  const { timeline, skipped } = payload(html)
  expect(skipped).toBe(0)
  expect(timeline.filter((row: any) => row.title === 'Estimated speech onset')).toHaveLength(1)
  expect(timeline[0].title).toBe('Estimated speech onset')
  expect(timeline[3].detail).toBe(text.replace('secret', '[hidden]'))
  const screens = timeline.filter((row: any) => row.category === 'screen')
  expect(screens[1]).toMatchObject({ before: '001.png', image: '002.png', bounds: [20, 160, 64, 24] })
  expect(screens[2]).not.toHaveProperty('before')
  expect(screens[2]).not.toHaveProperty('bounds')
})

test('regeneration reads an interrupted log, ignores arbitrary file references and omits raw model and tool content', async () => {
  const dir = tempDir()
  const lines = [
    { elapsedMs: 1, event: 'desktop.observe', screenshot: '../../private.jpg', width: 640, height: 480 },
    { elapsedMs: 2, event: 'desktop.observe', screenshot: '1001.jpg', width: 640, height: 480 },
    { elapsedMs: 3, event: 'model.response', text: 'private', calls: [{ input: 'private' }] },
    { elapsedMs: 4, event: 'tool.result', content: 'private', status: 'error' }
  ]
  writeFileSync(join(dir, 'events.jsonl'), lines.map(line => JSON.stringify(line)).join('\n') + '\n{"elapsedMs":')
  const html = readFileSync(await writeReplay(dir), 'utf8')
  expect(html).not.toContain('private')
  expect(payload(html)).toMatchObject({ skipped: 1 })
  expect(payload(html).timeline[0]).not.toHaveProperty('image')
  expect(payload(html).timeline[1].image).toBe('1001.jpg')
})

test('replay distinguishes blocked and interrupted gestures without exposing native error text', async () => {
  const dir = tempDir()
  const errors = [
    { stage: 'drawing_target', reason: 'unavailable', activeMatchesFrame: true, focusRoot: 'missing',
      baselineStage: 'focused_element', baselineDetail: 'missing', moves: 0, downs: 0, release: 'not_attempted',
      actionIndex: 1, stroke: 'first' },
    { stage: 'sample', reason: 'window_changed', activeMatchesFrame: false, pathIndex: 0, sampleIndex: 2,
      moves: 2, downs: 1, release: 'failed', request: 3, proposalRequest: 1, resumed: true, actionIndex: 2 },
    { command: 'private', stage: 'private', reason: 'private', stroke: 'private', recheckDetail: 'private',
      actionIndex: 'private', release: 'private' }
  ]
  writeFileSync(join(dir, 'events.jsonl'), errors.map((error, elapsedMs) => JSON.stringify({
    event: 'desktop.native_failure', elapsedMs, command: 'pointer_path', error: 'private', ...error
  })).join('\n'))
  const html = readFileSync(await writeReplay(dir), 'utf8')
  expect(html).not.toContain('private')
  const { timeline } = payload(html)
  expect(timeline[0]).toMatchObject({ category: 'check', title: 'Native failure · drawing target · unavailable' })
  expect(timeline[0].detail).toContain('Action 1 · pointer path · first stroke · Original window active · Focus root missing')
  expect(timeline[0].detail).toContain('Baseline focused element · missing · Moves 0 · Button downs 0 · Release not attempted')
  expect(timeline[1].detail).toContain('Request 3 · Resumed · Proposed on request 1 · Action 2')
  expect(timeline[1].detail).toContain('Active window changed · Path 1 · Sample 3 · Moves 2 · Button downs 1 · Release failed')
  expect(timeline[2].title).toBe('Native failure')
})

test('decision summaries use fixed labels even before schema validation', () => {
  const name = 'mcp__computer__computer'
  const actions = [{ kind: 'type_text', text: 'private' }, { kind: 'press_keys', combo: 'private' }, { kind: 'private' }, null]
  expect(decisionSummary([{ name, input: { batch: { actions } } }], false))
    .toBe('Proposal · type text → press keys → unknown action → unknown action')
  expect(decisionSummary([{ name: 'private', input: {} }], false)).toBe('Other tool request')
  expect(decisionSummary([{ name, invalid: 'private', input: {} }], false)).toBe('Malformed tool call')
})

test('correction replay keeps earlier references separate from live views and shows collateral changes', async () => {
  const dir = tempDir()
  const rows = [
    { event: 'desktop.reference', sourceVersion: 3, version: 7, sourceScreenshot: '048.jpg' },
    { event: 'model.request', request: 2, authMs: 0, connectMs: 460, prewarmLeadMs: 350, prepareMs: 110 },
    { event: 'visual.sample', result: 'quiet' },
    { event: 'visual.preflight', reason: 'tooltip', outcome: 'retain' },
    { event: 'desktop.edit', status: 'compared', evidence: {
      changed: 120, outside: 45, preserve: [{ changed: 10 }], targets: [{ text: 'private' }]
    } }
  ]
  writeFileSync(join(dir, 'events.jsonl'), rows.map((r, elapsedMs) => JSON.stringify({ ...r, elapsedMs })).join('\n'))
  const { timeline } = payload(readFileSync(await writeReplay(dir), 'utf8'))
  expect(timeline).toHaveLength(4)
  expect(timeline[0].detail).toContain('048.jpg')
  expect(timeline[0]).not.toHaveProperty('image')
  expect(timeline[1].detail).toContain('Auth 0 ms · Connect 460 ms · Prewarm lead 350 ms · Prepare 110 ms')
  expect(timeline[2].title).toBe('Retaining decision')
  expect(timeline[3].detail).toContain('45 outside targets · Protected area changed')
  expect(JSON.stringify(timeline)).not.toContain('private')
})
