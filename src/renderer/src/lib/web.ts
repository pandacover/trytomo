// The page in a browser, over remote access (main/remote.ts): the `window.api` the preload gives
// Tomo's window, over the sync connection (syncClient.ts) instead of IPC. In the window `api` is
// already there, and this does nothing. Imported first (main.ts), before anything reads window.api.
import type { Api, IpcResult, StreamEvent, UpdateState } from '@shared/types'
import { forward } from '@shared/calls'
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
    stillPaired: async () => (await fetch('/api/ping', { cache: 'no-store', signal: AbortSignal.timeout(8000) })).status !== 401,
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

  const calls = forward(call)
  const refused = (what: string) => forward(() => Promise.reject(new Error(what)))

  return {
    ...calls,
    chat: { ...calls.chat, onEvent: on<StreamEvent>('chat:event') },
    attachments: {
      ...calls.attachments,
      add: (input) => upload('upload', input.mime, input.data, input.name),
      // There is no path on disk here: the page reads the file and uploads it like any other.
      addVideoFile: async () => null,
      saveAs: async (id, name) => {
        download(id, name)
        return null
      },
      url: (id) => `/attachments/${encodeURIComponent(id)}`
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
    updates: { ...calls.updates, onEvent: on<UpdateState>('updates:event') },
    usage: { ...calls.usage, onEvent: on<UsageEvent>('usage:event') },
    // Remote access's own settings are the computer's; here Settings says so.
    remote: {
      ...refused('Remote access is set up on the computer.').remote,
      here: true,
      onConnection: (listener) => {
        connectionListeners.add(listener)
        listener(sync.connection)
        return () => void connectionListeners.delete(listener)
      }
    },
    browser: {
      ...refused('The built-in browser is on the computer.').browser,
      // The browser's events (it opens, a reply drives it) are for the computer's window.
      onEvent: () => () => {}
    }
  }
}

/**
 * Added to a phone's home screen, Tomo opens full screen like an app (the server's manifest), with
 * its own icon, and the status bar in the canvas's colour.
 */
const installable = () => {
  const head = document.head
  const add = (tag: string, attrs: Record<string, string>) => head.append(Object.assign(document.createElement(tag), attrs))
  add('link', { rel: 'manifest', href: '/manifest.webmanifest' })
  add('link', { rel: 'apple-touch-icon', href: '/icon.png' })
  add('meta', { name: 'apple-mobile-web-app-capable', content: 'yes' })
  add('meta', { name: 'mobile-web-app-capable', content: 'yes' })
  add('meta', { name: 'apple-mobile-web-app-title', content: 'Tomo' })
  add('meta', { name: 'apple-mobile-web-app-status-bar-style', content: 'default' })
  add('meta', { name: 'theme-color', content: '#fdfcfc', media: '(prefers-color-scheme: light)' })
  add('meta', { name: 'theme-color', content: '#0f0f10', media: '(prefers-color-scheme: dark)' })
}

if (!('api' in window)) {
  ;(window as { api?: Api }).api = makeApi()
  document.documentElement.dataset.remote = ''
  installable()
}
