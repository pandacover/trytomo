// Use the actual Pill controller. Substitute every external effect, including model transport.
import { strict as assert } from 'node:assert'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Pill, type PillState } from '../../../src/main/pill/controller'
import { appLauncher } from '../../../src/main/pill/apps'
import { fakeApi, text } from '../../../test/fakeResponses'
import prior from '../incremental/clips.json'
import extra from '../accuracy/clips.json'
import single from '../app-index/extra.json'
import apps from './apps.json'

interface Speech { kind: 'partial' | 'final'; text: string; ms: number }
const sessionsDir = mkdtempSync(join(tmpdir(), 'tomo-direct-'))
async function route(events: Speech[], early: boolean) {
  const api = fakeApi(text('Simulated reply'))
  const actions: { name: string; ms: number; partial: boolean }[] = []
  let current: Speech
  let state!: PillState
  let token = 0
  const fake = appLauncher('win32', {
    discover: async () => apps.map((name, i) => ({ name, id: String(i) })),
    async launch(id) { actions.push({ name: apps[Number(id)]!, ms: current.ms, partial: current.kind === 'partial' }) }
  })
  const pill = new Pill({
    shortcut: 'F8', backend: 'moonshine',
    apps: { targets: await fake.discoverTargets(), launch: fake.launchApp, early },
    request: () => ({
      auth: { kind: 'apiKey', key: 'fake' }, fetch: api.fetch, sessionsDir,
      permissions: { input: true, screenshots: true }, signal: new AbortController().signal,
      checkTarget: () => true, open: async () => ({
        platform: 'windows', async close() {},
        async perform(action) {
          assert.equal(action.kind, 'look_at_screen')
          return { width: 2, height: 2, mimeType: 'image/png', data: 'YWJj' }
        }
      })
    }),
    window: async () => true, display(next) { state = next }, audio(_, id) { token = id }
  })
  pill.reviewVoice(false)
  pill.listen()
  try {
    for (const event of events) {
      if (!early && event.kind === 'partial') continue
      current = event
      pill.speech(token, event.kind, event.text)
      await Bun.sleep(0)
      for (let i = 0; state.busy && i < 500; i++) await Bun.sleep(2)
      assert(!state.busy)
      if (event.kind === 'partial') assert.equal(api.requests.length, 0)
    }
    assert(actions.length <= 1 && api.requests.length <= 1)
    return { action: actions[0], requests: api.requests.length, error: state.error }
  } finally { await pill.close() }
}

try {
  const clips = [...prior, ...extra]
  const rows: { file: string; events: Speech[] }[] = JSON.parse(readFileSync(process.argv[2] ?? join(import.meta.dir, 'events.json'), 'utf8'))
  assert.equal(rows.length, clips.length)
  for (const early of [false, true]) {
    let correct = 0, beforeEnd = 0, wrong = 0, unwanted = 0, mismatches = 0, withheld = 0, continued = 0
    for (const [i, row] of rows.entries()) {
      const clip = clips[i]!
      assert.equal(clip.file, row.file)
      const { action, error, requests } = await route(row.events, early)
      if (error) {
        assert.match(error, /early launch/)
        mismatches++
      }
      if (clip.group === 'compound') {
        if (action?.name === clip.target) {
          correct++
          if (error) withheld++
          if (requests > 0) continued++
          if (action.ms < clip.end_ms) beforeEnd++
        } else if (action) wrong++
      } else if (action) {
        unwanted++
        console.log('Challenge launch', clip.file, clip.group, action)
      }
      if (i === 0 || i === 24) console.log(clip.file, action, row.events.at(-1))
    }
    console.log({ early, correct, beforeEnd, wrong, unwanted, mismatches, withheld, continued })
  }
  let direct = 0, wrong = 0
  for (const clip of single) {
    const { action, requests } = await route([{ kind: 'final', text: clip.indexed, ms: 0 }], false)
    if (action) {
      assert.equal(requests, 0)
      if (action.name === clip.target) direct++
      else wrong++
    }
  }
  console.log({ direct, wrong })
} finally {
  rmSync(sessionsDir, { recursive: true, force: true })
}
