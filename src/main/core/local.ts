import { ipcMain, powerMonitor, screen, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { CoreReceipt, CoreSnapshot } from '@shared/core'
import type { ComputerWait } from '@shared/computer'
import type { StreamEvent } from '@shared/types'
import { coreCommand, pointMarks } from './admission'
import type { WindowInfo } from '../computer/platform/types'
import type { CoreExecutor } from './contracts'
import { createCoreController } from './controller'
import type { DesktopPriority } from '../computer'
import { coreFeed } from './feed'
import { createOrb } from './orb'

const disabled: CoreSnapshot = { enabled: false, seq: 0, runs: [] }
const refused = { ok: false, error: { tag: 'InvalidInput', message: 'Use the local Tomo window.' } }

/** These channels never enter the shared remote dispatcher or its event log. */
export const installCore = (renderer: URL, options?: {
  execute: CoreExecutor
  priority: DesktopPriority
  discard: (id: string) => void
  headless: boolean
  open: () => void
  desktopActive: (on: boolean) => boolean
  invalidatePoint: () => void
}) => {
  let orb: ReturnType<typeof createOrb> | undefined
  const clients = new Set<WebContents>()
  const files = new Map<string, string[]>()
  let shortcut = false
  const trusted = (wc: WebContents) => {
    if (!clients.has(wc) || wc.isDestroyed()) return false
    if (!URL.canParse(wc.getURL())) return false
    const url = new URL(wc.getURL())
    return url.protocol === renderer.protocol && url.host === renderer.host && url.pathname === renderer.pathname
  }
  const local = (e: IpcMainInvokeEvent) => trusted(e.sender) && e.senderFrame === e.sender.mainFrame
  const attach = (win: BrowserWindow) => {
    const wc = win.webContents
    clients.add(wc)
    wc.once('destroyed', () => clients.delete(wc))
  }
  const sendOrb = (event: StreamEvent) => {
    if (orb && !orb.win.isDestroyed() && (event.type === 'point' || orb.available()) && trusted(orb.win.webContents))
      orb.win.webContents.send('chat:event', event)
  }

  const marks = pointMarks(Date.now, options?.discard, expiredId => {
    sendOrb({ type: 'point', active: false, attachments: [], expiredId })
  })
  let desktop: string | undefined
  const feed = coreFeed((): CoreSnapshot => controller?.snapshot() ?? disabled, event => {
    const wc = orb && !orb.win.isDestroyed() && orb.win.webContents
    if (wc && trusted(wc)) wc.send('core:event', event)
  })
  const publish = (snapshot: CoreSnapshot) => {
    const previous = desktop
    desktop = undefined
    for (const run of snapshot.runs) {
      if (run.kind !== 'desktop') continue
      if (['running', 'correcting', 'stopping'].includes(run.status)) desktop = run.sessionId
      else if (files.has(run.sessionId)) {
        for (const id of files.get(run.sessionId)!) {
          marks.release(id)
          options?.discard(id)
        }
        files.delete(run.sessionId)
      }
    }
    if (previous !== desktop) {
      orb?.clearStop()
      shortcut = !!options?.desktopActive(!!desktop)
      if (desktop) sendOrb({ type: 'computerShortcut', registered: shortcut })
    }
    feed.refresh()
  }
  const controller = options && createCoreController({
    execute: async attempt => {
      if (attempt.kind === 'desktop' && !shortcut && !await orb?.waitForStop(attempt.sessionId, attempt.signal))
        throw new Error('The Stop shortcut and on-screen Stop button are unavailable. No action was started.')
      const first = attempt.attachmentIds[0]
      return options.execute(first ? { ...attempt, targetWindow: marks.target(first) } : attempt)
    },
    publish, stream: feed.stream, priority: options.priority,
    canStart: input => input.mode === 'desktop' && !orb?.available()
      ? 'Desktop controls are unavailable.' : marks.claim(input)
  })
  ipcMain.handle('core:snapshot', e => local(e) ? { ok: true, value: controller?.snapshot() ?? disabled } : refused)
  ipcMain.handle('core:command', (e, raw) => {
    if (!local(e)) return refused
    const parsed = coreCommand.safeParse(raw)
    const input = parsed.data
    if (!controller || !input) return { ok: true, value: {
      commandId: input?.commandId ?? '', status: 'denied', reason: controller ? 'Invalid Core command.' : 'Core is disabled.'
    } satisfies CoreReceipt }
    const receipt = controller.command(input)
    if (receipt.status === 'accepted' && receipt.sessionId && input.kind === 'start' && input.attachmentIds?.length)
      files.set(receipt.sessionId, input.attachmentIds)
    return { ok: true, value: receipt }
  })
  if (!controller || !options) return { attach }
  ipcMain.handle('core:retry-release', async e => {
    if (!local(e) || !orb?.available() || e.sender !== orb.win.webContents) return refused
    return { ok: true, value: await options.priority.retryRelease() }
  })
  ipcMain.on('core:open', e => {
    if (e.senderFrame === e.sender.mainFrame && trusted(e.sender)) options.open()
  })
  ipcMain.on('core:remove-point', (e, key) => {
    if (orb && !orb.win.isDestroyed() && e.sender === orb.win.webContents && e.senderFrame === e.sender.mainFrame &&
        trusted(e.sender) && typeof key === 'string') marks.remove(key)
  })
  const invalidate = () => {
    controller.stopDesktop()
    options.invalidatePoint()
    marks.clear()
  }
  screen.on('display-added', invalidate)
  screen.on('display-removed', invalidate)
  screen.on('display-metrics-changed', invalidate)
  powerMonitor.on('suspend', invalidate)
  powerMonitor.on('lock-screen', invalidate)
  return {
    attach,
    launch() {
      orb = createOrb(renderer, options.headless, invalidate)
      attach(orb.win)
    },
    orb: () => orb?.available() ? orb.win : undefined,
    active: () => !!desktop,
    fromOrb: (event?: IpcMainInvokeEvent) => !!event && local(event) && orb?.available() && event.sender === orb.win.webContents,
    owns: (wait: ComputerWait) => !!wait && wait.sessionId === desktop,
    point(event: Extract<StreamEvent, { type: 'point' }>, fromOrb: boolean, target?: WindowInfo) {
      orb?.point(event.active)
      if (!fromOrb) return
      if (event.active) marks.clear()
      if (event.attachments.length) {
        if (!orb?.available() || event.error || !target?.process || (!target.id && !target.title)) {
          for (const file of event.attachments) options.discard(file.id)
          return sendOrb({ ...event, active: false, attachments: [], error: 'Could not identify the window. Point at the target again.' })
        }
        marks.remember(event.attachments.map(file => file.id), target)
      }
      sendOrb(event)
    },
    sendOrb,
    stopDesktop: controller.stopDesktop,
    dispose() {
      controller.dispose()
      options.invalidatePoint()
      marks.clear()
      for (const ids of files.values()) for (const id of ids) {
        marks.release(id)
        options.discard(id)
      }
      files.clear()
      options.desktopActive(false)
      feed.dispose()
      screen.off('display-added', invalidate)
      screen.off('display-removed', invalidate)
      screen.off('display-metrics-changed', invalidate)
      powerMonitor.off('suspend', invalidate)
      powerMonitor.off('lock-screen', invalidate)
    }
  }
}
