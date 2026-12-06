// macOS adapter, experimental: it follows the same Platform contract as Windows but hasn't run on
// a Mac yet. It uses only tools that ship with the OS: `osascript -l JavaScript` (CoreGraphics
// events, System Events), `screencapture`, `sips`, `mdfind` and `open`. Coordinates are points.
// Needs Accessibility and Screen Recording permission for Tomo.
import type { ChildProcess } from 'node:child_process'
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { jpegSize } from './linux'
import { runProcess } from './proc'
import { type FileHit, type Modifier, type Platform, type SearchQuery, type UiElement, type WindowInfo, comboParts, fileHit } from './types'

/** Called with every process the adapter starts (set by makeMacPlatform), so quitting can end them. */
let track: (p: ChildProcess) => void = () => {}

/** A command that runs longer than this is killed and fails (an Accessibility call can hang on a busy app). */
export const MAC_TIMEOUT_MS = 20_000
/** After a timeout's SIGKILL, how long before the call stops waiting for the pipes to close. */
const MAC_KILL_GRACE_MS = 2_000

/** Runs one of the OS's tools and gives back what it printed. SIGKILL at the timeout: nothing here has anything to save. */
const run = async (cmd: string, args: string[], input?: string, timeoutMs = MAC_TIMEOUT_MS): Promise<string> => {
  const r = await runProcess(cmd, args, { input, timeoutMs, kill: ['SIGKILL'], graceMs: MAC_KILL_GRACE_MS, started: (p) => track(p) })
  if (r.timedOut)
    throw new Error(`${cmd} didn't finish within ${Math.round(timeoutMs / 1000)} s (the app may be showing a dialog or not responding), so it was stopped. Look at the screen before going on.`)
  if (r.code !== 0) throw new Error(r.err.trim() || `${cmd} failed`)
  return r.out.toString('utf8').trim()
}
export type MacTool = typeof run
/** What runs the tools: `run`, or a test's stand-in (set by makeMacPlatform). */
let tool: MacTool = run

/** Run a JXA snippet; the snippet's return value is JSON-encoded back. */
const jxa = async <T>(body: string): Promise<T> => {
  const out = await tool('osascript', ['-l', 'JavaScript', '-'], `function run(){ return JSON.stringify((function(){ ${body} })()) }`)
  return (out ? JSON.parse(out) : null) as T
}

/** ui_elements stops looking after this long and says the list is cut short, as on Windows. */
const UI_TREE_BUDGET_MS = 2500

/** How many ui_elements entries are kept, so ids from the last few lists still resolve. */
const MAX_KEPT = 2000

/**
 * The ui_elements id registry: ids are never reused, so an id from an older list still means the
 * same control or is reported stale. Keeps the most recent MAX_KEPT.
 */
export const makeElementIds = <E extends { id: number }>(max = MAX_KEPT) => {
  const kept = new Map<number, E>()
  let next = 1
  return {
    /** Give each element of a new list a fresh id and keep it. */
    add: (els: ReadonlyArray<Omit<E, 'id'>>): E[] =>
      els.map((e) => {
        const el = { ...e, id: next++ } as E
        kept.set(el.id, el)
        if (kept.size > max) kept.delete(kept.keys().next().value!)
        return el
      }),
    get: (id: number): E => {
      const el = kept.get(id)
      if (!el) throw new Error(`Element ${id} is stale or unknown (not in a recent control list); call ui_elements again`)
      return el
    }
  }
}

const KEY_CODES: Record<string, number> = {
  enter: 36, return: 36, tab: 48, space: 49, backspace: 51, delete: 117, del: 117, esc: 53, escape: 53,
  left: 123, right: 124, down: 125, up: 126, home: 115, end: 119, pageup: 116, pagedown: 121,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111
}
const MODIFIERS: Record<string, string> = {
  cmd: 'command down', command: 'command down', meta: 'command down', win: 'command down', super: 'command down',
  ctrl: 'control down', control: 'control down', alt: 'option down', option: 'option down', shift: 'shift down'
}

/** Punctuation keys by name, typed as their character. */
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

/** Width and height of a PNG, from the first 24 bytes of the file. */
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

const mouse = (events: Array<[type: number, x: number, y: number, clickState?: number]>, button = 0, flags = 0) =>
  jxa<null>(`
    ObjC.import('CoreGraphics');
    const evs = ${JSON.stringify(events)};
    for (const [t, x, y, n] of evs) {
      const e = $.CGEventCreateMouseEvent(null, t, $.CGPointMake(x, y), ${button});
      if (n) $.CGEventSetIntegerValueField(e, 1, n);
      if (${flags}) $.CGEventSetFlags(e, ${flags});
      $.CGEventPost(0, e);
      delay(0.03);
    }
    return null;`)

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

/** Text field roles, whose text type_text replaces. */
const MAC_FIELDS = new Set(['TextField', 'TextArea', 'ComboBox'])

/** `ownerPid` is Tomo's main process: its windows are never targets. `run` (tests) stands in for the OS's tools. */
export const makeMacPlatform = (opts: { ownerPid: number; track?: (p: ChildProcess) => void; run?: MacTool }): Platform => {
  if (opts.track) track = opts.track
  tool = opts.run ?? run
  let remembered = ''
  const ids = makeElementIds<UiElement>()

  const frontApp = () =>
    jxa<{ name: string; pid: number; title: string }>(`
      const se = Application('System Events');
      const p = se.processes.whose({ frontmost: true })[0];
      let title = '';
      try { title = p.windows[0].name() || '' } catch (e) {}
      return { name: p.name(), pid: p.unixId(), title };`)

  /** The app of the frontmost normal window that isn't Tomo's: the app the user was in before. */
  const appBelow = () =>
    jxa<string | null>(`
      ObjC.import('CoreGraphics');
      const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || [];
      const w = list.find((w) => w.kCGWindowLayer === 0 && w.kCGWindowOwnerPID !== ${opts.ownerPid});
      return w ? w.kCGWindowOwnerName : null;`)

  const own = (f: { pid: number }) => f.pid === opts.ownerPid

  const target = async (): Promise<WindowInfo> => {
    const f = await frontApp()
    if (own(f) && remembered) return { title: '', process: remembered }
    return { title: f.title, process: f.name }
  }

  const element = ids.get
  /** A plain left click in the middle of a listed element. */
  const clickElement = (el: UiElement) => {
    const cx = el.x + el.width / 2
    const cy = el.y + el.height / 2
    return mouse([
      [5, cx, cy],
      [1, cx, cy, 1],
      [2, cx, cy, 1]
    ])
  }

  return {
    name: 'macos',
    remember: async () => {
      const f = await frontApp()
      if (!own(f)) remembered = f.name
      else remembered = (await appBelow().catch(() => null)) ?? remembered
      return own(f) ? { title: '', process: remembered } : { title: f.title, process: f.name }
    },
    restoreFocus: async () => {
      const f = await frontApp()
      // Another app is in front already (or there is none to go back to): that is the answer, and
      // it isn't asked for a second time. This runs before every action.
      if (!own(f) || !remembered) return { title: f.title, process: f.name }
      await jxa(`Application(${JSON.stringify(remembered)}).activate(); return null`)
      return target()
    },
    foreground: target,
    windows: () =>
      jxa(`
        const se = Application('System Events');
        return se.processes.whose({ backgroundOnly: false })().filter(p => p.unixId() !== ${opts.ownerPid}).slice(0, 40).map(p => {
          let title = ''; try { title = p.windows[0].name() || '' } catch (e) {}
          return { title, process: p.name() };
        });`),
    focusWindow: async (title) => {
      await jxa(`
        const se = Application('System Events');
        const needle = ${JSON.stringify(title.toLowerCase())};
        const p = se.processes.whose({ backgroundOnly: false })().find(p => {
          if (p.unixId() === ${opts.ownerPid}) return false;
          if (p.name().toLowerCase() === needle) return true;
          try { return p.windows().some(w => (w.name() || '').toLowerCase().includes(needle)) } catch (e) { return false }
        });
        if (!p) throw new Error('No open window matches ' + needle);
        p.frontmost = true;
        return null;`)
      const info = await target()
      remembered = info.process
      return info
    },
    screenshot: async (maxWidth, o = {}) => {
      const dir = await mkdtemp(join(tmpdir(), 'chat-v2-shot-'))
      const png = join(dir, 'shot.png')
      const jpg = join(dir, 'shot.jpg')
      const r = o.region
      try {
        // -C draws the pointer in. A region (-R, in points) is captured at the display's pixel density.
        const where = r ? [`-R${Math.round(r.x)},${Math.round(r.y)},${Math.max(1, Math.round(r.width))},${Math.max(1, Math.round(r.height))}`] : ['-m']
        // While the capture runs, the frame and the app in front are read. -m captures the primary
        // display (the one with the menu bar): screens[0], not mainScreen, which is the display
        // with keyboard focus and would scale every point wrong with the app on another display.
        const [, screen, window] = await Promise.all([
          tool('screencapture', ['-x', '-C', ...where, '-t', 'png', png]),
          r
            ? { width: r.width, height: r.height }
            : jxa<{ width: number; height: number }>(`
          ObjC.import('AppKit'); const f = $.NSScreen.screens.objectAtIndex(0).frame;
          return { width: f.size.width, height: f.size.height };`),
          target()
        ])
        const { width: px, height: py } = await pngSizeOf(png)
        const k = Math.min(1, maxWidth / px, o.maxHeight && py ? o.maxHeight / py : 1)
        // Made a JPEG once, at its final size: a JPEG shrunk and saved again smears small text.
        await tool('sips', ['-s', 'format', 'jpeg', ...(k < 1 ? ['--resampleWidth', String(Math.max(1, Math.round(px * k)))] : []), png, '--out', jpg])
        const image = await readFile(jpg)
        const { width: imageWidth, height: imageHeight } = jpegSize(image)
        return { data: image.toString('base64'), mime: 'image/jpeg', imageWidth, imageHeight, screen: { x: r?.x ?? 0, y: r?.y ?? 0, ...screen }, window }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    cursor: () => jxa(`ObjC.import('CoreGraphics'); const p = $.CGEventGetLocation($.CGEventCreate(null)); return { x: p.x, y: p.y };`),
    move: async (x, y) => void (await mouse([[5, x, y]])),
    click: async (x, y, button, count, modifiers = []) => {
      const [down, up, btn] = button === 'right' ? [3, 4, 1] : button === 'middle' ? [25, 26, 2] : [1, 2, 0]
      const evs: Array<[number, number, number, number?]> = [[5, x, y]]
      for (let i = 1; i <= Math.min(3, Math.max(1, count)); i++) evs.push([down, x, y, i], [up, x, y, i])
      // The modifiers ride on the mouse events' flags, so no key is ever left held.
      await mouse(evs, btn, mouseFlags(modifiers))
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
      await mouse([[5, x, y]])
      await jxa(`
        ObjC.import('CoreGraphics');
        const e = $.CGEventCreateScrollWheelEvent(null, 1, 2, ${-Math.round(dy) * 3}, ${Math.round(dx) * 3});
        $.CGEventPost(0, e); return null;`)
    },
    type: async (text) => {
      await jxa(`Application('System Events').keystroke(${JSON.stringify(text)}); return null`)
    },
    keys: async (combo) => {
      const k = macCombo(combo)
      const using = k.mods.length ? `, { using: ${JSON.stringify(k.mods)} }` : ''
      await jxa(
        'code' in k
          ? `Application('System Events').keyCode(${k.code}${using}); return null`
          : `Application('System Events').keystroke(${JSON.stringify(k.char)}${using}); return null`
      )
    },
    otherWindows: true,
    uiTree: async (max, o = {}) => {
      const needle = (o.window ?? '').trim().toLowerCase()
      const r = await jxa<{ elements: Array<Omit<UiElement, 'id'>>; truncated: boolean; window: WindowInfo | null }>(`
        const se = Application('System Events');
        const needle = ${JSON.stringify(needle)};
        let p = null, win = null;
        if (needle) {
          // Another window, by app name or part of its title (not Tomo's).
          for (const q of se.processes.whose({ backgroundOnly: false })()) {
            if (q.unixId() === ${opts.ownerPid}) continue;
            if (q.name().toLowerCase() === needle) { p = q; try { win = q.windows[0] } catch (e) {} break; }
            let m = null;
            try { m = q.windows().find(w => (w.name() || '').toLowerCase().includes(needle)) } catch (e) {}
            if (m) { p = q; win = m; break; }
          }
          if (!p) throw new Error('No open window matches ' + needle);
        } else {
          p = se.processes.whose({ frontmost: true })[0];
          try { win = p.windows[0] } catch (e) {}
        }
        const out = []; let truncated = false;
        const want = new Set(['AXButton','AXCheckBox','AXRadioButton','AXTextField','AXTextArea','AXPopUpButton','AXMenuItem','AXMenuButton','AXLink','AXTab','AXRow','AXCell','AXSlider','AXComboBox','AXStaticText']);
        // Roles whose AXValue is state: a field's text, a check box's 0/1/2, a radio button's or tab's 1.
        const valued = new Set(['AXCheckBox','AXRadioButton','AXTab','AXTextField','AXTextArea','AXComboBox','AXSlider','AXPopUpButton']);
        let all = [];
        try { all = win.entireContents() } catch (e) {}
        // Each element below costs several round trips to its app; a window with thousands of
        // them (a browser, an editor) gives a list cut short rather than running into the timeout.
        const t0 = Date.now();
        for (const el of all) {
          if (Date.now() - t0 > ${UI_TREE_BUDGET_MS}) { truncated = true; break; }
          try {
            const role = el.role(); if (!want.has(role)) continue;
            const name = el.name() || el.description() || el.title() || '';
            const [x, y] = el.position(); const [w, h] = el.size();
            if (w < 2 || h < 2) continue;
            if (out.length >= ${max}) { truncated = true; break; }
            const e = { type: role.replace('AX',''), name: String(name).slice(0, 120), x, y, width: w, height: h };
            if (role !== 'AXStaticText') {
              try { if (el.enabled() === false) e.disabled = true } catch (x) {}
              if (valued.has(role)) {
                try {
                  const v = el.value();
                  if (role === 'AXCheckBox') e.checked = v === 1 ? true : v === 2 ? 'mixed' : false;
                  else if (role === 'AXRadioButton' || role === 'AXTab') { if (v === 1) e.selected = true }
                  else if (v != null && v !== '' && el.subrole() !== 'AXSecureTextField') e.value = String(v).replace(/\\s+/g, ' ').slice(0, 80);
                } catch (x) {}
              }
              if (role === 'AXRow') { try { if (el.selected()) e.selected = true } catch (x) {} }
            }
            out.push(e);
          } catch (e) {}
        }
        let title = '';
        try { title = win ? win.name() || '' : '' } catch (e) {}
        return { elements: out, truncated, window: needle ? { title, process: p.name() } : null };`)
      const elements = ids.add(r.elements)
      return { window: r.window ?? (await target()), elements, ...(r.truncated ? { truncated: true } : {}) }
    },
    invoke: async (id) => {
      await clickElement(element(id))
      return 'clicked'
    },
    setValue: async (id, text) => {
      const el = element(id)
      await clickElement(el)
      // A field's text is replaced, as UI Automation's ValuePattern does on Windows.
      const field = MAC_FIELDS.has(el.type)
      if (field) await jxa(`Application('System Events').keystroke('a', { using: ['command down'] }); return null`)
      await jxa(`Application('System Events').keystroke(${JSON.stringify(text)}); return null`)
      return field ? 'replaced' : 'typed'
    },
    elementRect: async (id) => {
      const el = element(id)
      return { x: el.x, y: el.y, width: el.width, height: el.height }
    },
    elementAt: async () => null,
    search: async (q) => {
      const out = await tool('mdfind', ['-onlyin', homedir(), buildMdfindQuery(q)]).catch(() => '')
      const limit = Math.min(q.limit ?? 25, 100)
      const paths = out
        .split('\n')
        .filter((p) => p && !/\/(node_modules|Library|\.[^/]+)\//.test(p))
        .slice(0, limit)
      const hits = await Promise.all(
        paths.map(async (path): Promise<FileHit | null> => {
          const s = await stat(path).catch(() => null)
          return s && fileHit(path, s.isDirectory(), s.mtime.toISOString(), s.size)
        })
      )
      return hits.filter((h): h is FileHit => h !== null).sort((a, b) => (b.modified ?? '').localeCompare(a.modified ?? ''))
    },
    open: async (target) => {
      const looksLikePath = /^(\/|~|[a-z][a-z0-9+.-]*:)/i.test(target)
      await tool('open', looksLikePath ? [target.replace(/^~/, homedir())] : ['-a', target])
    },
    reveal: async (path) => void (await tool('open', ['-R', path])),
    dispose: () => {}
  }
}

/** For tests: the tool runner, with its timeout. */
export { run as runMacTool }
