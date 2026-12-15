// A read owns an unattached view until extraction finishes. Only the built-in browser's
// partition (cookies, permissions and request filtering) is shared with the panel.
import type { WebContents, WebContentsView, WebContentsViewConstructorOptions } from 'electron'
import { Effect, Semaphore } from 'effect'
import { errorMessage } from '../errors'
import type { BrowserError } from './Browser'

export const BROWSER_PARTITION = 'persist:browser'
export const MAX_HIDDEN_READS = 2
export type CreateReadView = (options: WebContentsViewConstructorOptions) => WebContentsView

export const hiddenReads = (createView: CreateReadView | undefined, fail: (message: string) => BrowserError) => {
  const slots = Semaphore.makeUnsafe(MAX_HIDDEN_READS)
  const open = Effect.try({
    try: () => {
      if (!createView) throw new Error('Background browser unavailable')
      return createView({
        webPreferences: {
          partition: BROWSER_PARTITION,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          disableDialogs: true,
          backgroundThrottling: false
        }
      })
    },
    catch: (cause) => fail(`Opening a background page: ${errorMessage(cause)}`)
  })
  return <A>(use: (wc: WebContents) => Effect.Effect<A, BrowserError>) =>
    slots.withPermit(Effect.acquireUseRelease(
      open,
      (view) => Effect.gen(function* () {
        // Give responsive pages a normal layout without mounting or focusing the view.
        view.setBounds({ x: 0, y: 0, width: 1280, height: 800 })
        const wc = view.webContents
        wc.setAudioMuted(true)
        wc.setWindowOpenHandler(() => ({ action: 'deny' }))
        const webOnly = (event: Electron.Event, url: string) => {
          if (!/^https?:\/\//i.test(url)) event.preventDefault()
        }
        wc.on('will-navigate', webOnly)
        wc.on('will-redirect', webOnly)
        return yield* use(wc)
      }),
      (view) => Effect.sync(() => {
        if (!view.webContents.isDestroyed()) view.webContents.close()
      })
    ))
}
