// The overlay takes clicks only on its controls or while pointing. On Windows, forwarding
// mouse moves installs a hook that the OS silently removes if this thread gets busy. Poll
// instead. Keep the window focusable so Chromium doesn't eat the first click (MA_NOACTIVATEANDEAT).
import { join } from 'node:path'
import { app, BrowserWindow, globalShortcut, ipcMain, screen, type Display, type Rectangle } from 'electron'
import type { OverlayRect, OverlayState, OverlayTeach } from '../../preload/computer-overlay'
import type { TeachTarget } from './interaction'
import { type Activity, type OverlayAnswer, type OverlayPort, cameraHousing, stopBinding } from './port'

/** The platform reports rects in input space (physical pixels on Windows); the overlay works in DIPs. */
const toDip = (r: Rectangle): Rectangle => (process.platform === 'win32' ? screen.screenToDipRect(null, r) : r)

export interface ElectronOverlayOptions {
  /** Never show the window (CHAT_V2_HEADLESS=1); it still renders, so tests can capture it. */
  headless?: boolean
  /** Built files; the defaults are where electron-vite puts them next to out/main. */
  preload?: string
  page?: string
  /** Gives focus back to the app the user was in, after they pressed or dragged something on the overlay. */
  refocus?: () => void
  hideNotch?: () => boolean
  onShortcut?: (registered: boolean) => void
}

/**
 * The overlay's windows. They live, hidden, until the app quits, and aren't chat windows: nothing
 * that counts, shows or tells "the app's windows" means them.
 */
const overlays = new WeakSet<BrowserWindow>()
export const markOverlayWindow = (w: BrowserWindow) => overlays.add(w)
export const isOverlayWindow = (w: BrowserWindow) => overlays.has(w)

const POLL_MS = 40
const ANSWERS = new Set<string>(['done', 'cant_find', 'hand_over', 'approve', 'deny'])

export interface ElectronOverlay extends OverlayPort {
  readonly window: BrowserWindow | null
  /**
   * Point mode on a display, or off (null): the window covers that display and takes every
   * click (point.ts runs it). Leaving it doesn't move focus; the caller decides where it goes.
   */
  readonly point: (display: Display | null) => void
  readonly onPointPress: (listener: () => void) => void
  /** Called when the overlay's page is lost (it crashed, hung or failed to load) and so let go of the mouse. */
  readonly onPageLost: (listener: () => void) => void
  readonly showChat: () => void
  /** Hold Stop across Point consent and replacement of an interrupted driver. */
  readonly coreStopKey: (on: boolean) => void
}

export const makeElectronOverlay = (opts: ElectronOverlayOptions = {}): ElectronOverlay => {
  const headless = opts.headless ?? process.env.CHAT_V2_HEADLESS === '1'
  let win: BrowserWindow | null = null
  let acting = false
  let teach: TeachTarget | null = null
  let activity: Activity | null = null
  let state: OverlayState = { acting: false, teach: null, notch: null }
  let protecting = false
  const answerListeners: Array<(a: OverlayAnswer) => void> = []
  const stopListeners: Array<() => void> = []
  let pointOn: Display | null = null
  const pointListeners: Array<() => void> = []
  const lostListeners: Array<() => void> = []
  const pressed = () => {
    for (const f of stopListeners) f()
  }
  const shortcut = stopBinding(globalShortcut, pressed, opts.onShortcut)
  let moduleKey = false
  let coreKey = false
  /** The overlay's controls as the renderer last reported them (DIPs, window-relative). */
  let hits: OverlayRect[] = []
  let taking = false
  let poll: ReturnType<typeof setInterval> | null = null

  const live = () => !!win && !win.isDestroyed()
  const giveBack = () => {
    if (live() && win!.isFocused()) opts.refocus?.()
  }
  const take = (on: boolean, giveFocusBack = true) => {
    if (on === taking || !live()) return
    taking = on
    const hadFocus = win!.isFocused()
    win!.setIgnoreMouseEvents(!on)
    if (!on && hadFocus && giveFocusBack) opts.refocus?.()
  }
  const check = () => {
    if (pointOn) return take(true)
    if (!live() || hits.length === 0) return take(false)
    const p = screen.getCursorScreenPoint()
    const b = win!.getBounds()
    const x = p.x - b.x
    const y = p.y - b.y
    take(hits.some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height))
  }
  const watch = (on: boolean) => {
    if (on && !poll) poll = setInterval(check, POLL_MS)
    if (!on && poll) {
      clearInterval(poll)
      poll = null
    }
  }

  const showChat = () => {
    const chat = BrowserWindow.getAllWindows().find((w) => !isOverlayWindow(w) && !w.isDestroyed())
    if (!chat || headless) return
    if (chat.isMinimized()) chat.restore()
    chat.show()
    chat.focus()
  }
  /** The notch is for when the chat is out of sight: minimised, or behind the app being used. */
  const chatFocused = () => {
    const f = BrowserWindow.getFocusedWindow()
    return !!f && f !== win
  }

  const create = () => {
    const w = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      // Toggling focusability on Windows adds a taskbar button or moves focus to the window below.
      focusable: true,
      // Windows: a tool window, out of the taskbar and Alt+Tab.
      ...(process.platform === 'win32' ? { type: 'toolbar' } : {}),
      // macOS: the first click on the inactive overlay presses the control instead of only activating it.
      acceptFirstMouse: true,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      enableLargerThanScreen: true,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: opts.preload ?? join(__dirname, '../preload/computer.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    })
    overlays.add(w)
    w.setAlwaysOnTop(true, 'screen-saver')
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    w.setIgnoreMouseEvents(true)
    // Invisible to screenshots, so the model never sees (or clicks) the overlay itself.
    w.setContentProtection(true)
    w.webContents.on('did-finish-load', () => w.webContents.send('computer-overlay:state', state))
    // A crashed overlay must release the mouse, especially when Point covers the whole display.
    const letGo = () => {
      pointOn = null
      hits = []
      take(false, false)
      // Point ends too: its session held the global Esc key, which no page was left to answer.
      for (const f of lostListeners) f()
    }
    // The first load delivers a pending Point. A reload loses the overlay that received it.
    w.webContents.once('did-finish-load', () => w.webContents.on('did-start-loading', letGo))
    w.webContents.on('render-process-gone', letGo)
    w.webContents.on('did-fail-load', letGo)
    w.on('unresponsive', letGo)
    w.on('closed', () => {
      if (win !== w) return
      win = null
      taking = false
      watch(false)
      letGo()
    })
    const url = process.env.ELECTRON_RENDERER_URL
    if (opts.page) void w.loadFile(opts.page)
    else if (url) void w.loadURL(`${url}/computer-overlay.html`)
    else void w.loadFile(join(__dirname, '../renderer/computer-overlay.html'))
    return w
  }

  const fromOverlay = (sender: Electron.WebContents) => live() && sender === win!.webContents
  ipcMain.on('computer-overlay:hits', (e, rects: OverlayRect[]) => {
    if (!fromOverlay(e.sender) || !Array.isArray(rects)) return
    hits = rects
    check()
  })
  ipcMain.on('computer-overlay:press', (e, what: string, id?: unknown) => {
    if (!fromOverlay(e.sender)) return
    if (ANSWERS.has(what) && typeof id === 'string') {
      const a = { kind: what, id } as OverlayAnswer
      for (const f of answerListeners) f(a)
    } else if (what === 'stop') pressed()
    else if (what === 'chat') showChat()
    else if (what === 'moved') giveBack()
    else if (what === 'point') for (const f of pointListeners) f()
  })

  const sync = () => {
    const notch = activity !== null && !chatFocused() && !opts.hideNotch?.()
    const show = acting || teach !== null || notch || pointOn !== null
    if (!show && !win) return
    win ??= create()
    if (!show) {
      state = { acting: false, teach: null, notch: null }
      win.webContents.send('computer-overlay:state', state)
      hits = []
      watch(false)
      check()
      if (win.isVisible()) win.hide()
      return
    }
    let display = pointOn ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    let local: OverlayTeach | null = teach
    if (teach?.rect) {
      const dip = toDip(teach.rect)
      if (!pointOn) display = screen.getDisplayMatching(dip)
      local = { ...teach, rect: { ...dip, x: dip.x - display.bounds.x, y: dip.y - display.bounds.y } }
    }
    win.setBounds(display.bounds)
    state = { acting, teach: local, notch: notch ? { ...activity!, camera: cameraHousing(display) } : null }
    win.webContents.send('computer-overlay:state', state)
    watch(true)
    if (headless) return
    // Other topmost windows can push it down: put it back on top.
    win.setAlwaysOnTop(true, 'screen-saver')
    if (!win.isVisible()) win.showInactive()
  }
  const refocused = () => sync()
  app.on('browser-window-focus', refocused)
  app.on('browser-window-blur', refocused)

  const protectOne = (w: BrowserWindow) => {
    if (!w.isDestroyed()) w.setContentProtection(protecting || isOverlayWindow(w))
  }
  const onCreated = (_e: unknown, w: BrowserWindow) => protectOne(w)

  return {
    get window() {
      return win
    },
    show: (a, t, doing) => {
      acting = a
      teach = t
      activity = doing
      sync()
    },
    protect: (on) => {
      if (on === protecting) return
      protecting = on
      for (const w of BrowserWindow.getAllWindows()) protectOne(w)
      if (on) app.on('browser-window-created', onCreated)
      else app.off('browser-window-created', onCreated)
    },
    onAnswer: (f) => void answerListeners.push(f),
    pointerOnControl: () => taking,
    point: (display) => {
      pointOn = display
      sync()
      if (display) take(true)
      else {
        take(false, false)
        check()
      }
    },
    onPointPress: (f) => void pointListeners.push(f),
    onPageLost: (f) => void lostListeners.push(f),
    showChat,
    hasStopKey: shortcut.hasStopKey,
    stopKey: on => {
      moduleKey = on
      shortcut.stopKey(moduleKey || coreKey)
    },
    coreStopKey: on => {
      coreKey = on
      shortcut.stopKey(moduleKey || coreKey)
    },
    onStopKey: (f) => void stopListeners.push(f),
    dispose: () => {
      shortcut.stopKey(false)
      app.off('browser-window-created', onCreated)
      app.off('browser-window-focus', refocused)
      app.off('browser-window-blur', refocused)
      watch(false)
      ipcMain.removeAllListeners('computer-overlay:hits')
      ipcMain.removeAllListeners('computer-overlay:press')
      if (win && !win.isDestroyed()) win.destroy()
      win = null
    }
  }
}
