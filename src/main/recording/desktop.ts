import { BrowserWindow, dialog, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { DemonstrationAction, DemonstrationStatus } from '@shared/skills'
import type { ComputerUseApi } from '../computer'
import { Demonstration } from './session'
import { showRecordingIndicator } from './indicator'

const idle: DemonstrationStatus = { phase: 'idle', count: 0, skipped: 0 }

/** No webviews, overlays, subframes or paired devices can request a desktop recording. */
export const desktopDemonstrations = (computer: ComputerUseApi, renderer: URL) => {
  const trusted = new WeakSet<WebContents>()
  let active: { owner: WebContents; session: Demonstration } | null = null
  let prompting: { owner: WebContents } | null = null
  let closed = false
  const discard = () => {
    active?.session.finish(false)
    active = null
  }
  const attach = (owner: WebContents) => {
    trusted.add(owner)
    const end = () => {
      if (prompting?.owner === owner) prompting = null
      if (active?.owner === owner) discard()
    }
    owner.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) end()
    })
    owner.on('render-process-gone', end)
    owner.once('destroyed', end)
  }
  const invoke = async (event: IpcMainInvokeEvent, action: DemonstrationAction): Promise<DemonstrationStatus> => {
    if (closed) return idle
    const owner = event.sender
    const win = BrowserWindow.fromWebContents(owner)
    if (!win || !trusted.has(owner) || !event.senderFrame || event.senderFrame !== owner.mainFrame)
      throw new Error('Use the Tomo desktop window to record a demonstration.')
    const source = new URL(event.senderFrame.url)
    if (source.protocol !== renderer.protocol || source.host !== renderer.host || source.pathname !== renderer.pathname)
      throw new Error('Open the main Tomo window to record a demonstration.')
    if (active && active.owner !== owner) throw new Error('A demonstration is already open in another window.')
    if (action === 'status') return active?.session.status() ?? idle
    if (action === 'review' || action === 'discard') {
      if (prompting?.owner === owner) prompting = null
      const result = active?.session.finish(action === 'review') ?? idle
      active = null
      return result
    }
    if (action !== 'start' || active || prompting || !win.isFocused()) throw new Error('Start a new demonstration in the active Tomo window.')
    const frame = event.senderFrame
    const request = prompting = { owner }
    try {
      const answer = await dialog.showMessageBox(win, {
        type: 'question', message: 'Record clicks in other apps?',
        detail: 'Tomo will read app names and control labels from your left clicks for up to 10 minutes. Labels can include private information. Avoid sensitive tasks. Keystrokes, field values and screenshots are excluded. Steps stay in memory on this computer until you review or discard them.',
        buttons: ['Cancel', 'Start recording'], defaultId: 0, cancelId: 0
      })
      if (answer.response !== 1 || closed || prompting !== request || owner.isDestroyed() || win.isDestroyed() || owner.mainFrame !== frame) return idle
      let hide: (() => void) | undefined
      const stop = () => session.stop('Recording stopped.')
      const release = computer.demonstrate(stop)
      if (!release) throw new Error('Finish the current computer task or Point session before recording.')
      const session = new Demonstration(() => { release(); hide?.() })
      active = { owner, session }
      try {
        const indicator = showRecordingIndicator(win, stop)
        hide = indicator.dismiss
        await indicator.ready
        if (active?.session !== session) return idle
        await session.start()
        await indicator.recording()
        return active?.session === session ? session.status() : idle
      } catch (e) {
        if (active?.session === session) discard()
        throw e
      }
    } finally {
      if (prompting === request) prompting = null
    }
  }
  const dispose = () => {
    closed = true
    prompting = null
    discard()
  }
  return { attach, invoke, dispose }
}
