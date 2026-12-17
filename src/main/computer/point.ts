// Point attaches a marked crop and a note in screenshot coordinates to the next message.
// Restore the chat if it started Point, or the previous app if the user started from the notch.
import { BrowserWindow, desktopCapturer, globalShortcut, ipcMain, nativeImage, screen, type Display } from 'electron'
import type { Attachment, IpcResult, NewAttachmentInput } from '@shared/types'
import type { OverlayPointHit, OverlayPointMark } from '../../preload/computer-overlay'
import type { ElectronOverlay } from './overlay'
import type { Platform, PointHit, WindowInfo } from './platform/types'
import { orAfter, sleep, within } from '../bounded'
import { cropFor, describePoint, dipToInput, drawMark, inputToDip, savePoint, type PointDisplay } from './pointing'

/** A screen capture as raw BGRA pixels. */
export interface Bitmap {
  width: number
  height: number
  bgra: Uint8Array
}

export interface PointerOptions {
  readonly overlay: ElectronOverlay
  /** Null where computer use isn't supported: Point is off too. */
  readonly platform: Platform | null
  readonly attach: (file: NewAttachmentInput) => Promise<Attachment>
  readonly discard: (id: string) => void
  readonly busy?: () => boolean
  readonly orb?: () => BrowserWindow | undefined
  readonly tell: (event: { active: boolean; attachments: Attachment[]; error?: string; requestId?: string }, fromOrb?: boolean, target?: WindowInfo) => void
  readonly refocus?: () => void
  /** Captures a whole display; the default asks Electron's desktopCapturer. Tests pass a fake. */
  readonly capture?: (display: Display) => Promise<Bitmap>
  /** Why Point can't run here, if it can't (the overlay is off on Linux without a compositor). */
  readonly unavailable?: string
  /** CHAT_V2_HEADLESS=1: no window is minimised, focused or shown, and no global key is taken. */
  readonly headless?: boolean
}

/** How long hovering may search a window for its controls; finishing gets longer. */
const HOVER_BUDGET_MS = 350
const FINISH_BUDGET_MS = 1500
/** Past its own budget, how long a platform call may take before it's given up. */
const GRACE_MS = 2000
const CAPTURE_MS = 10_000
const FOLLOW_MS = 60

const captureDisplay = async (d: Display): Promise<Bitmap> => {
  const size = { width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
  const source = sources.find((s) => s.display_id === String(d.id)) ?? (sources.length === 1 ? sources[0] : undefined)
  if (!source || source.thumbnail.isEmpty()) throw new Error("Couldn't capture the screen")
  const img = source.thumbnail
  const { width, height } = img.getSize()
  return { width, height, bgra: new Uint8Array(img.toBitmap()) }
}

const crop = (b: Bitmap, r: { x: number; y: number; width: number; height: number }): Bitmap => {
  const x0 = Math.max(0, Math.min(b.width - 1, Math.round(r.x)))
  const y0 = Math.max(0, Math.min(b.height - 1, Math.round(r.y)))
  const width = Math.max(1, Math.min(b.width - x0, Math.round(r.width)))
  const height = Math.max(1, Math.min(b.height - y0, Math.round(r.height)))
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) out.set(b.bgra.subarray(((y0 + y) * b.width + x0) * 4, ((y0 + y) * b.width + x0 + width) * 4), y * width * 4)
  return { width, height, bgra: out }
}

const stamp = () => new Date().toTimeString().slice(0, 8).replace(/:/g, '')
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The platform's input space: physical pixels on Windows, DIPs (points) elsewhere, as overlay.ts has it. */
const inputRect = (d: Display) => (process.platform === 'win32' ? screen.dipToScreenRect(null, d.bounds) : d.bounds)

const describeDisplays = (): Array<PointDisplay & { id: number }> => {
  const primary = screen.getPrimaryDisplay().id
  const all = [...screen.getAllDisplays()].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
  return all.map((d, i) => ({ id: d.id, bounds: d.bounds, input: inputRect(d), scaleFactor: d.scaleFactor, primary: d.id === primary, index: i + 1, count: all.length }))
}

const label = (c: NonNullable<PointHit['control']>) => {
  const type = c.type.replace(/([a-z])([A-Z])/g, '$1 $2')
  const name = c.name.replace(/\s+/g, ' ').trim()
  return name ? `${type} · ${name.length > 48 ? `${name.slice(0, 48)}…` : name}` : type
}

export const makePointer = (o: PointerOptions) => {
  const headless = o.headless ?? process.env.CHAT_V2_HEADLESS === '1'
  const capture = o.capture ?? captureDisplay
  type Session = {
    display: Display
    from: 'chat' | 'overlay' | 'orb'
    requestId?: string
    minimized: BrowserWindow[]
    dragging: boolean
    finishing: boolean
    follow: ReturnType<typeof setInterval>
  }
  let session: Session | null = null
  /** A finished mark is being captured and saved; a new Point waits for it. */
  let saving: Session | null = null
  let generation = 0
  let escape = false

  const overlayContents = () => {
    const w = o.overlay.window
    return w && !w.isDestroyed() ? w.webContents : null
  }
  const fromOverlay = (sender: Electron.WebContents) => sender === overlayContents()
  const send = (channel: string, payload: unknown) => overlayContents()?.send(channel, payload)

  const place = (display: Display) => {
    o.overlay.point(display)
    const current = ++generation
    const tell = () => {
      if (session && current === generation) send('computer-overlay:point', { display: display.id, generation })
    }
    // The overlay window may only now have been made: its page hears it once loaded.
    const wc = overlayContents()
    if (wc?.isLoading()) wc.once('did-finish-load', () => void (session?.display.id === display.id && tell()))
    else tell()
  }

  const holdEscape = (on: boolean) => {
    if (headless || on === escape) return
    escape = on
    // Esc cancels even if the overlay didn't get focus; only for the moment Point is on.
    if (on) {
      try { escape = globalShortcut.register('Escape', () => cancel()) } catch { escape = false }
    } else globalShortcut.unregister('Escape')
  }

  const end = (s: Session) => {
    clearInterval(s.follow)
    holdEscape(false)
    o.overlay.point(null)
    send('computer-overlay:point', null)
    session = null
  }

  const restore = (s: Session, showChat: boolean) => {
    if (headless) return
    for (const w of s.minimized) if (!w.isDestroyed()) w.restore()
    if (showChat) o.overlay.showChat()
  }

  const start = (from: 'chat' | 'overlay' | 'orb', requestId?: string): boolean => {
    if (o.busy?.()) throw new Error('Stop the current desktop task before pointing.')
    if (session) return true
    if (saving) return false
    if (o.unavailable) throw new Error(o.unavailable)
    if (!o.platform) throw new Error('Computer use is off on this computer, so Point is too.')
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const minimized: BrowserWindow[] = []
    if (from === 'chat' && !headless) {
      for (const w of BrowserWindow.getAllWindows()) {
        if (w === o.overlay.window || w === o.orb?.() || w.isDestroyed() || !w.isVisible() || w.isMinimized()) continue
        w.minimize()
        minimized.push(w)
      }
    }
    const s: Session = {
      display,
      from,
      requestId,
      minimized,
      dragging: false,
      finishing: false,
      follow: setInterval(() => {
        if (session !== s || s.dragging || s.finishing) return
        const now = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
        if (now.id === s.display.id) return
        s.display = now
        place(now)
      }, FOLLOW_MS)
    }
    session = s
    place(display)
    if (!headless) {
      const w = o.overlay.window
      // Focus, so Esc reaches the page; the global Esc covers a focus Windows refuses.
      if (w && !w.isDestroyed()) w.focus()
      holdEscape(true)
    }
    o.tell({ active: true, attachments: [], requestId }, from === 'orb')
    return true
  }

  const cancel = (user = true) => {
    const s = session
    if (!s || s.finishing) return
    end(s)
    restore(s, user && s.from === 'chat')
    if (user && s.from === 'overlay' && !headless) o.refocus?.()
    o.tell({ active: false, attachments: [], requestId: s.requestId }, s.from === 'orb')
  }

  const invalidate = () => {
    if (session) cancel(false)
    const s = saving
    if (!s) return
    saving = null
    restore(s, false)
    o.tell({ active: false, attachments: [], requestId: s.requestId }, s.from === 'orb')
  }

  /** Point from the chat: starts it, or cancels the one under way. True while it is on. */
  const toggle = (from: 'chat' | 'overlay' | 'orb', requestId?: string): boolean => {
    if (!session) return start(from, requestId)
    if (!session.finishing) cancel()
    return false
  }

  const displayInfo = (d: Display) => {
    const all = describeDisplays()
    return { all, info: all.find((x) => x.id === d.id) ?? { ...all[0]!, bounds: d.bounds, input: inputRect(d), scaleFactor: d.scaleFactor } }
  }

  // Hover: one look at a time, and only the latest point waits.
  let looking = false
  let wanted: { x: number; y: number } | null = null
  const look = async (at: { x: number; y: number }) => {
    const s = session
    const p = o.platform
    if (!s || !p?.pointAt) return
    if (looking) {
      wanted = at
      return
    }
    const current = generation
    looking = true
    try {
      const { info } = displayInfo(s.display)
      const input = dipToInput(info, { x: at.x, y: at.y, width: 0, height: 0 })
      // Bounded here too, so a platform call that never answers can't stop hover for the rest of the session.
      const hit = await orAfter(p.pointAt(input.x, input.y, HOVER_BUDGET_MS), HOVER_BUDGET_MS + GRACE_MS, null).catch(() => null)
      if (session !== s || current !== generation || s.dragging) return
      const c = hit?.control ?? null
      const reply: OverlayPointHit = { x: at.x, y: at.y, control: c ? { rect: inputToDip(info, c), label: label(c) } : null }
      send('computer-overlay:point-hit', reply)
    } finally {
      looking = false
      const next = wanted
      wanted = null
      if (next) void look(next)
    }
  }

  const finish = async (mark: OverlayPointMark) => {
    const s = session
    if (!s || s.finishing) return
    s.finishing = true
    saving = s
    const display = s.display
    const p = o.platform
    // The overlay goes first, so the capture shows the screen as the user saw it.
    end(s)
    try {
      const { info, all } = displayInfo(display)
      const at = mark.rect ? { x: mark.rect.x + mark.rect.width / 2, y: mark.rect.y + mark.rect.height / 2 } : mark.point
      const inputAt = dipToInput(info, { ...at, width: 0, height: 0 })
      const picking = p?.pointAt ? orAfter(p.pointAt(inputAt.x, inputAt.y, FINISH_BUDGET_MS), FINISH_BUDGET_MS + GRACE_MS, null).catch(() => null) : Promise.resolve(null)
      await sleep(headless ? 0 : 160)
      if (saving !== s) return
      const [shot, found] = await Promise.all([
        // A capture that never returns would leave pointing stuck as saving.
        within(capture(display), CAPTURE_MS, 'Capturing the screen').then(
          (b) => ({ ok: true as const, b }),
          (e: unknown) => ({ ok: false as const, e })
        ),
        picking
      ])
      if (saving !== s) return
      if (s.from === 'orb' && !shot.ok) throw shot.e
      // A box is about the area: the window under it, not one control.
      const hit: PointHit | null = found && mark.rect ? { ...found, control: null } : found
      const control = hit?.control ? inputToDip(info, hit.control) : null
      const area = cropFor({ point: mark.point, rect: mark.rect }, control, info.bounds)
      const name = `point-${stamp()}`
      const files: NewAttachmentInput[] = []
      let error: string | undefined
      if (shot.ok) {
        const k = shot.b.width / info.bounds.width
        const part = crop(shot.b, { x: area.x * k, y: area.y * k, width: area.width * k, height: area.height * k })
        const local = (r: { x: number; y: number; width: number; height: number }) => ({ x: (r.x - area.x) * k, y: (r.y - area.y) * k, width: r.width * k, height: r.height * k })
        const box = mark.rect ? local(mark.rect) : control ? local(control) : null
        drawMark(part.bgra, part.width, part.height, { box, point: mark.rect ? null : { x: (mark.point.x - area.x) * k, y: (mark.point.y - area.y) * k } }, k)
        const png = nativeImage
          .createFromBitmap(Buffer.from(part.bgra.buffer, part.bgra.byteOffset, part.bgra.byteLength), { width: part.width, height: part.height })
          .toPNG()
        files.push({ name: `${name}.png`, mime: 'image/png', data: png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer })
      } else error = `Couldn't capture the screen, so only the coordinates were added: ${message(shot.e)}`
      const note = describePoint({
        image: shot.ok ? `${name}.png` : 'No image',
        platform: p?.name ?? 'windows',
        display: info,
        all,
        point: dipToInput(info, { ...mark.point, width: 0, height: 0 }),
        rect: mark.rect ? dipToInput(info, mark.rect) : null,
        crop: dipToInput(info, area),
        hit
      })
      files.push({ name: `${name}.md`, mime: 'text/markdown', data: new TextEncoder().encode(note).buffer as ArrayBuffer })
      const out = await savePoint(files, o.attach, o.discard, () => saving === s)
      if (saving !== s) {
        for (const file of out) o.discard(file.id)
        return
      }
      o.tell({ active: false, attachments: out, requestId: s.requestId, ...(error ? { error } : {}) }, s.from === 'orb', hit?.window)
    } catch (e) {
      if (saving === s)
        o.tell({ active: false, attachments: [], requestId: s.requestId, error: `Couldn't add the mark: ${message(e)}` }, s.from === 'orb')
    } finally {
      if (saving === s) {
        saving = null
        restore(s, s.from !== 'orb')
      }
    }
  }

  ipcMain.on('computer-overlay:point-hover', (e, at: { x: number; y: number }, current) => {
    if (current !== generation || !fromOverlay(e.sender) || !session || typeof at?.x !== 'number' || typeof at?.y !== 'number') return
    void look({ x: at.x, y: at.y })
  })
  ipcMain.on('computer-overlay:point-dragging', (e, on: boolean, current) => {
    if (current === generation && fromOverlay(e.sender) && session) session.dragging = on === true
  })
  ipcMain.on('computer-overlay:point-done', (e, mark: OverlayPointMark, current) => {
    if (current !== generation || !fromOverlay(e.sender) || !session) return
    const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
    if (!mark || !n(mark.point?.x) || !n(mark.point?.y)) return
    const r = mark.rect
    const rect = r && n(r.x) && n(r.y) && n(r.width) && n(r.height) && r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, width: r.width, height: r.height } : null
    void finish({ point: { x: mark.point.x, y: mark.point.y }, rect })
  })
  ipcMain.on('computer-overlay:point-cancel', (e, current) => {
    if (current === generation && fromOverlay(e.sender)) cancel()
  })
  o.overlay.onPointPress(() => {
    try {
      start('overlay')
    } catch (e) {
      o.tell({ active: false, attachments: [], error: message(e) })
    }
  })
  // Losing the overlay must release global Esc and restore the chat windows.
  o.overlay.onPageLost(invalidate)
  ipcMain.handle('computer:point', (event, requestId?: string): IpcResult<boolean> => {
    try {
      const fromOrb = o.orb?.()?.webContents === event.sender && event.senderFrame === event.sender.mainFrame
      if (fromOrb ? !requestId || typeof requestId !== 'string' || requestId.length > 128 : requestId !== undefined)
        throw new Error('Point is unavailable. Try again from the orb.')
      return { ok: true, value: toggle(fromOrb ? 'orb' : 'chat', requestId) }
    } catch (e) {
      return { ok: false, error: { tag: 'PointError', message: message(e) } }
    }
  })

  return {
    start,
    cancel,
    invalidate,
    active: () => session !== null,
    dispose: () => {
      saving = null
      if (session) end(session)
      for (const c of ['hover', 'dragging', 'done', 'cancel']) ipcMain.removeAllListeners(`computer-overlay:point-${c}`)
      ipcMain.removeHandler('computer:point')
    }
  }
}

export type Pointer = ReturnType<typeof makePointer>
