// Every `Api` method that returns a promise is a call to main's handler by the same name
// (`ns:method`, main/ipc.ts). The window's bridge (preload/index.ts) and a browser's (lib/web.ts)
// build those forwarders from this table, then put their own few methods on top.
// Only preload/index.ts may import it among the preloads: a module the sandboxed preloads shared
// would be split into a chunk of its own, and each of them must stay one file.
import type { Api as LocalApi } from './types'

// Core has no remote forwarding surface. Its preload methods are local only.
type Api = Omit<LocalApi, 'core'>

type Calls<T> = { [K in keyof T]: T[K] extends (...args: never[]) => Promise<unknown> ? K : never }[keyof T]
type Forwards = { [N in keyof Api]: Pick<Api[N], Calls<Api[N]>> }

/** Each namespace lists exactly its promise methods: one missing or one too many fails typecheck. */
export const CALLS: { [N in keyof Api]: Record<Calls<Api[N]>, true> } = {
  sessions: { list: true, markRead: true, create: true, get: true, rename: true, remove: true, update: true, fork: true, exportLog: true },
  groups: { memory: true, changeMemory: true, create: true, update: true, archive: true, newTopic: true, send: true, continue: true, retry: true, stop: true },
  bots: { list: true, chat: true, reportArtifacts: true, update: true, create: true, remove: true, setPrimary: true, stopApproving: true, approve: true, presence: true },
  jobs: { list: true, primary: true, send: true, newTopic: true, setStatus: true, detail: true, stopApproving: true, approve: true, remove: true, settle: true },
  skills: { list: true, demonstrate: true, draft: true, save: true, remove: true },
  asks: { list: true, answer: true, secrets: true, removeSecret: true },
  schedules: { list: true, cancel: true },
  memory: { get: true, add: true, edit: true, purge: true, versions: true, clear: true, restore: true, reconcile: true },
  chat: { send: true, edit: true, regenerate: true, continue: true, stop: true, switchBranch: true, linesSince: true },
  attachments: { add: true, addVideoFile: true, discard: true, saveAs: true, setAnalysis: true },
  mcp: { list: true, create: true, update: true, remove: true, import: true, test: true, setBot: true, openFile: true },
  settings: { models: true, get: true, update: true, openConfigFile: true, deleteAllData: true },
  chatgpt: { signIn: true, cancel: true, signOut: true },
  stt: { microphone: true, transcribe: true },
  artifacts: { publish: true },
  browser: { attach: true, screenshot: true, capture: true, elementAt: true, screencast: true, shown: true, saveRecording: true, recordReply: true },
  computer: { supported: true, waiting: true, snapshot: true, answer: true, approve: true, teachDone: true, setMode: true, point: true },
  usage: { get: true, cancelPause: true },
  appWindow: {},
  updates: { get: true, check: true, download: true, install: true },
  remote: { status: true, newCode: true, retry: true }
}

/** Every call in the table as `call('ns:method', ...args)`: plain objects, as contextBridge copies only own keys. */
export const forward = (call: (channel: string, ...args: unknown[]) => Promise<unknown>): Forwards =>
  Object.fromEntries(
    Object.entries(CALLS).map(([ns, methods]) => [
      ns,
      Object.fromEntries(Object.keys(methods).map((m) => [m, (...args: unknown[]) => call(`${ns}:${m}`, ...args)]))
    ])
  ) as Forwards
