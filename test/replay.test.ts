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

test('decision summaries use fixed labels even before schema validation', () => {
  const name = 'mcp__computer__computer'
  const actions = [{ kind: 'type_text', text: 'private' }, { kind: 'press_keys', combo: 'private' }, { kind: 'private' }, null]
  expect(decisionSummary([{ name, input: { batch: { actions } } }], false))
    .toBe('Proposal · type text → press keys → unknown action → unknown action')
  expect(decisionSummary([{ name: 'private', input: {} }], false)).toBe('Other tool request')
  expect(decisionSummary([{ name, invalid: 'private', input: {} }], false)).toBe('Malformed tool call')
})
