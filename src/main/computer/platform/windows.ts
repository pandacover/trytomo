import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOST_CS, HOST_PS1 } from './hostSource'
import { runProcess } from './proc'
import { withStroke } from './stroke'
import { DesktopInputError, type LookupReason, type FocusedControl, type Platform, type PointHit, type ScreenRect, type SearchQuery, type Screenshot, type UiElement, type WindowInfo, fileHit, observationRect } from './types'

interface HostWindow {
  hwnd?: number
  pid?: number
  monitor?: ScreenRect
  displayId?: string
  bounds?: ScreenRect
  title: string
  process: string
  modal?: boolean
  /** A visible embedded dialog may affect only part of the window. */
  dialogHint?: boolean
  busy?: boolean
  elevated?: boolean
  hostElevated?: boolean
  minimized?: boolean
}

const toWindow = (w: HostWindow): WindowInfo => ({
  ...(w.hwnd ? { id: `${w.pid}:${w.hwnd}` } : {}),
  ...(w.monitor ? { screen: w.monitor } : {}),
  ...(w.displayId ? { displayId: w.displayId } : {}),
  ...(w.bounds ? { bounds: w.bounds } : {}),
  ...(w.modal ? { modal: true } : {}),
  ...(w.dialogHint ? { dialogHint: true } : {}),
  ...(w.busy !== undefined ? { busy: w.busy } : {}),
  title: w.title,
  process: w.process,
  ...(w.elevated && !w.hostElevated ? { blocked: true } : {})
})

const sqlString = (s: string) => s.replace(/'/g, "''")
const likeWord = (s: string) => sqlString(s.replace(/[%_[\]]/g, ''))

export const buildSearchSql = (q: SearchQuery, scope = homedir()): string => {
  const where: string[] = [`SCOPE='file:${sqlString(scope.replace(/\\/g, '/'))}'`]
  for (const word of (q.name ?? '').split(/\s+/).filter(Boolean)) {
    where.push(`System.FileName LIKE '%${likeWord(word)}%'`)
  }
  if (q.contains?.trim()) where.push(`FREETEXT('${sqlString(q.contains.trim())}')`)
  const exts = (q.extensions ?? []).map((e) => (e.startsWith('.') ? e : `.${e}`).toLowerCase())
  if (exts.length) where.push(`(${exts.map((e) => `System.FileExtension = '${sqlString(e)}'`).join(' OR ')})`)
  if (q.kind === 'folder') where.push(`System.ItemType = 'Directory'`)
  if (q.kind === 'file') where.push(`System.ItemType <> 'Directory'`)
  if (q.modifiedWithinDays && q.modifiedWithinDays > 0) {
    const since = new Date(Date.now() - q.modifiedWithinDays * 86_400_000)
    where.push(`System.DateModified >= '${since.toISOString().slice(0, 19).replace('T', ' ')}'`)
  }
  // Keep results human: skip dependency caches, app data, and dot-folders.
  for (const noise of ['\\node_modules\\', '\\AppData\\', '\\.', '\\$Recycle.Bin\\']) {
    where.push(`System.ItemPathDisplay NOT LIKE '%${sqlString(noise)}%'`)
  }
  const limit = Math.min(Math.max(q.limit ?? 25, 1), 100)
  return (
    `SELECT TOP ${limit} System.ItemPathDisplay, System.DateModified, System.Size, System.ItemType ` +
    `FROM SYSTEMINDEX WHERE ${where.join(' AND ')} ORDER BY System.DateModified DESC`
  )
}

// ---------------------------------------------------------------- host channel

interface HostMsg {
  ready?: boolean
  id?: number
  ok?: boolean
  result?: unknown
  error?: string
}

/**
 * How long a host call may run before it counts as hung. A UI Automation call can block for as
 * long as the app does, which would hold the serial lane for every later call. Control reads have
 * time budgets but always finish their first branch.
 */
export const hostTimeout = (method: string, params: Record<string, unknown> = {}): number => {
  if (method === 'screenshot' && params['observation']) return 2000
  if (method === 'pointerPath') return 5000
  if (method === 'sleep') return Number(params['ms'] ?? 100) + 10_000
  // setValue may type the whole text in one call where the control has no value to set.
  // Leave room for slow accessibility providers during the intervening focus checks.
  if (method === 'type' || method === 'setValue') return 15_000 + 20 * String(params['text'] ?? '').length
  if (method === 'uiTree' || method === 'elementAt' || method === 'sql') return 30_000
  // Only a note after an action: a slow app shouldn't hold the reply up for long.
  if (method === 'focused' || method === 'elementState') return 5_000
  return 15_000
}

/** How long the host may take to start and say it is ready, its first C# compile included. */
export const HOST_READY_MS = 60_000

export class HostTimeout extends Error {
  override readonly name = 'HostTimeout'
}

/** Responses can arrive out of order. A timeout triggers a host restart through onTimeout. */
export const makeHostChannel = (
  write: (line: string) => void,
  opts: {
    timeout?: (method: string, params: Record<string, unknown>) => number
    onTimeout?: (method: string) => void
    readyTimeoutMs?: number
  } = {}
) => {
  const timeoutOf = opts.timeout ?? hostTimeout
  let nextId = 1
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let markReady!: () => void
  let failReady!: (e: Error) => void
  const ready = new Promise<void>((res, rej) => {
    markReady = res
    failReady = rej
  })
  ready.catch(() => {}) // surfaced through call()
  let dead: Error | null = null
  let isReady = false
  // A host that runs but never says it is ready (a compile held up by antivirus, a load that
  // blocks) used to hold every call forever, since a call's own timer starts after `ready`.
  const readyMs = opts.readyTimeoutMs ?? HOST_READY_MS
  const readyTimer = setTimeout(() => {
    if (isReady || dead) return
    fail(new HostTimeout(`The Windows control host didn't start within ${Math.round(readyMs / 1000)} s, so it was restarted. Try again.`))
    opts.onTimeout?.('start')
  }, readyMs)
  readyTimer.unref?.()

  const onLine = (raw: string) => {
    const line = raw.trim()
    if (!line) return
    let msg: HostMsg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.ready) {
      isReady = true
      clearTimeout(readyTimer)
      return void markReady()
    }
    const p = msg.id != null ? pending.get(msg.id) : undefined
    if (!p) return
    pending.delete(msg.id!)
    if (msg.ok) return void p.resolve(msg.result)
    const err = new Error(msg.error ?? 'Host error')
    if (msg.error === 'Cancelled') err.name = 'Cancelled'
    p.reject(err)
  }

  const fail = (e: Error) => {
    clearTimeout(readyTimer)
    dead = e
    failReady(e)
    for (const p of pending.values()) p.reject(e)
    pending.clear()
  }

  const call = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    await ready
    if (dead) throw dead
    const id = nextId++
    return new Promise<T>((resolve, reject) => {
      const ms = timeoutOf(method, params)
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return
        // A slow PrintWindow runs independently of input. Retire its result
        // without restarting the host or dropping the user's control IDs.
        if (method === 'screenshot' && params['observation']) {
          reject(new HostTimeout('Window observation timed out'))
          return
        }
        reject(
          new HostTimeout(
            `The Windows control host didn't finish "${method}" within ${Math.round(ms / 1000)} s (the app may be showing a dialog or not responding), so it was restarted. Look at the screen before going on; element ids from earlier lists are gone.`
          )
        )
        opts.onTimeout?.(method)
      }, ms)
      timer.unref?.()
      const done = <A>(f: (a: A) => void) => (a: A) => {
        clearTimeout(timer)
        f(a)
      }
      pending.set(id, { resolve: done(resolve as (v: unknown) => void), reject: done(reject) })
      write(JSON.stringify({ id, method, params }) + '\n')
    })
  }

  return { call, onLine, fail, pending: () => pending.size }
}

/**
 * Write host.ps1 and host.cs to a folder named by their hash and return the script's path. The
 * compiled DLL is cached in the same folder, so a new version compiles once and old ones stay
 * out of its way.
 */
export const installHost = (base = join(process.env.LOCALAPPDATA ?? tmpdir(), 'chat-v2', 'computer-host')): string => {
  const hash = createHash('sha256').update(HOST_PS1).update(HOST_CS).digest('hex').slice(0, 16)
  const dir = join(base, hash)
  const script = join(dir, 'host.ps1')
  if (!existsSync(script)) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'host.cs'), HOST_CS)
    // Last, so a half-written folder is never taken for a finished one.
    writeFileSync(script, HOST_PS1)
  }
  return script
}

/**
 * Start host.ps1 and connect a channel to it. A call that hangs past its timeout ends the host:
 * the calls queued behind it fail and `onExit` runs at once, so the next call starts a new host.
 */
export const startHost = (
  script: string,
  ownerPid: number,
  onExit: () => void = () => {},
  track: (p: ChildProcessWithoutNullStreams) => void = () => {},
  timeout?: (method: string, params: Record<string, unknown>) => number
) => {
  const proc: ChildProcessWithoutNullStreams = spawn(
    'powershell.exe',
    ['-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-ElectronPid', String(ownerPid)],
    { stdio: 'pipe', windowsHide: true }
  )
  track(proc)
  const host = makeHostChannel(
    (line) => {
      if (!proc.stdin.destroyed) proc.stdin.write(line)
    },
    {
      ...(timeout ? { timeout } : {}),
      onTimeout: (method) => {
        host.fail(new Error(`The Windows control host was restarted because "${method}" hung. Try again.`))
        stop()
        onExit()
      }
    }
  )
  let buf = ''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk: string) => {
    buf += chunk
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      host.onLine(buf.slice(0, nl))
      buf = buf.slice(nl + 1)
    }
  })
  let err = ''
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk: string) => {
    if (err.length < 4000) err += chunk
  })
  proc.stdin.on('error', () => undefined)
  proc.on('error', (e) => host.fail(new Error(`Couldn't start the Windows control host: ${e.message}`)))
  proc.on('close', (code) => {
    host.fail(new Error(`Windows control host exited (${code}). ${err.trim().slice(0, 400)}`))
    onExit()
  })
  const stop = () => {
    try {
      proc.stdin.end()
    } catch {}
    proc.kill()
  }
  return { call: host.call, stop }
}

// ---------------------------------------------------------------- platform

/** Lazily start the PowerShell host. When Tomo has focus, target the user's previous app. */
export const makeWindowsPlatform = (opts: {
  ownerPid: number
  hostDir?: string
  track?: (p: ChildProcessWithoutNullStreams) => void
  /** Per-call timeouts (tests); `hostTimeout` by default. */
  timeout?: (method: string, params: Record<string, unknown>) => number
}): Platform => {
  let host: ReturnType<typeof startHost> | null = null
  // Element ids continue across host restarts, so an id from a dead host is never reused.
  let nextElementId = 1
  const call = <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    if (!host) {
      const h = startHost(
        installHost(opts.hostDir),
        opts.ownerPid,
        () => {
          if (host === h) host = null
        },
        opts.track,
        opts.timeout
      )
      host = h
    }
    return host.call<T>(method, params)
  }

  return {
    name: 'windows',
    remember: async () => toWindow(await call<HostWindow>('remember')),
    restoreFocus: async () => toWindow(await call<HostWindow>('restoreFocus')),
    foreground: async () => toWindow(await call<HostWindow>('foreground')),
    actualForeground: async () => toWindow(await call<HostWindow>('actualForeground')),
    windows: async () => (await call<HostWindow[]>('windows')).map((w) => ({ ...toWindow(w), minimized: !!w.minimized })),
    focusWindow: async (title) => toWindow(await call<HostWindow>('focusWindow', { title })),
    screenshot: async (maxWidth, o = {}) => {
      const r = o.observation ? observationRect(o.observation) : o.region
      const scope = o.observation ? {
        observation: { id: o.observation.id, screen: o.observation.screen, bounds: o.observation.bounds, displayId: o.observation.displayId }
      } : {}
      const region = r ? { rx: Math.round(r.x), ry: Math.round(r.y), rw: Math.max(1, Math.round(r.width)), rh: Math.max(1, Math.round(r.height)) } : {}
      const s = await call<Omit<Screenshot, 'window'> & { window: HostWindow; encodingMs?: number }>('screenshot', { maxWidth, ...(o.onEncode ? { timing: 1 } : {}), ...(o.cursor === false ? { hideCursor: 1 } : {}), ...(o.maxHeight ? { maxHeight: o.maxHeight } : {}), ...scope, ...region })
      if (s.encodingMs != null) o.onEncode?.(s.encodingMs)
      return { ...s, window: toWindow(s.window) }
    },
    cursor: () => call('cursor'),
    pressed: () => call<{ x: number; y: number } | null>('pressed'),
    move: async (x, y) => void (await call('move', { x: Math.round(x), y: Math.round(y) })),
    click: async (x, y, button, count, modifiers = [], hitId, expectedForm, editorEvidence) => {
      const result = await call<{ reason?: LookupReason; moved?: { x: number; y: number } } | null>('click', {
        x, y, button, count, ...(hitId && { hitId }), ...(expectedForm && { expectedForm }),
        ...(editorEvidence && { editorEvidence }), ...(modifiers.length ? { mods: modifiers.join(',') } : {})
      })
      if (result?.reason) throw new DesktopInputError(result.reason, result.moved)
    },
    checksPathSurface: true,
    verifyCanvasStroke: (x, y, surface, brush) => call<string | null>('verifyCanvasStroke', { x, y, surface, brush }),
    pointerPath: async (points, _target, signal, guard) => {
      signal.throwIfAborted()
      const stop = () => void host?.call('cancel').catch(() => undefined)
      signal.addEventListener('abort', stop, { once: true })
      try {
        await withStroke(signal, (marker) => call<void>('pointerPath', { points, ...guard, marker }), async (marker) => {
          const r = await runProcess('powershell.exe', [
            '-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
            '-File', installHost(opts.hostDir), '-ReleaseStroke', marker
          ], { timeoutMs: 3000, graceMs: 500, kill: ['SIGKILL'] })
          if (r.timedOut || r.code !== 0) throw new Error('Windows could not confirm pointer release. Check the mouse button.')
        })
      } finally {
        signal.removeEventListener('abort', stop)
      }
    },
    drag: async (x1, y1, x2, y2) => void (await call('drag', { x1, y1, x2, y2 })),
    scroll: async (x, y, dy, dx) => void (await call('scroll', { x, y, dy, dx })),
    type: async (text) => void (await call('type', { text })),
    keys: async (combo, check) => {
      const result = await call<{reason?: LookupReason} | null>('keys', { combo, ...check, ...check?.point })
      if (result?.reason) throw new DesktopInputError(result.reason)
    },
    otherWindows: true,
    focused: (purpose) => call<FocusedControl | null>('focused', { purpose }),
    uiTree: async (max, o = {}) => {
      const r = await call<{ window: HostWindow; elements: UiElement[]; truncated?: boolean }>('uiTree', {
        max,
        firstId: nextElementId,
        ...(o.panelFor && { panelFor: o.panelFor }),
        ...(o.editorContext ? { editorContext: true } : {}),
        ...(o.name?.trim() ? { name: o.name.trim() } : {}),
        ...(o.window?.trim() ? { title: o.window.trim() } : {})
      })
      for (const e of r.elements) nextElementId = Math.max(nextElementId, e.id + 1)
      return { window: toWindow(r.window), elements: r.elements, ...(r.truncated ? { truncated: true } : {}) }
    },
    invoke: (id, expected) => call('invoke', { id, expected }),
    setValue: (id, text, expected) => call('setValue', { id, text, expected }),
    elementState: (id) => call<UiElement>('elementState', { id }),
    elementRect: (id) => call<ScreenRect>('elementRect', { id }),
    elementAt: (x, y) => call<ScreenRect | null>('elementAt', { x: Math.round(x), y: Math.round(y) }),
    pointAt: async (x, y, budgetMs = 1500, purpose) => {
      const r = await call<Omit<PointHit, 'window'> & { window: HostWindow } | null>('pointAt', { x: Math.round(x), y: Math.round(y), budgetMs: Math.round(budgetMs), ...(purpose && { purpose }) })
      return r && { ...r, window: toWindow(r.window) }
    },
    search: async (q) => {
      const rows = await call<Array<Record<string, unknown>>>('sql', { query: buildSearchSql(q) })
      return rows.map((r) =>
        fileHit(
          String(r['SYSTEM.ITEMPATHDISPLAY'] ?? ''),
          r['SYSTEM.ITEMTYPE'] === 'Directory',
          (r['SYSTEM.DATEMODIFIED'] as string | null) ?? null,
          (r['SYSTEM.SIZE'] as number | null) ?? null
        )
      )
    },
    open: async (target) => void (await call('open', { target })),
    reveal: async (path) => void (await call('reveal', { path })),
    cancel: async () => void (host ? await host.call('cancel') : undefined),
    dispose: () => {
      host?.stop()
      host = null
    }
  }
}
