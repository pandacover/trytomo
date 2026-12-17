import { BrowserWindow, ipcMain, screen, type Rectangle } from 'electron'
import { join } from 'node:path'
import { markOverlayWindow } from '../computer/overlay'

/** Keep transparent space click-through, including platforms without mouse forwarding. */
export const createOrb = (url: URL, headless: boolean, lost: () => void) => {
  const win = new BrowserWindow({
    show: false, transparent: true, frame: false, hasShadow: false, skipTaskbar: true,
    focusable: true, acceptFirstMouse: true, movable: false, resizable: false,
    fullscreenable: false, backgroundColor: '#00000000', autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'), sandbox: true, nodeIntegration: false,
      contextIsolation: true, backgroundThrottling: false
    }
  })
  markOverlayWindow(win)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setContentProtection(true)
  win.setIgnoreMouseEvents(true)
  let size = { width: 480, height: 140 }
  let hits: Rectangle[] = []
  let pressed = false
  let taking = false
  let pointing = false
  let ready = false
  let responsive = false
  let stopSession: string | undefined
  let requiredStop: string | undefined
  let onStopReady: (() => void) | undefined
  const available = () => ready && responsive && !pointing && !win.isDestroyed() && (headless || win.isVisible())
  const place = () => {
    const area = screen.getPrimaryDisplay().workArea
    const width = Math.min(size.width, area.width)
    const height = Math.min(size.height, area.height)
    win.setBounds({ width, height, x: area.x + Math.floor((area.width - width) / 2), y: area.y })
  }
  const check = () => {
    if (win.isDestroyed()) return
    const b = win.getBounds()
    const p = screen.getCursorScreenPoint()
    const x = p.x - b.x
    const y = p.y - b.y
    const take = !pointing && (pressed || hits.some(r => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height))
    if (taking === take) return
    taking = take
    win.setIgnoreMouseEvents(!take)
  }
  const fromOrb = (e: Electron.IpcMainEvent) =>
    !win.isDestroyed() && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame
  ipcMain.on('core:bounds', (e, width, height) => {
    if (!fromOrb(e) || !Number.isFinite(width) || !Number.isFinite(height)) return
    size = { width: Math.max(1, Math.min(850, Math.ceil(width))), height: Math.max(1, Math.min(800, Math.ceil(height))) }
    place()
  })
  ipcMain.on('core:hits', (e, rects, stop) => {
    if (!fromOrb(e) || !responsive || !Array.isArray(rects)) return
    hits = rects.slice(0, 64).filter(r => r && r.width > 0 && r.height > 0 && [r.x, r.y, r.width, r.height].every(Number.isFinite))
    if (!hits.length) return reset()
    ready = true
    stopSession = typeof stop === 'string' ? stop : undefined
    show()
    check()
    if (requiredStop && requiredStop !== stopSession) lost()
    onStopReady?.()
  })
  ipcMain.on('core:pressed', (e, down) => {
    if (fromOrb(e)) pressed = down === true
  })
  place()
  const watch = setInterval(check, 32)
  screen.on('display-metrics-changed', place)
  screen.on('display-removed', place)
  const show = () => {
    if (!headless && ready && !pointing && !win.isVisible()) win.showInactive()
  }
  const reset = () => {
    ready = false
    pressed = false
    hits = []
    requiredStop = stopSession = undefined
    check()
    lost()
  }
  // A loaded page may have no working controls. Arm only after the orb reports
  // usable hit regions, including a fresh measurement after a hang.
  win.webContents.on('did-start-loading', () => { responsive = false; reset() })
  win.webContents.on('did-navigate', () => { responsive = true })
  win.webContents.on('render-process-gone', () => { responsive = false; reset() })
  win.on('unresponsive', () => { responsive = false; reset() })
  win.on('responsive', () => {
    responsive = true
    win.webContents.send('core:rearm')
  })
  win.on('hide', () => { if (!pointing) reset() })
  win.on('blur', () => { pressed = false })
  win.on('closed', () => {
    clearInterval(watch)
    screen.off('display-metrics-changed', place)
    screen.off('display-removed', place)
    for (const channel of ['core:bounds', 'core:hits', 'core:pressed']) ipcMain.removeAllListeners(channel)
    lost()
  })
  const page = new URL(url)
  page.searchParams.set('coreOrb', '1')
  void win.loadURL(page.href).catch(reset)
  return {
    win,
    available,
    clearStop() { requiredStop = undefined },
    // If the global shortcut failed, don't begin even the first attempted edit
    // until the renderer confirms a visible Stop for this exact session.
    waitForStop(sessionId: string, signal: AbortSignal) {
      return new Promise<boolean>(resolve => {
        const done = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', done)
          onStopReady = undefined
          const usable = !signal.aborted && available() && stopSession === sessionId
          if (usable) requiredStop = sessionId
          resolve(usable)
        }
        const timer = setTimeout(done, 2000)
        onStopReady = () => { if (stopSession === sessionId) done() }
        signal.addEventListener('abort', done, { once: true })
        if (signal.aborted || stopSession === sessionId) done()
      })
    },
    point: (active: boolean) => {
      if (win.isDestroyed()) return
      pointing = active
      pressed = false
      check()
      if (active) win.hide()
      else show()
    }
  }
}
