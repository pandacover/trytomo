// The page in a browser, over remote access (main/remote.ts): the `window.api` the preload gives
// Tomo's window, over the sync connection (syncClient.ts) instead of IPC. In the window `api` is
// already there, and this does nothing. Imported first (main.ts), before anything reads window.api.
import type { Api, BrowserApi, IpcResult, StreamEvent, UpdateState } from '@shared/types'
import type { Connection } from '@shared/sync'
import type { UsageEvent } from '@shared/usage'
import { SyncClient, offlineError } from './syncClient'

/**
 * This page's id, new each load: each open page follows what it started itself, and numbers its
 * calls from 1, so a reloaded page mustn't pass for the one before it.
 */
const clientId = (): string => {
  // randomUUID is only in secure contexts; the Wi-Fi's address is plain HTTP.
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

type Listener = (payload: unknown) => void
const listeners = new Map<string, Set<Listener>>()
const emit = (channel: string, payload: unknown) => {
  for (const l of listeners.get(channel) ?? []) l(payload)
}
const on =
  <E>(channel: string) =>
  (listener: (event: E) => void) => {
    const set = listeners.get(channel) ?? new Set()
    listeners.set(channel, set)
    set.add(listener as Listener)
    return () => void set.delete(listener as Listener)
  }

const connectionListeners = new Set<(s: Connection) => void>()

const makeApi = (): Api => {
  const client = clientId()
  const sync = new SyncClient({
    url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/sync`,
    client,
    onEvent: emit,
    onResync: () => emit('chat:event', { type: 'resync' } satisfies StreamEvent),
    onConnection: (s) => {
      for (const l of connectionListeners) l(s)
    },
    // The server answers an unpaired browser 401, and its pairing page on a reload.
    stillPaired: async () => (await fetch('/api/ping', { cache: 'no-store' })).status !== 401,
    onUnpaired: () => location.reload()
  })
  sync.start()
  // Back to the front, or back online: a connection that died quietly (a phone that slept) is found at once.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync.wake()
  })
  addEventListener('online', () => sync.wake())
  // Back from the browser's page cache (Back, or a tab the phone froze).
  addEventListener('pageshow', (e) => e.persisted && sync.wake())

  const call = <A>(channel: string, ...args: unknown[]): Promise<A> => sync.call<A>(channel, args)

  /** Bytes as the body, over HTTP: a file to attach, speech to write down. */
  const upload = async <A>(path: string, mime: string, data: ArrayBuffer, name?: string): Promise<A> => {
    const res = await fetch(`/api/${path}`, {
      method: 'POST',
      headers: {
        'x-tomo': '1',
        'x-tomo-client': client,
        'content-type': mime || 'application/octet-stream',
        ...(name ? { 'x-file-name': encodeURIComponent(name) } : {})
      },
      body: data
    }).catch(() => Promise.reject(offlineError()))
    if (res.status === 401) location.reload()
    const result = (await res.json().catch(() => null)) as IpcResult<A> | { error?: string } | null
    if (result && 'ok' in result) {
      if (result.ok) return result.value
      throw Object.assign(new Error(result.error.message), { name: result.error.tag })
    }
    throw new Error((result as { error?: string } | null)?.error ?? `Tomo answered ${res.status}`)
  }

  /** A download, where the window would ask where to save. */
  const download = (id: string, name: string) => {
    const a = document.createElement('a')
    a.href = `/attachments/${encodeURIComponent(id)}?download=${encodeURIComponent(name)}`
    a.download = name
    document.body.append(a)
    a.click()
    a.remove()
  }

  const atTheComputer = () => Promise.reject(new Error('The built-in browser is on the computer.'))
  const browser: BrowserApi = {
    attach: atTheComputer,
    screenshot: atTheComputer,
    capture: atTheComputer,
    elementAt: atTheComputer,
    screencast: atTheComputer,
    shown: atTheComputer,
    saveRecording: atTheComputer,
    recordReply: atTheComputer,
    reveal: atTheComputer,
    // The browser's events (it opens, a reply drives it) are for the computer's window.
    onEvent: () => () => {}
  }
  const onTheComputer = (what: string) => () => Promise.reject(new Error(what))

  return {
    sessions: {
      list: () => call('sessions:list'),
      markRead: (id) => call('sessions:markRead', id),
      create: () => call('sessions:create'),
      get: (id) => call('sessions:get', id),
      rename: (id, title) => call('sessions:rename', id, title),
      remove: (id) => call('sessions:remove', id),
      update: (id, patch) => call('sessions:update', id, patch),
      fork: (sessionId, messageId) => call('sessions:fork', sessionId, messageId),
      exportLog: (id) => call('sessions:exportLog', id)
    },
    bots: {
      list: () => call('bots:list'),
      update: (id, patch) => call('bots:update', id, patch),
      create: (patch) => call('bots:create', patch),
      remove: (id) => call('bots:remove', id),
      setPrimary: (id) => call('bots:setPrimary', id),
      stopApproving: () => call('bots:stopApproving'),
      approve: (words) => call('bots:approve', words),
      presence: () => call('bots:presence')
    },
    jobs: {
      list: () => call('jobs:list'),
      primary: () => call('jobs:primary'),
      send: (input) => call('jobs:send', input),
      newTopic: () => call('jobs:newTopic'),
      setStatus: (id, status) => call('jobs:setStatus', id, status),
      detail: (id) => call('jobs:detail', id),
      rename: (id, title) => call('jobs:rename', id, title),
      stopApproving: (id) => call('jobs:stopApproving', id),
      approve: (id, words) => call('jobs:approve', id, words),
      remove: (id) => call('jobs:remove', id),
      settle: (ids) => call('jobs:settle', ids)
    },
    skills: {
      list: () => call('skills:list'),
      draft: (input) => call('skills:draft', input),
      save: (draft) => call('skills:save', draft),
      remove: (id) => call('skills:remove', id)
    },
    asks: {
      list: () => call('asks:list'),
      answer: (id, answer) => call('asks:answer', id, answer),
      secrets: () => call('asks:secrets'),
      removeSecret: (name) => call('asks:removeSecret', name)
    },
    schedules: {
      list: (filter) => call('schedules:list', filter),
      cancel: (id) => call('schedules:cancel', id)
    },
    memory: {
      get: () => call('memory:get'),
      add: (fact) => call('memory:add', fact),
      edit: (id, fact) => call('memory:edit', id, fact),
      purge: (id) => call('memory:purge', id),
      versions: (id) => call('memory:versions', id),
      clear: () => call('memory:clear'),
      restore: (rev) => call('memory:restore', rev),
      reconcile: () => call('memory:reconcile')
    },
    chat: {
      send: (input) => call('chat:send', input),
      edit: (input) => call('chat:edit', input),
      regenerate: (input) => call('chat:regenerate', input),
      continue: (input) => call('chat:continue', input),
      stop: (messageId) => call('chat:stop', messageId),
      switchBranch: (input) => call('chat:switchBranch', input),
      linesSince: (messageId, fromIndex) => call('chat:linesSince', messageId, fromIndex),
      onEvent: on<StreamEvent>('chat:event')
    },
    attachments: {
      add: (input) => upload('upload', input.mime, input.data, input.name),
      // There is no path on disk here: the page reads the file and uploads it like any other.
      addVideoFile: async () => null,
      discard: (id) => call('attachments:discard', id),
      saveAs: async (id, name) => {
        download(id, name)
        return null
      },
      setAnalysis: (id, analysis) => call('attachments:setAnalysis', id, analysis),
      url: (id) => `/attachments/${encodeURIComponent(id)}`
    },
    mcp: {
      list: () => call('mcp:list'),
      create: (input) => call('mcp:create', input),
      update: (id, input) => call('mcp:update', id, input),
      remove: (id) => call('mcp:remove', id),
      import: (text) => call('mcp:import', text),
      test: (id) => call('mcp:test', id),
      setBot: (id, botId, on) => call('mcp:setBot', id, botId, on),
      openFile: () => call('mcp:openFile')
    },
    settings: {
      get: () => call('settings:get'),
      update: (patch) => call('settings:update', patch),
      openConfigFile: () => call('settings:openConfigFile')
    },
    chatgpt: {
      signIn: () => call('chatgpt:signIn'),
      cancel: () => call('chatgpt:cancel'),
      signOut: () => call('chatgpt:signOut')
    },
    stt: {
      // The browser asks for the microphone itself, when the recorder opens it.
      microphone: async () => true,
      transcribe: (audio, mime) => upload('transcribe', mime, audio)
    },
    artifacts: {
      // Main names artifact://view/<id>, the window's scheme; here the server has it at /artifact/<id>.
      publish: async (html) => (await call<string>('artifacts:publish', html)).replace(/^artifact:\/\/view\//, '/artifact/')
    },
    // No window around the page here.
    appWindow: { setTheme: () => {} },
    updates: {
      get: () => call('updates:get'),
      check: () => call('updates:check'),
      download: () => call('updates:download'),
      install: () => call('updates:install'),
      onEvent: on<UpdateState>('updates:event')
    },
    usage: {
      get: () => call('usage:get'),
      refresh: () => call('usage:refresh'),
      cancelPause: (messageId) => call('usage:cancelPause', messageId),
      share: (keys, window) => call('usage:share', keys, window),
      jobShare: (jobId) => call('usage:jobShare', jobId),
      onEvent: on<UsageEvent>('usage:event')
    },
    // Remote access's own settings are the computer's; here Settings says so.
    remote: {
      here: true,
      status: onTheComputer('Remote access is set up on the computer.'),
      newCode: onTheComputer('Remote access is set up on the computer.'),
      retry: onTheComputer('Remote access is set up on the computer.'),
      onConnection: (listener) => {
        connectionListeners.add(listener)
        listener(sync.connection)
        return () => void connectionListeners.delete(listener)
      }
    },
    computer: {
      supported: () => call('computer:supported'),
      waiting: () => call('computer:waiting'),
      approve: (id, approved) => call('computer:approve', id, approved),
      teachDone: (id) => call('computer:teachDone', id),
      setMode: (sessionId, messageId, mode) => call('computer:setMode', sessionId, messageId, mode),
      point: () => call('computer:point')
    },
    browser
  }
}

if (!('api' in window)) {
  ;(window as { api?: Api }).api = makeApi()
  document.documentElement.dataset.remote = ''
}
