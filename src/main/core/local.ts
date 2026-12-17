import { ipcMain, powerMonitor, screen, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { CoreReceipt, CoreSnapshot } from '@shared/core'
import type { ComputerWait } from '@shared/computer'
import type { StreamEvent } from '@shared/types'
import { coreCommand, pointMarks } from './admission'
import type { WindowInfo } from '../computer/platform/types'
import type { CoreExecutor } from './contracts'
import { createCoreController } from './controller'
import { createOrb } from './orb'

const disabled: CoreSnapshot = { enabled: false, seq: 0, runs: [] }
const refused = { ok: false, error: { tag: 'InvalidInput', message: 'Use the local Tomo window.' } }

/** These channels never enter the shared remote dispatcher or its event log. */
export const installCore = (renderer: URL, options?: {
  execute: CoreExecutor
  discard: (id: string) => void
  headless: boolean
  open: () => void
  desktopActive: (on: boolean) => void
}) => {
  let orb: ReturnType<typeof createOrb> | undefined
  const clients = new Set<WebContents>()
  const files = new Map<string, string[]>()
  const marks = pointMarks()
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
    if (orb?.available() && trusted(orb.win.webContents)) orb.win.webContents.send('chat:event', event)
  }

  let desktop: string | undefined
  let pending: ReturnType<typeof setTimeout> | undefined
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
    if (previous !== desktop) options?.desktopActive(!!desktop)
    // Coalesce token bursts. A late subscriber can always ask for the latest full state.
    pending ??= setTimeout(() => {
      pending = undefined
      const view = controller?.snapshot()
      if (view) for (const wc of clients) if (trusted(wc)) wc.send('core:event', view)
    }, 16)
  }
  const controller = options && createCoreController({
    execute: attempt => {
      const first = attempt.attachmentIds[0]
      return options.execute(first ? { ...attempt, targetWindow: marks.target(first) } : attempt)
    },
    publish,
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
  ipcMain.on('core:open', e => {
    if (e.senderFrame === e.sender.mainFrame && trusted(e.sender)) options.open()
  })
  const invalidate = () => {
    marks.clear()
    controller.stopDesktop()
  }
  screen.on('display-removed', invalidate)
  screen.on('display-metrics-changed', invalidate)
  powerMonitor.on('suspend', invalidate)
  powerMonitor.on('lock-screen', invalidate)
  return {
    attach,
    launch() {
      orb = createOrb(renderer, options.headless, controller.stopDesktop)
      attach(orb.win)
    },
    orb: () => orb?.available() ? orb.win : undefined,
    active: () => !!desktop,
    fromOrb: (event?: IpcMainInvokeEvent) => !!event && local(event) && orb?.available() && event.sender === orb.win.webContents,
    owns: (wait: ComputerWait) => !!wait && wait.sessionId === desktop,
    point(event: Extract<StreamEvent, { type: 'point' }>, fromOrb: boolean, target?: WindowInfo) {
      orb?.point(event.active)
      if (!fromOrb) return
      if (event.attachments.length) {
        if (!target?.process || (!target.id && !target.title)) {
          for (const file of event.attachments) options.discard(file.id)
          return sendOrb({ type: 'point', active: false, attachments: [], error: 'Could not identify the window. Point at the target again.' })
        }
        marks.remember(event.attachments.map(file => file.id), target)
      }
      sendOrb(event)
    },
    sendOrb,
    stopDesktop: controller.stopDesktop,
    dispose() {
      controller.dispose()
      options.desktopActive(false)
      clearTimeout(pending)
      screen.off('display-removed', invalidate)
      screen.off('display-metrics-changed', invalidate)
      powerMonitor.off('suspend', invalidate)
      powerMonitor.off('lock-screen', invalidate)
    }
  }
}
