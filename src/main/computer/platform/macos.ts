import { makeElementIds } from './elementIds'
// Experimental macOS adapter. Coordinates are points. Tomo needs Accessibility and Screen Recording permissions.
import { createHash } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { jpegSize } from './linux'
import { runProcess } from './proc'
import { withStroke } from './stroke'
import { MAC_WINDOWS, MAC_CONTROLS, MAC_HISTORY, MAC_RESOLVE, MAC_TREE } from './macScripts'
import { MAC_HIT, MAC_HIT_CLICK } from './macHit'
import { DesktopInputError, type PointHit, type LookupReason, type ScreenRect, type Screenshot, type FocusedControl, type FileHit, type Modifier, type Platform, type SearchQuery, type UiElement, type WindowInfo, comboParts, fileHit, observationRect } from './types'

/** A command that runs longer than this is killed and fails (an Accessibility call can hang on a busy app). */
export const MAC_TIMEOUT_MS = 20_000
/** After a timeout's SIGKILL, how long before the call stops waiting for the pipes to close. */
const MAC_KILL_GRACE_MS = 2_000

/** Runs one of the OS's tools and gives back what it printed. SIGKILL at the timeout: nothing here has anything to save. */
const makeTool = (track?: (p: ChildProcess) => void, typing?: Set<ChildProcess>) => async (cmd: string, args: string[], input?: string, timeoutMs = MAC_TIMEOUT_MS): Promise<string> => {
  const r = await runProcess(cmd, args, {
    input, timeoutMs, kill: ['SIGKILL'], graceMs: MAC_KILL_GRACE_MS,
    started: (p) => {
      track?.(p)
      if (input?.includes('/* text entry */') || input?.includes('/* named action */') || input?.includes('/* read AX */')) typing?.add(p)
    },
    ended: (p) => typing?.delete(p)
  })
  if (r.timedOut)
    throw new Error(`${cmd} didn't finish within ${Math.round(timeoutMs / 1000)} s (the app may be showing a dialog or not responding), so it was stopped. Look at the screen before going on.`)
  if (r.code !== 0) throw new Error(r.err.trim() || `${cmd} failed`)
  return r.out.toString('utf8').trim()
}
export const runMacTool = makeTool()
export type MacTool = typeof runMacTool

/** ui_elements stops looking after this long and says the list is cut short, as on Windows. */
const UI_TREE_BUDGET_MS = 2500
const HIT_BUDGET_MS = 1500

const KEY_CODES: Record<string, number> = {
  enter: 36, return: 36, tab: 48, space: 49, backspace: 51, delete: 117, del: 117, esc: 53, escape: 53,
  left: 123, right: 124, down: 125, up: 126, home: 115, end: 119, pageup: 116, pagedown: 121,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111
}
const MODIFIERS: Record<string, string> = {
  cmd: 'command down', command: 'command down', meta: 'command down', win: 'command down', super: 'command down',
  ctrl: 'control down', control: 'control down', alt: 'option down', option: 'option down', shift: 'shift down'
}

const PUNCT_NAMES: Record<string, string> = {
  plus: '+', minus: '-', comma: ',', period: '.', dot: '.', slash: '/', semicolon: ';', equal: '=', equals: '=',
  backslash: '\\', quote: "'", apostrophe: "'", backquote: '`', backtick: '`', grave: '`', bracketleft: '[', bracketright: ']'
}

/**
 * A key combo as System Events wants it: modifiers, and a key code or one character.
 * "cmd++" and "+" press plus; a word that isn't a key name is an error, not typed as text.
 */
export const macCombo = (combo: string): { mods: string[] } & ({ code: number } | { char: string }) => {
  const s = combo.toLowerCase().replace(/\s/g, '')
  const parts = comboParts(s)
  const mods = [...new Set(parts.filter((p) => MODIFIERS[p]).map((p) => MODIFIERS[p]!))]
  const keys = parts.filter((p) => p && !MODIFIERS[p])
  if (keys.length !== 1) throw new Error(keys.length ? `Press one key at a time with its modifiers, not "${combo}"` : `No key in combo ${combo}`)
  const key = keys[0]!
  const code = KEY_CODES[key]
  if (code != null) return { mods, code }
  const char = PUNCT_NAMES[key] ?? (Array.from(key).length === 1 ? key : null)
  if (char == null) throw new Error(`Unknown key "${key}" in ${combo}`)
  return { mods, char }
}

/** CGEventFlags for click modifiers: cmd is Command (as in key combos). */
const MOUSE_FLAGS: Record<Modifier, number> = { shift: 0x20000, ctrl: 0x40000, alt: 0x80000, cmd: 0x100000 }
export const mouseFlags = (mods: ReadonlyArray<Modifier> = []) => mods.reduce((f, m) => f | (MOUSE_FLAGS[m] ?? 0), 0)
const HISTORY_MODIFIERS = mouseFlags(['shift', 'ctrl', 'alt', 'cmd']) | 0x800000 // Also Fn (kCGEventFlagMaskSecondaryFn).

export const pngSize = (head: Buffer): { width: number; height: number } => {
  if (head.length < 24 || head.readUInt32BE(0) !== 0x89504e47) throw new Error('Screenshot is not a PNG')
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) }
}
const pngSizeOf = async (file: string) => {
  const f = await open(file, 'r')
  try {
    const head = Buffer.alloc(24)
    const { bytesRead } = await f.read(head, 0, 24, 0)
    return pngSize(head.subarray(0, bytesRead))
  } finally {
    await f.close()
  }
}

export const buildMdfindQuery = (q: SearchQuery): string => {
  const esc = (s: string) => s.replace(/["\\*]/g, '')
  const parts: string[] = []
  for (const w of (q.name ?? '').split(/\s+/).filter(Boolean)) parts.push(`kMDItemFSName == "*${esc(w)}*"cd`)
  if (q.contains?.trim()) parts.push(`kMDItemTextContent == "*${esc(q.contains.trim())}*"cd`)
  const exts = (q.extensions ?? []).map((e) => e.replace(/^\./, ''))
  if (exts.length) parts.push(`(${exts.map((e) => `kMDItemFSName == "*.${esc(e)}"c`).join(' || ')})`)
  if (q.kind === 'folder') parts.push(`kMDItemContentType == "public.folder"`)
  if (q.kind === 'file') parts.push(`kMDItemContentType != "public.folder"`)
  if (q.modifiedWithinDays) parts.push(`kMDItemFSContentChangeDate >= $time.today(-${Math.round(q.modifiedWithinDays)})`)
  return parts.length ? parts.join(' && ') : `kMDItemFSName == "*"`
}

const MAC_FIELDS = new Set(['TextField', 'TextArea', 'ComboBox'])

interface MacWindow extends WindowInfo {
  pid: number
  id: string
  screen: ScreenRect
}

interface MacElement extends UiElement {
  ref: {
    window: WindowInfo & { pid: number }
    index: number
    role: string
    name: string
    identifier: string | null
  }
}

const MAC_CHUNK = 128

/** The mouse and keyboard are global, but ownership and cancellation belong to this adapter. */
export const makeMacPlatform = (opts: { ownerPid: number; track?: (p: ChildProcess) => void; run?: MacTool }): Platform => {
  const typing = new Set<ChildProcess>()
  const tool = opts.run ?? makeTool(opts.track, typing)
  const jxa = async <T>(body: string, timeoutMs?: number): Promise<T> => {
    const out = await tool('osascript', ['-l', 'JavaScript', '-'], `function run(){ return JSON.stringify((function(){ ${body} })()) }`, timeoutMs)
    return (out ? JSON.parse(out) : null) as T
  }

  const signatures = new Map<string, string>()
  // Keep document paths local. Only an opaque digest goes to dispatch.
  let historyScope: { id: string; signature: string } | undefined
  let stopPath: (() => void) | undefined
  let generation = 0
  const checkpoint = (gen: number) => {
    if (gen !== generation) throw Object.assign(new Error('Cancelled'), { name: 'Cancelled' })
  }
  const cancel = () => {
    generation++
    signatures.clear()
    historyScope = undefined
    stopPath?.()
    for (const p of typing) p.kill('SIGKILL')
  }

  let prepared: MacWindow | null = null
  // Recheck inside osascript, after process startup and immediately before
  // dispatch. Never interrupt a drag between button down and button up.
  const targetCheck = (pointer: boolean) => prepared ? `
    ${MAC_WINDOWS}
    const expected = ${JSON.stringify(prepared)};
    const checkTarget = () => {
      const p = frontProcess();
      const now = ${pointer ? 'describe' : 'windowRef'}(p, p.windows[0]);
      if (expected.id !== now.id || (${pointer} && (
          JSON.stringify(expected.bounds) !== JSON.stringify(now.bounds) ||
          (expected.displayId != null && expected.displayId !== now.displayId) ||
          JSON.stringify(expected.screen) !== JSON.stringify(now.screen))))
        throw new Error('The active window moved or changed. Call look_at_screen again before acting.');
    };` : 'const checkTarget = () => {};'

  const pointAt: NonNullable<Platform['pointAt']> = async (x, y, budgetMs = HIT_BUDGET_MS, purpose) => {
    // The teaching overlay stays pixel-only on macOS.
    if (purpose !== 'click') return null
    const gen = generation
    const budget = Math.min(HIT_BUDGET_MS, Math.max(0, Math.floor(budgetMs)))
    const deadline = Date.now() + budget
    const unavailable = (reason: LookupReason): PointHit => ({
      window: prepared ?? { title: '', process: '' }, control: null, reason
    })
    if (!Number.isFinite(x) || !Number.isFinite(y)) return unavailable('ambiguous')
    if (!budget) return unavailable('budget_exhausted')
    let result: Partial<PointHit> & { signature?: string }
    try {
      result = await jxa(`/* read AX */
        const ownerPid = ${opts.ownerPid}, deadline = ${deadline}, cancelled = null;
        ${MAC_WINDOWS} ${MAC_HIT}
        try {
          const {window,control,signature,reason} = resolve(${x},${y});
          return {window,control,signature,reason};
        } catch (e) { return {reason:reasonOf(e)}; }`, budget)
    } catch {
      checkpoint(gen)
      return unavailable(Date.now() >= deadline ? 'budget_exhausted' : 'provider_failed')
    }
    checkpoint(gen)
    if (Date.now() >= deadline) return unavailable('budget_exhausted')
    if (!result?.window) return unavailable(result?.reason ?? 'provider_failed')
    if (result.reason || !result.control || typeof result.signature !== 'string' || !result.signature)
      return {window: result.window, control: null, reason: result.reason ?? 'missing_identity'}
    // A verified point has no AXIdentifier requirement. Its one-use hitId
    // binds the coordinates, window and AX observations checked on delivery.
    const { pointOnly, nativeId, enabled, actions, modal } = result.control
    if (!pointOnly && !nativeId) return unavailable('missing_identity')
    if (pointOnly && (enabled !== true || modal !== false || !Array.isArray(actions) || actions.length))
      return unavailable('ambiguous')
    const hitId = createHash('sha256').update(result.signature).digest('hex')
    signatures.set(hitId, result.signature)
    if (signatures.size > 8) signatures.delete(signatures.keys().next().value!)
    return {window: result.window, control: {...result.control, hitId}}
  }

  const guardedClick = async (hitId: string, x: number, y: number, button: number, down: number, up: number,
    count: number, flags: number, expectedForm?: readonly UiElement[], editorEvidence?: readonly UiElement[]) => {
    const signature = signatures.get(hitId)
    signatures.delete(hitId)
    if (!signature || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isInteger(count) || count < 1 || count > 3)
      throw new DesktopInputError('stale_hit')
    const gen = generation
    const stop = new AbortController()
    stopPath = () => stop.abort()
    const form = expectedForm ? JSON.stringify(expectedForm.map(({id, ...item}) => item)) : null
    const timeout = 2 * HIT_BUDGET_MS + (form ? UI_TREE_BUDGET_MS : 0)
    const deadline = Date.now() + timeout
    try {
      await withStroke(stop.signal, async (marker, cancelled) => {
        const failure = await jxa<{reason?: LookupReason; moved?: {x: number; y: number}} | null>(`
          const {ownerPid,x,y,button,down,up,count,flags,signature,form,editorEvidence,marker,cancelled,deadline} =
            ${JSON.stringify({ownerPid: opts.ownerPid, x,y,button,down,up,count,flags,signature,form,editorEvidence,marker,cancelled,deadline})};
          ${MAC_WINDOWS} ${MAC_HIT} ${form ? MAC_CONTROLS + MAC_TREE : ''}
          ${MAC_HIT_CLICK}`, timeout + 250)
        checkpoint(gen)
        if (failure?.reason) throw new DesktopInputError(failure.reason, failure.moved)
        if (failure) throw Error()
      }, async () => {
        await jxa(`ObjC.import('CoreGraphics');
          if ($.CGEventSourceButtonState(0,${button})) {
            const pt = $.CGEventGetLocation($.CGEventCreate(null));
            $.CGEventPost(0,$.CGEventCreateMouseEvent(null,${up},pt,${button}));
          }
          return null;`, HIT_BUDGET_MS)
      })
    } catch (e) {
      checkpoint(gen)
      if (e instanceof DesktopInputError) throw e
      throw new Error('The click may have been delivered. Check the screen before continuing.')
    } finally {
      stopPath = undefined
    }
  }

  const mouse = (events: Array<[type: number, x: number, y: number, clickState?: number]>, button = 0, flags = 0) =>
    jxa<null>(`
      ObjC.import('CoreGraphics');
      ${targetCheck(true)}
      const evs = ${JSON.stringify(events)};
      for (const [t, x, y, n] of evs) {
        if (t === 5 || t === 1 || t === 3 || t === 25) checkTarget();
        const e = $.CGEventCreateMouseEvent(null, t, $.CGPointMake(x, y), ${button});
        if (n) $.CGEventSetIntegerValueField(e, 1, n);
        if (${flags}) $.CGEventSetFlags(e, ${flags});
        $.CGEventPost(0, e);
        delay(0.03);
      }
      return null;`)

  let remembered: MacWindow | null = null
  const ids = makeElementIds<MacElement>()
  // Reading the screen while Tomo is on top should show the app behind it. During
  // input, always check the real front process, including failed activations.
  const frontApp = (behind = false) =>
    jxa<MacWindow>(`${MAC_WINDOWS}
      const front = frontProcess();
      if (${behind} && front.unixId() === ${opts.ownerPid}) {
        const other = visibleWindows().find(w => w.kCGWindowLayer === 0 && w.kCGWindowOwnerPID !== ${opts.ownerPid});
        if (!other) throw new Error('No other app window is open.');
        const p = se.processes.whose({ unixId:other.kCGWindowOwnerPID })[0];
        const win = p.windows().find(w => titleOf(w) === other.kCGWindowName) || p.windows[0];
        return describe(p,win);
      }
      return describe(front,front.windows[0]);`)

  const windows = () =>
    jxa<MacWindow[]>(`${MAC_WINDOWS}
      const list = [];
      for (const p of se.processes.whose({ backgroundOnly:false })()) {
        if (p.unixId() === ${opts.ownerPid}) continue;
        try {
          for (const w of p.windows()) {
            const info = windowRef(p,w);
            if (attr(w,'AXMinimized')) info.minimized = true;
            list.push(info);
          }
        } catch (_) {}
      }
      return list;`)

  const matchWindow = async (title: string) => {
    const needle = title.trim().toLowerCase()
    if (!needle) throw new Error('Give the window title or app name to focus')
    const list = await windows()
    const exact = list.filter((w) => w.title.toLowerCase() === needle)
    const apps = list.filter((w) => w.process.toLowerCase() === needle)
    const matches = exact.length ? exact : apps.length ? apps : list.filter((w) => w.title.toLowerCase().includes(needle))
    if (matches.length === 0) throw new Error(`No open window matches ${title}`)
    if (matches.length !== 1) throw new Error(`Several windows match ${title}. Pick a unique title from list_windows.`)
    return matches[0]!
  }
  const activate = async (target: MacWindow, gen: number) => {
    checkpoint(gen)
    await jxa(`${MAC_WINDOWS}
      const {p,w} = findWindow(${JSON.stringify(target)});
      if (attr(w,'AXMinimized')) w.attributes.byName('AXMinimized').value = false;
      p.frontmost = true;
      try { w.actions.byName('AXRaise').perform() } catch (_) {}
      return null;`)
    for (let attempt = 0; attempt < 4; attempt++) {
      checkpoint(gen)
      const actual = await frontApp()
      checkpoint(gen)
      if (actual.pid !== opts.ownerPid && actual.id === target.id) return (remembered = actual)
      if (attempt < 3) await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error(`Couldn't bring "${target.title || target.process}" to the front. Check list_windows.`)
  }

  const live = async (id: number, acting = false, expected?: UiElement, text?: string): Promise<UiElement> => {
    const { ref } = ids.get(id)
    if (expected && expected.id !== id) throw new Error('The named control changed.')
    const el = await jxa<UiElement | null>(`${expected ? '/* named action */' : ''} ${MAC_WINDOWS} ${MAC_CONTROLS}
      const named = ${JSON.stringify(expected ? { expected, text } : null)};
      const ref = ${JSON.stringify(ref)}, acting = ${acting};
      ${MAC_RESOLVE}`, 5000)
    if (!el) throw new Error(`Element ${id} is stale, disabled or covered. Check ui_elements again.`)
    return { ...el, id }
  }
  const clickElement = async (id: number, gen: number) => {
    const el = await live(id, true)
    checkpoint(gen)
    const cx = el.x + el.width / 2
    const cy = el.y + el.height / 2
    await mouse([
      [5, cx, cy],
      [1, cx, cy, 1],
      [2, cx, cy, 1]
    ])
    checkpoint(gen)
    return el
  }

  // One script carries up to 128 Unicode characters. Inside the script the
  // destination is checked before every short keystroke, including selection.
  const enter = async (text: string, gen: number, field?: UiElement, windowId?: string, focusId?: string) => {
    const chars = Array.from(text)
    let identity: string | null = null
    const selectAll = !!field && MAC_FIELDS.has(field.type)
    // Separate selection from entry so cancellation immediately after Command+A
    // can be observed before any replacement characters are sent.
    for (let i = selectAll ? -MAC_CHUNK : 0; i < chars.length; i += MAC_CHUNK) {
      checkpoint(gen)
      const parts: string[] = []
      for (let j = Math.max(0, i); j < Math.min(i + MAC_CHUNK, chars.length); j += 16) parts.push(chars.slice(j, j + 16).join(''))
      const select = i < 0
      identity = await jxa<string>(`/* text entry */
        ${MAC_WINDOWS} ${MAC_CONTROLS}
        const field = ${JSON.stringify(field ? { x: field.x, y: field.y, type: field.type, name: field.name } : null)};
        const target = ${JSON.stringify(windowId ?? null)};
        let expected = ${JSON.stringify(identity)};
        const check = () => {
          const p = frontProcess();
          const win = windowRef(p,p.windows[0]);
          if (win.pid === ${opts.ownerPid} || (target && win.id !== target)) throw new Error('Window changed during typing.');
          const focus = readFocus(p,false);
          const focusId = ${JSON.stringify(focusId ?? null)};
          if (focusId && (!focus || focus.id !== focusId)) throw new Error('Focus changed during typing. Check for partial input.');
          if (field && (!focus || focus.type !== field.type || focus.name !== field.name ||
              Math.abs(focus.x-field.x)>2 || Math.abs(focus.y-field.y)>2))
            throw new Error('The intended field did not keep focus. Check for partial input.');
          const id = JSON.stringify([win.id,focus && focus.id]);
          if (expected && id !== expected) throw new Error('Focus changed during typing. Check for partial input.');
          expected = id;
        };
        if (${select}) { check(); se.keystroke('a',{using:['command down']}); }
        for (const part of ${JSON.stringify(parts)}) { check(); se.keystroke(part); }
        return expected;`)
      checkpoint(gen)
    }
  }

  return {
    name: 'macos',
    remember: async () => (remembered = await frontApp(true)),
    restoreFocus: async () => {
      const gen = generation
      const front = await frontApp()
      checkpoint(gen)
      if (front.pid !== opts.ownerPid) return (prepared = front)
      if (!remembered) throw new Error('No app remembered. Pick a window with focus_window.')
      return (prepared = await activate(remembered, gen))
    },
    foreground: () => frontApp(true),
    actualForeground: () => frontApp(),
    windows,
    focusWindow: async (title) => {
      const gen = generation
      return activate(await matchWindow(title), gen)
    },
    screenshot: async (maxWidth, o = {}) => {
      if (o.observation) {
        // The ordinary screencapture + sips path stages files. A passive
        // observation must stay in memory even when the window is covered.
        const gen = generation
        const area = observationRect(o.observation)
        const scale = Math.min(1, maxWidth / area.width, (o.maxHeight ?? area.height) / area.height)
        const imageWidth = Math.max(1, Math.round(area.width * scale))
        const imageHeight = Math.max(1, Math.round(area.height * scale))
        const result = await jxa<Pick<Screenshot, 'window' | 'data'> | null>(`/* read AX */
          ${MAC_WINDOWS}
          ObjC.import('AppKit');
          ObjC.import('CoreGraphics');
          const expected = ${JSON.stringify(o.observation)}, owner = ${opts.ownerPid};
          const same = (a,b) => a && b && ['x','y','width','height'].every(k => a[k] === b[k]);
          const check = () => {
            if (!$.CGPreflightScreenCaptureAccess()) return null;
            const front = frontProcess().unixId();
            const top = visibleWindows().find(v => v.kCGWindowLayer === 0 && v.kCGWindowOwnerPID !== owner);
            if (!top || !top.kCGWindowSharingState || top.kCGWindowOwnerPID !== expected.pid ||
                (front !== owner && front !== expected.pid)) return null;
            const {p,w} = findWindow(expected), win = describe(p,w), b = top.kCGWindowBounds;
            const number = attr(w, 'AXWindowNumber');
            if (number ? top.kCGWindowNumber !== number : !win.title || win.title !== top.kCGWindowName) return null;
            if ((expected.displayId != null && expected.displayId !== win.displayId) ||
                !same(win.screen, expected.screen) || !same(win.bounds, expected.bounds) ||
                !same(win.bounds, {x:b.X,y:b.Y,width:b.Width,height:b.Height})) return null;
            win.busy = attr(w,'AXBusy') === true;
            for (const el of w.entireContents()) {
              const role = el.role();
              if (el.subrole() === 'AXSecureTextField') return null;
              if (role === 'AXProgressIndicator' && attr(el,'AXHidden') !== true) win.busy = true;
              if (['AXSheet','AXDialog','AXSystemDialog'].includes(role)) win.modal = true;
            }
            return {win, number:top.kCGWindowNumber};
          };
          const before = check();
          if (!before || !before.number) return null;
          const r = ${JSON.stringify(area)};
          // Include just this window, without its shadow, at nominal resolution.
          const image = $.CGWindowListCreateImage($.CGRectMake(r.x,r.y,r.width,r.height),8,before.number,1|16);
          if (!image || $.CGImageGetWidth(image) !== r.width || $.CGImageGetHeight(image) !== r.height) return null;
          const width = ${imageWidth}, height = ${imageHeight};
          const ctx = $.CGBitmapContextCreate(null,width,height,8,width*4,$.CGColorSpaceCreateDeviceRGB(),5);
          $.CGContextDrawImage(ctx, $.CGRectMake(0,0,width,height), image);
          const rep = $.NSBitmapImageRep.alloc.initWithCGImage($.CGBitmapContextCreateImage(ctx));
          const jpeg = rep.representationUsingTypeProperties(3,$.NSDictionary.dictionary);
          const after = check();
          if (!after || before.number !== after.number) return null;
          return {window:after.win,data:ObjC.unwrap(jpeg.base64EncodedStringWithOptions(0))};`, 2000)
        checkpoint(gen)
        if (!result?.data) throw new Error('Window observation unavailable')
        return { ...result, mime: 'image/jpeg', imageWidth, imageHeight, screen: area }
      }
      const window = await frontApp(true)
      const screen = o.region ?? window.screen
      const dir = await mkdtemp(join(tmpdir(), 'chat-v2-shot-'))
      const png = join(dir, 'shot.png')
      const jpg = join(dir, 'shot.jpg')
      try {
        const r = screen
        const where = o.region || r.x || r.y
          ? [`-R${Math.round(r.x)},${Math.round(r.y)},${Math.max(1, Math.round(r.width))},${Math.max(1, Math.round(r.height))}`]
          : ['-m']
        await tool('screencapture', ['-x', ...(o.cursor === false ? [] : ['-C']), ...where, '-t', 'png', png])
        const { width: px, height: py } = await pngSizeOf(png)
        const k = Math.min(1, maxWidth / px, o.maxHeight && py ? o.maxHeight / py : 1)
        // Made a JPEG once, at its final size: a JPEG shrunk and saved again smears small text.
        const start = o.onEncode && performance.now()
        await tool('sips', ['-s', 'format', 'jpeg', ...(k < 1 ? ['--resampleWidth', String(Math.max(1, Math.round(px * k)))] : []), png, '--out', jpg])
        const image = await readFile(jpg)
        const { width: imageWidth, height: imageHeight } = jpegSize(image)
        const data = image.toString('base64')
        if (start != null) o.onEncode?.(performance.now() - start)
        return { data, mime: 'image/jpeg', imageWidth, imageHeight, screen, window }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    cursor: () => jxa(`ObjC.import('CoreGraphics'); const p = $.CGEventGetLocation($.CGEventCreate(null)); return { x: p.x, y: p.y };`),
    move: async (x, y) => void (await mouse([[5, x, y]])),
    pointAt,
    click: async (x, y, button, count, modifiers = [], hitId, expectedForm, editorEvidence) => {
      const [down, up, btn] = button === 'right' ? [3, 4, 1] : button === 'middle' ? [25, 26, 2] : [1, 2, 0]
      if (hitId !== undefined) return guardedClick(hitId, x, y, btn, down, up, count, mouseFlags(modifiers), expectedForm, editorEvidence)
      if (expectedForm || editorEvidence) throw new DesktopInputError('missing_identity')
      const evs: Array<[number, number, number, number?]> = [[5, x, y]]
      for (let i = 1; i <= Math.min(3, Math.max(1, count)); i++) evs.push([down, x, y, i], [up, x, y, i])
      // The modifiers ride on the mouse events' flags, so no key is ever left held.
      await mouse(evs, btn, mouseFlags(modifiers))
    },
    pointerPath: async (points, _target, signal) => {
      const gen = generation
      if (!prepared?.bounds) throw new Error('Unknown window bounds')
      const path = new AbortController()
      stopPath = () => path.abort()
      try {
        checkpoint(gen)
        await withStroke(AbortSignal.any([signal, path.signal]), async (marker, cancelled) => {
          await jxa(`
          ObjC.import('CoreGraphics'); ObjC.import('AppKit');
          ${targetCheck(true)}
          const points = ${JSON.stringify(points)};
          const marker = ${JSON.stringify(marker)};
          const files = $.NSFileManager.defaultManager;
          const cursor = () => $.CGEventGetLocation($.CGEventCreate(null));
          const post = (type, pt) => $.CGEventPost(0, $.CGEventCreateMouseEvent(null, type, $.CGPointMake(pt.x, pt.y), 0));
          let number = null;
          const check = (pt, last) => {
            const top = visibleWindows().find(w => {
              const b = w.kCGWindowBounds;
              if (w.kCGWindowOwnerPID === ${opts.ownerPid} && w.kCGWindowLayer !== 0) return false;
              return w.kCGWindowAlpha !== 0 && pt.x >= b.X && pt.y >= b.Y && pt.x < b.X+b.Width && pt.y < b.Y+b.Height;
            });
            const b = top && top.kCGWindowBounds, r = expected.bounds;
            if (!top || top.kCGWindowOwnerPID !== expected.pid ||
                $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== expected.pid ||
                (number != null && top.kCGWindowNumber !== number) ||
                b.X !== r.x || b.Y !== r.y || b.Width !== r.width || b.Height !== r.height)
              throw new Error('The window moved or another window covers the path');
            number = top.kCGWindowNumber;
            const pos = cursor();
            if (last && Math.hypot(pos.x-last.x,pos.y-last.y)>3) throw new Error('Pointer takeover');
            if (files.fileExistsAtPath(${JSON.stringify(cancelled)})) throw new Error('Cancelled');
          };
          checkTarget();
          check(points[0], null);
          if ($.CGEventSourceButtonState(0, 0)) throw new Error('Pointer takeover');
          post(5, points[0]);
          delay(0.03);
          check(points[0], points[0]);
          if ($.CGEventSourceButtonState(0, 0)) throw new Error('Pointer takeover');
          post(1, points[0]);
          try {
            if (!files.createFileAtPathContentsAttributes(marker, null, null)) throw new Error('Could not track pointer press');
            const start = Date.now();
            for (let i = 1; i < points.length; i++) {
              const wait = points[i].ms - (Date.now() - start);
              if (wait > 0) delay(wait / 1000);
              check(points[i], points[i-1]);
              post(6, points[i]);
            }
          } finally {
            post(2, cursor());
            delay(0.02);
            if ($.CGEventSourceButtonState(0, 0)) throw new Error('Could not confirm pointer release');
            files.removeItemAtPathError(marker, null);
          }
          return null;`, 5000)
        }, async () => {
          await jxa(`
            ObjC.import('CoreGraphics');
            if ($.CGEventSourceButtonState(0, 0)) {
              const pt = $.CGEventGetLocation($.CGEventCreate(null));
              $.CGEventPost(0, $.CGEventCreateMouseEvent(null, 2, pt, 0));
              delay(0.03);
              if ($.CGEventSourceButtonState(0, 0)) throw new Error('Check the mouse button. Could not confirm pointer release.');
            }
            return null;`, 1500)
        })
      } finally {
        stopPath = undefined
      }
    },
    drag: async (x1, y1, x2, y2) => {
      const evs: Array<[number, number, number]> = [
        [5, x1, y1],
        [1, x1, y1]
      ]
      for (let s = 1; s <= 12; s++) evs.push([6, x1 + ((x2 - x1) * s) / 12, y1 + ((y2 - y1) * s) / 12])
      evs.push([2, x2, y2])
      await mouse(evs)
    },
    scroll: async (x, y, dy, dx) => {
      const gen = generation
      await mouse([[5, x, y]])
      checkpoint(gen)
      await jxa(`
        ObjC.import('CoreGraphics');
        ${targetCheck(true)}
        checkTarget();
        const e = $.CGEventCreateScrollWheelEvent(null, 1, 2, ${-Math.round(dy) * 3}, ${Math.round(dx) * 3});
        $.CGEventPost(0, e); return null;`)
    },
    typeChunkSize: MAC_CHUNK,
    checksTypingTarget: true,
    type: (text, expected) => enter(text, generation, undefined, expected?.window.id, expected?.field?.id),
    keys: async (combo, check) => {
      const k = macCombo(combo)
      const using = k.mods.length ? `, { using: ${JSON.stringify(k.mods)} }` : ''
      const press = 'code' in k ? `keyCode(${k.code}${using})` : `keystroke(${JSON.stringify(k.char)}${using})`
      if (check) {
        if (!prepared) throw new DesktopInputError('target_changed')
        const signature = check.hitId && signatures.get(check.hitId)
        if (check.hitId) signatures.delete(check.hitId)
        if (check.point && !signature) throw new DesktopInputError('stale_hit')
        const history = 'char' in k && k.char === 'z' && k.mods.includes('command down')
        const scoped = !!check.scopeId || (history && !check.point)
        if (scoped && (!check.scopeId || check.scopeId !== historyScope?.id)) throw new DesktopInputError('target_changed')
        const scope = scoped ? historyScope?.signature : undefined
        const form = check.expectedForm?.map(({id, ...item}) => item)
        const timeout = HIT_BUDGET_MS + (form ? UI_TREE_BUDGET_MS : 0)
        const reason = await jxa<LookupReason | null>(`/* named action */
          ${targetCheck(true)}
          ${MAC_CONTROLS} ${MAC_TREE} ${MAC_HISTORY}
          const ownerPid = ${opts.ownerPid}, deadline = ${Date.now() + timeout}, cancelled = null;
          ${MAC_HIT}
          const proof = ${JSON.stringify({ signature, form, editorEvidence: check.editorEvidence, point: check.point, focus: check.focusId, scope })};
          try {
            checkTarget();
            const front = frontProcess(), win = front.windows[0];
            const current = describe(front, win);
            if (current.modal) return 'unsafe_ancestor';
            if (proof.form) {
              const local = proof.form.find(e => e.panelId);
              const tree = enumerate(win, current, [], 400, deadline, local && local.nativeId);
              if (tree.modal || tree.truncated ||
                  JSON.stringify(tree.elements.map(({ref,...item}) => item)) !== JSON.stringify(proof.form))
                return 'target_changed';
            }
            checkEditor(proof.editorEvidence);
            if (proof.point && resolve(proof.point.x,proof.point.y).signature !== proof.signature) return 'target_changed';
            const focus = proof.scope ? historyFocus(front) : readFocus(front, false, !proof.point && !proof.form);
            if (!focus || focus.id !== proof.focus || focus.scope !== proof.scope || win.sheets().length) return 'target_changed';
            checkTarget();
            checkBudget();
            // A held Shift can turn Undo into Redo, including on a focused button.
            if (${history}) {
              const flags = $.CGEventSourceFlagsState(0);
              if (!Number.isSafeInteger(flags)) return 'provider_failed';
              if (flags & ${HISTORY_MODIFIERS}) return 'target_changed';
            }
          } catch (e) { return reasonOf(e); }
          Application('System Events').${press}; return null;`, timeout + 250)
        if (reason) throw new DesktopInputError(reason)
        return
      }
      await jxa(`${targetCheck(false)} checkTarget(); Application('System Events').${press}; return null`)
    },
    otherWindows: true,
    uiTree: async (max, o = {}) => {
      const gen = generation
      const target = o.window ? await matchWindow(o.window) : await frontApp(true)
      const words = (o.name ?? '').toLowerCase().split(/\s+/).filter(Boolean)
      checkpoint(gen)
      const deadline = Date.now() + UI_TREE_BUDGET_MS
      const result = await jxa<{ elements: Array<Omit<MacElement, 'id'>>; truncated: boolean; modal: boolean }>(`/* read AX */
        ${MAC_WINDOWS} ${MAC_CONTROLS} ${MAC_TREE}
        const target = ${JSON.stringify(target)};
        const {w} = findWindow(target);
        return enumerate(w,target,${JSON.stringify(words)},${max},${deadline},${JSON.stringify(o.panelFor ?? '')});`, UI_TREE_BUDGET_MS + 100)
        .catch((error) => {
          checkpoint(gen)
          if (Date.now() < deadline) throw error
          return {elements: [], truncated: true, modal: false}
        })
      checkpoint(gen)
      const elements = ids.add(result.elements).map(({ ref, ...el }) => el)
      return { window: result.modal ? { ...target, modal: true } : target, elements, ...(result.truncated ? { truncated: true } : {}) }
    },
    focused: async purpose => {
      const gen = generation
      const focus = await jxa<(FocusedControl & { scope?: string }) | null>(`/* read AX */
        ${MAC_WINDOWS} ${MAC_CONTROLS} ${MAC_HISTORY}
        const p = frontProcess();
        return p.unixId() === ${opts.ownerPid} ? null : ${purpose === 'history' ? 'historyFocus' : 'readFocus'}(p);`, 5000)
      checkpoint(gen)
      if (!focus?.scope) return focus
      const { scope, ...field } = focus
      const scopeId = createHash('sha256').update(scope).digest('hex')
      historyScope = { id: scopeId, signature: scope }
      return { ...field, scopeId }
    },
    elementState: (id) => live(id, true),
    invoke: async (id, expected) => {
      if (expected) {
        await live(id, true, expected)
        return 'invoked'
      }
      await clickElement(id, generation)
      return 'clicked'
    },
    setValue: async (id, text, expected) => {
      if (expected) {
        await live(id, true, expected, text)
        return 'set'
      }
      const gen = generation
      const el = await clickElement(id, gen)
      const field = MAC_FIELDS.has(el.type)
      await enter(text, gen, field ? el : undefined, ids.get(id).ref.window.id)
      return field ? 'replaced' : 'typed'
    },
    elementRect: async (id) => {
      const { x, y, width, height } = await live(id)
      return { x, y, width, height }
    },
    elementAt: async () => null,
    search: async (q) => {
      const out = await tool('mdfind', ['-onlyin', homedir(), buildMdfindQuery(q)])
      const limit = Math.min(q.limit ?? 25, 100)
      const paths = out.split('\n').filter((p) => p && !/\/(node_modules|Library|\.[^/]+)\//.test(p))
      const hits: FileHit[] = []
      const gen = generation
      const deadline = Date.now() + 5000
      let partial = ''
      // Spotlight does not guarantee recency order. Bound concurrent stats and sort before limiting.
      for (let i = 0; i < paths.length; i += 32) {
        checkpoint(gen)
        if (Date.now() > deadline) {
          partial = 'Spotlight result indexing timed out before all dates were checked'
          break
        }
        await Promise.all(paths.slice(i, i + 32).map(async (path) => {
          const s = await stat(path).catch(() => null)
          if (s) hits.push(fileHit(path, s.isDirectory(), s.mtime.toISOString(), s.size))
          else partial = 'some Spotlight results were inaccessible'
        }))
      }
      const page = hits.sort((a, b) => (b.modified ?? '').localeCompare(a.modified ?? '') || a.path.localeCompare(b.path)).slice(0, limit)
      return partial ? Object.assign(page, { partial }) : page
    },
    open: async (target) => {
      const looksLikePath = /^(\/|~|[a-z][a-z0-9+.-]*:)/i.test(target)
      await tool('open', looksLikePath ? [target.replace(/^~/, homedir())] : ['-a', target])
    },
    reveal: async (path) => void (await tool('open', ['-R', path])),
    cancel: async () => cancel(),
    dispose: cancel
  }
}
