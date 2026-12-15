import { BaseWindow, powerMonitor, screen, WebContentsView, type BrowserWindow } from 'electron'

const page = `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  body { margin: 0; background: #232326 }
  button { display: flex; align-items: center; justify-content: center; gap: 9px; width: 100%; height: 100vh;
    border: 0; background: transparent; color: white; font: 500 13px system-ui; cursor: pointer }
  button::before { content: ''; width: 9px; height: 9px; border-radius: 50%; background: #ff635f }
  button::after { content: 'Preparing…' }
  strong { order: 1; padding: 4px 10px; border-radius: 6px; background: #48484e }
  button:hover strong { background: #64646c }
</style>
<button aria-label="Stop recording clicks and return to Tomo"><strong>Stop</strong></button>`

/** Keep the indicator out of BrowserWindow.getAllWindows(), which enumerates Tomo's chat windows. */
export const showRecordingIndicator = (win: BrowserWindow, stop: () => void) => {
  const area = screen.getDisplayMatching(win.getBounds()).workArea
  const width = 216, height = 44
  const indicator = new BaseWindow({
    width, height, x: area.x + area.width - width - 16, y: area.y + 16,
    title: 'Tomo — Recording clicks', backgroundColor: '#232326',
    show: false, frame: false, resizable: false, minimizable: false, maximizable: false,
    alwaysOnTop: true, skipTaskbar: true, acceptFirstMouse: true
  })
  let view: WebContentsView | undefined
  let dismissed = false
  const interrupt = () => {
    if (!dismissed) stop()
  }
  const dismiss = () => {
    if (dismissed) return
    dismissed = true
    powerMonitor.removeListener('lock-screen', interrupt)
    powerMonitor.removeListener('suspend', interrupt)
    if (!indicator.isDestroyed()) indicator.destroy()
    // BaseWindow doesn't dispose the web contents of its child views.
    if (view && !view.webContents.isDestroyed()) view.webContents.close()
  }
  const finish = () => {
    if (dismissed) return
    dismiss()
    stop()
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  try {
    indicator.setAlwaysOnTop(true, 'screen-saver')
    indicator.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    view = new WebContentsView({ webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, devTools: false
    } })
    indicator.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width, height })
    const contents = view.webContents
    indicator.once('closed', finish)
    indicator.once('hide', interrupt)
    indicator.once('minimize', interrupt)
    powerMonitor.once('lock-screen', interrupt)
    powerMonitor.once('suspend', interrupt)
    contents.once('render-process-gone', finish)
    contents.once('unresponsive', finish)
    contents.once('destroyed', finish)
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('before-mouse-event', (_, mouse) => {
      if (mouse.type === 'mouseUp' && mouse.button === 'left') finish()
    })
    contents.on('before-input-event', (_, input) => {
      if (input.type === 'keyDown' && ['Enter', ' ', 'Escape'].includes(input.key)) finish()
    })
    const ready = contents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page)).then(() => {
      if (!dismissed) indicator.showInactive()
    })
    const recording = async () => {
      if (!dismissed) await contents.insertCSS('button::after { content: "Recording clicks" }')
    }
    return { ready, dismiss, recording }
  } catch (e) {
    dismiss()
    throw e
  }
}
