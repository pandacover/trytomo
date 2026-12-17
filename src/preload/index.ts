import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Api, BrowserEvent, IpcResult, StreamEvent, UpdateState } from '@shared/types'
import type { UsageEvent } from '@shared/usage'
import type { CoreEvent } from '@shared/core'
import { forward } from '@shared/calls'

/** Unwraps the main process's `IpcResult`, rethrowing failures with their tag. */
const call = async <A>(channel: string, ...args: unknown[]): Promise<A> => {
  const result = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<A>
  if (result.ok) return result.value
  const error = new Error(result.error.message)
  error.name = result.error.tag
  throw error
}

const calls = forward(call)

/** Main's events on `channel`, to a listener; returns the unsubscribe. */
const on =
  <E>(channel: string) =>
  (listener: (event: E) => void) => {
    const handler = (_event: unknown, payload: E) => listener(payload)
    ipcRenderer.on(channel, handler)
    return () => void ipcRenderer.removeListener(channel, handler)
  }

const api: Api = {
  ...calls,
  core: {
    snapshot: () => call('core:snapshot'),
    command: (input) => call('core:command', input),
    onEvent: on<CoreEvent>('core:event'),
    orbBounds: (width, height) => ipcRenderer.send('core:bounds', width, height),
    orbHits: (rects, stopSession) => ipcRenderer.send('core:hits', rects, stopSession),
    onRearm: on<void>('core:rearm'),
    removePoint: id => ipcRenderer.send('core:remove-point', id),
    retryRelease: () => call('core:retry-release'),
    openCompanion: () => ipcRenderer.send('core:open')
  },
  chat: { ...calls.chat, onEvent: on<StreamEvent>('chat:event') },
  attachments: {
    ...calls.attachments,
    addVideoFile: async (file) => {
      const path = webUtils.getPathForFile(file)
      return path ? call('attachments:addVideoFile', { path, name: file.name, mime: file.type }) : null
    },
    url: (id) => `attachment://${id}/`
  },
  appWindow: {
    setTheme: (theme, dimmed) => ipcRenderer.send('window:theme', theme, dimmed)
  },
  updates: { ...calls.updates, onEvent: on<UpdateState>('updates:event') },
  usage: { ...calls.usage, onEvent: on<UsageEvent>('usage:event') },
  remote: {
    ...calls.remote,
    here: false,
    // The window talks to main over IPC: always connected.
    onConnection: () => () => {}
  },
  browser: { ...calls.browser, onEvent: on<BrowserEvent>('browser:event') }
}

contextBridge.exposeInMainWorld('api', api)

// Keep native hit testing enabled for the whole press, including hold-to-talk drags
// that leave the visible orb before release.
declare const window: { location: { search: string }; addEventListener(name: string, fn: () => void, capture: boolean): void }
if (new URLSearchParams(window.location.search).has('coreOrb')) {
  window.addEventListener('pointerdown', () => ipcRenderer.send('core:pressed', true), true)
  for (const event of ['pointerup', 'pointercancel', 'blur'])
    window.addEventListener(event, () => ipcRenderer.send('core:pressed', false), true)
}
