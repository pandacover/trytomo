// Set-up the *.test.ts files share: temp data folders that go after each test, and the app's
// services over a fake model (the layer graph main/index.ts builds, minus Electron).
import { afterEach } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Layer } from 'effect'
import type { StreamEvent } from '../src/shared/types'
import { AppPaths } from '../src/main/services/AppPaths'
import { Attachments } from '../src/main/services/Attachments'
import { Broadcaster, Chat } from '../src/main/services/Chat'
import { Db } from '../src/main/services/Db'
import { Browser } from '../src/main/services/Browser'
import { Jobs } from '../src/main/services/Jobs'
import { SettingsStore } from '../src/main/services/SettingsStore'
import { Team } from '../src/main/services/Team'
import { Agent, type AgentDeps } from '../src/main/agent/driver'
import { ComputerUse, noOverlay, type OverlayPort, type Platform } from '../src/main/computer'
import { type Script, fakeQuery } from './fakeQuery'

/**
 * `tempDir()` makes a folder under the OS temp folder; after each test, `runtimes` are disposed and
 * the folders removed (best effort: on Windows, Bun keeps a SQLite file locked after close()).
 */
export const useTempDirs = (prefix: string) => {
  const dirs: string[] = []
  const runtimes: Array<{ dispose: () => Promise<void> }> = []
  afterEach(async () => {
    for (const r of runtimes.splice(0)) await r.dispose().catch(() => {})
    for (const d of dirs.splice(0)) {
      try {
        rmSync(d, { recursive: true, force: true })
      } catch {}
    }
  })
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }
  return { tempDir, dirs, runtimes }
}

/**
 * The app's services on `dir` over a fake model playing `script`: `providers` (the database,
 * settings, paths, the agent, attachments, computer use and `extra`), and Chat, Jobs and Team on
 * them, with every event windows would get in `events` (and passed to `onEvent`). `config` is
 * written to config.json first (null leaves the folder as it is). No browser, unless `browser`.
 */
export const makeTestApp = <X = never, XE = never, XR = never>(o: {
  dir: string
  script: Script
  config?: Record<string, unknown> | null
  computer?: { platform: Platform | null; overlay: OverlayPort }
  remember?: (fact: string) => Promise<void>
  agent?: Partial<AgentDeps>
  db?: ReturnType<typeof Db.layer>
  attachments?: typeof Attachments.layer
  extra?: Layer.Layer<X, XE, XR>
  browser?: Layer.Layer<Browser>
  onEvent?: (e: StreamEvent) => void
}) => {
  const { dir } = o
  if (o.config !== null) writeFileSync(join(dir, 'config.json'), JSON.stringify(o.config ?? { titleModel: '', memoryModel: '' }))
  const fake = fakeQuery(o.script)
  const events: StreamEvent[] = []
  const paths = AppPaths.layer(dir)
  const base = Layer.mergeAll(o.db ?? Db.layer(join(dir, 'chat.db')), SettingsStore.layer({ encrypt: (s) => s, decrypt: (s) => s }).pipe(Layer.provide(paths)), paths)
  const agent = Agent.layer({ query: fake.query, sessionsDir: join(dir, 'sessions'), chatgptToken: async () => 'chatgpt-token', cwd: dir, clientApp: 'tomo/test', ...o.agent })
  const computer = ComputerUse.layer({ ...(o.computer ?? { platform: null, overlay: noOverlay }), remember: o.remember ?? (async () => {}) })
  const extra = o.extra ?? (Layer.empty as unknown as Layer.Layer<X, XE, XR>)
  const providers = Layer.mergeAll(agent, o.attachments ?? Attachments.layer, computer, extra).pipe(Layer.provideMerge(base))
  const broadcaster = Layer.succeed(
    Broadcaster,
    Broadcaster.of({
      send: (e) => {
        events.push(e)
        o.onEvent?.(e)
      }
    })
  )
  const chat = Chat.layer.pipe(Layer.provide(providers), Layer.provide(broadcaster), Layer.provide(o.browser ?? Layer.succeed(Browser, {} as never)))
  const jobs = Jobs.layer.pipe(Layer.provideMerge(chat), Layer.provide(providers), Layer.provide(broadcaster))
  const team = Team.layer.pipe(Layer.provide(Layer.mergeAll(chat, providers)), Layer.provide(broadcaster))
  return { dir, fake, events, providers, broadcaster, chat, jobs, team }
}
