import { changeProbeJs, dropObservationJs, WATCH_PAGE_JS, type PageSignals } from './pageSignals'
import { waitForDocument, watchPage } from './pageReadiness'
// Type-only: the Electron lookup is injected, so this module loads outside Electron (tests).
import type { WebContents } from 'electron'
import { Context, Effect, Layer, Schema, Semaphore } from 'effect'
import type { BrowserEvent, BrowserOwner, ElementInfo } from '@shared/types'
import type { BrowserDraft } from '../agent/runtime/batch'
import { normalizeUrl } from '@shared/url'
import { checkPagePrivacy, FIELD_PRIVACY_JS } from './browserPrivacy'
import { errorMessage } from '../errors'
import { sleep, within } from '../bounded'
import { hiddenReads, type CreateReadView } from './HiddenReads'
import { comboParts } from '../computer/platform/types'
import { BEGIN_OBSERVATION_JS, INTERACTIVE, observeShotJs, TARGET_WORLD, targetJs, type BrowserPoint, type BrowserTarget, type Check } from './browserTargets'

export class BrowserError extends Schema.TaggedError<BrowserError>()('BrowserError', { message: Schema.String, stale: Schema.optional(Schema.Boolean), refresh: Schema.optional(Schema.Boolean) }) {}

export interface BrowserGuards {
  /** The observation this pending action was planned against. */
  observation?: string
  /** Chromium is receiving an input event, past the permission and target checks. */
  onDispatch?: () => void
  beforeInput?: () => string | null
  canObserve?: () => boolean
}

export interface PageSnapshot {
  observation?: string
  url: string
  title: string
  elements: string
  text: string
  scroll: { y: number; height: number; viewport: number }
}

const emptySnapshot = (): PageSnapshot => ({ url: '', title: '', elements: '', text: '', scroll: { y: 0, height: 0, viewport: 0 } })

/** A page's readable text: headings, paragraphs, lists, tables and code, in order. */
export interface Reading {
  url: string
  title: string
  text: string
}

export interface SearchResult {
  title: string
  url: string
  snippet: string
}

export interface Shot {
  observation?: string
  /** JPEG data URL, downscaled for sending to a model. */
  dataUrl: string
  png: Uint8Array<ArrayBuffer>
}

export interface Recording {
  path: string
  seconds: number
}

/** The panel's answer to a `record` event, once a finished video has been written to `path`. */
export type PanelReply = { ok: true; path?: string; seconds?: number } | { ok: false; error: string }

export const PAGE_SCRIPT_MS = 10_000
export const PAGE_EVALUATE_MS = 30_000
export const PAGE_COMMAND_MS = 10_000
const SHOT_MAX_WIDTH = 1280
/** Match the recorder’s 30 fps to avoid sending unused JPEGs across IPC twice. */
export const FRAME_MS = 30

const snapshotContent = `
  ${FIELD_PRIVACY_JS}
  const MAX = 300
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05
  }
  const sel = ${JSON.stringify(INTERACTIVE)}
  const clip = (s, n) => fields.clean(s).trim().replace(/\\s+/g, ' ').slice(0, n)
  let n = 0
  // Native modal dialogs make the rest of the document inert. A refreshed
  // observation should only offer controls the user can interact with.
  const modal = state.changes && (document.activeElement?.closest('dialog:modal') || document.querySelector('dialog:modal'))
  const lines = modal ? ['Active modal dialog. Other page controls are blocked.'] : []
  for (const el of (modal || document).querySelectorAll(sel)) {
    if (n >= MAX) break
    if (!visible(el)) continue
    const ref = 'e' + observation + '-' + ++n
    const emptyEditor = el.form && (el.tagName === 'TEXTAREA' ||
      el.tagName === 'INPUT' && ['text', 'search', 'url', 'email', 'tel'].includes(el.type)) &&
      !fields.state.has(el) && !el.disabled && !el.readOnly && el.value === ''
    refs.set(ref, { ...remember(el), emptyEditor, attributes: state.attributes?.(el),
      wasBlank: !!state.attributes && !fields.state.has(el) && el.value === '' })
    const tag = el.tagName.toLowerCase()
    const role = fields.clean(el.getAttribute('role')) || (tag === 'a' ? 'link' : tag === 'input' ? 'input:' + (el.type || 'text') : tag)
    const name = clip(fields.name(el), 80)
    const extra = []
    if (fields.state.has(el)) extra.push('protected', fields.state.get(el))
    else if ((tag === 'input' || tag === 'textarea') && el.value) extra.push('value="' + clip(el.value, 40) + '"')
    if (el.placeholder) extra.push('placeholder="' + clip(el.placeholder, 40) + '"')
    if (el === document.activeElement) extra.push('focused')
    if (el.disabled) extra.push('disabled')
    if (el.checked) extra.push('checked')
    if (tag === 'a') extra.push('href="' + clip(el.getAttribute('href'), 80) + '"')
    const r = el.getBoundingClientRect()
    if (r.bottom < 0 || r.top > innerHeight) extra.push('offscreen')
    lines.push('[' + ref + '] ' + role + ' "' + name + '"' + (extra.length ? ' ' + extra.join(' ') : ''))
  }
  return {
    observation,
    url: fields.clean(location.href),
    title: fields.clean(document.title),
    elements: lines.join('\\n'),
    text: fields.clean((modal || document.body)?.innerText).replace(/\\n{3,}/g, '\\n\\n').slice(0, 5000),
    scroll: { y: Math.round(scrollY), height: document.documentElement.scrollHeight, viewport: innerHeight }
  }
`

/** Runs in the page: tags visible interactive elements with refs and summarises the page. */
const snapshotScript = (watch: boolean) => `(() => {
  ${BEGIN_OBSERVATION_JS}
  ${watch ? WATCH_PAGE_JS : ''}
  ${snapshotContent}
})()`

export const SNAPSHOT_JS = snapshotScript(false)
const WATCHED_SNAPSHOT_JS = snapshotScript(true)
const OBSERVE_FOCUS_JS = `(() => {
  ${BEGIN_OBSERVATION_JS}
  return observation
})()`

// Check the original observation without replacing the refs. A form value or
// checked state can change without a DOM mutation, so compare the redacted
// snapshot as well. Never interpolate page text into a script.
const CHECK_INITIAL_JS = `(() => {
  const state = globalThis[Symbol.for('tomo.observation')]
  if (!state || state.position() !== state.scroll ||
      state.focus?.el !== document.activeElement || document.readyState === 'loading') return null
  if (!state.valid()) {
    const signals = state.changes?.()
    if (!signals || signals.dialog || signals.targets.length || !state.refs.size ||
        !state.valid(state.refs.values().next().value)) return null
  }
  const { observation, remember } = state
  const refs = new Map()
  ${snapshotContent}
})()`

/**
 * Runs in the page: the main content as plain lines, without navigation, headers, footers,
 * sidebars, cookie banners or ads. Headings keep their level; list items and table rows keep
 * their shape, so steps like "Settings > Controls > Camera" survive.
 */
export const READ_JS = `(() => {
  ${FIELD_PRIVACY_JS}
  const SKIP = 'nav,header,footer,aside,script,style,noscript,template,svg,form,iframe,button,select,[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[role=search],[aria-hidden=true],[hidden],.ad,.ads,.advert,[class*=cookie],[id*=cookie],[class*=consent],[class*=newsletter],[class*=related],[class*=share],[class*=comment]'
  const pickRoot = () => {
    const tries = ['article', 'main', '[role=main]', '#mw-content-text', '.mw-parser-output', '#content', '.content', '.post', '.entry-content', '#main']
    let best = null
    for (const sel of tries) {
      for (const el of document.querySelectorAll(sel)) {
        const n = (el.innerText || '').length
        if (n > 400 && (!best || n > (best.innerText || '').length * 0.6)) { best = el; break }
      }
      if (best) break
    }
    return best || document.body
  }
  const root = pickRoot()
  if (!root) return { url: fields.clean(location.href), title: fields.clean(document.title), text: '' }
  const BLOCK = 'h1,h2,h3,h4,h5,h6,p,li,pre,blockquote,dt,dd,figcaption,tr,caption'
  const clean = (s) => String(s || '').replace(/[ \\t\\u00a0]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim()
  const lines = []
  let last = ''
  for (const el of root.querySelectorAll(BLOCK)) {
    if (el.closest(SKIP) && !root.matches(SKIP)) continue
    // The innermost block holds the text; an outer one would repeat it.
    if (el.tagName !== 'TR' && el.tagName !== 'PRE' && el.querySelector(BLOCK)) continue
    if (el.closest('pre') && el.tagName !== 'PRE') continue
    const r = el.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) continue
    const tag = el.tagName
    let text
    if (tag === 'TR') text = [...el.children].map((c) => clean(c.innerText)).filter(Boolean).join(' | ')
    else if (tag === 'PRE') text = '\\x60\\x60\\x60\\n' + String(el.innerText || '').trim() + '\\n\\x60\\x60\\x60'
    else text = clean(el.innerText)
    if (!text || text === last) continue
    last = text
    if (/^H[1-6]$/.test(tag)) text = '#'.repeat(Number(tag[1])) + ' ' + text
    else if (tag === 'LI') text = (el.parentElement && el.parentElement.tagName === 'OL' ? ([...el.parentElement.children].indexOf(el) + 1) + '. ' : '- ') + text
    else if (tag === 'BLOCKQUOTE') text = '> ' + text
    lines.push(text)
  }
  let text = lines.join('\\n')
  // Pages built from divs alone: fall back to the rendered text of the content area.
  if (text.length < 300) text = clean(root.innerText)
  return { url: fields.clean(location.href), title: fields.clean(document.title), text: fields.clean(text) }
})()`

/** Runs on a search results page (DuckDuckGo's HTML version, or Bing as a fallback). */
export const RESULTS_JS = `(() => {
  ${FIELD_PRIVACY_JS}
  const out = []
  const real = (href) => {
    try {
      const u = new URL(href, location.href)
      const target = u.searchParams.get('uddg')
      return target ? decodeURIComponent(target) : u.href
    } catch { return href }
  }
  for (const r of document.querySelectorAll('.result:not(.result--ad), li.b_algo')) {
    const a = r.querySelector('.result__a, h2 a')
    if (!a) continue
    const snippet = r.querySelector('.result__snippet, .b_caption p, p')
    out.push({ title: fields.clean(a.innerText).trim(), url: fields.clean(real(a.getAttribute('href'))), snippet: fields.clean(snippet?.innerText).trim().replace(/\\s+/g, ' ').slice(0, 300) })
    if (out.length >= 8) break
  }
  return out
})()`

const elementAtJs = (x: number, y: number) => `(() => {
  ${FIELD_PRIVACY_JS}
  const el = document.elementFromPoint(${x}, ${y})
  if (!el) return null
  const path = (node) => {
    const parts = []
    while (node && node.nodeType === 1 && parts.length < 6) {
      let part = node.tagName.toLowerCase()
      if (node.id) { parts.unshift(part + '#' + CSS.escape(node.id)); break }
      const cls = [...node.classList].slice(0, 2).map((c) => '.' + CSS.escape(c)).join('')
      const parent = node.parentElement
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === node.tagName)
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')'
      }
      parts.unshift(part + cls)
      node = parent
    }
    return parts.join(' > ')
  }
  const r = el.getBoundingClientRect()
  const protectedField = fields.touches(el)
  return {
    selector: fields.clean(path(el)),
    tag: el.tagName.toLowerCase(),
    text: fields.clean(protectedField ? fields.name(el) : el.innerText || el.value).trim().replace(/\\s+/g, ' ').slice(0, 160),
    html: protectedField ? '[protected field]' : fields.clean(el.outerHTML).slice(0, 1500),
    rect: { x: r.left, y: r.top, width: r.width, height: r.height }
  }
})()`

interface PageKey {
  key: string
  code: string
  vk: number
  text?: string
}
const KEYS: Record<string, PageKey> = {}
const named = (names: string, key: string, vk: number, text?: string) => {
  for (const n of names.split(' ')) KEYS[n] = { key, code: key === ' ' ? 'Space' : key, vk, ...(text ? { text } : {}) }
}
named('enter return', 'Enter', 13, '\r')
named('tab', 'Tab', 9)
named('escape esc', 'Escape', 27)
named('backspace', 'Backspace', 8)
named('delete del', 'Delete', 46)
named('insert ins', 'Insert', 45)
named('arrowup up', 'ArrowUp', 38)
named('arrowdown down', 'ArrowDown', 40)
named('arrowleft left', 'ArrowLeft', 37)
named('arrowright right', 'ArrowRight', 39)
named('home', 'Home', 36)
named('end', 'End', 35)
named('pageup pgup', 'PageUp', 33)
named('pagedown pgdn', 'PageDown', 34)
named('space spacebar', ' ', 32, ' ')
for (let n = 1; n <= 12; n++) named(`f${n}`, `F${n}`, 111 + n)
/** Punctuation keys (US layout): the key's code and virtual key, so chords like Control+/ reach the page as that key. */
const PUNCT: Record<string, [code: string, vk: number]> = {
  ';': ['Semicolon', 186], '=': ['Equal', 187], ',': ['Comma', 188], '-': ['Minus', 189], '.': ['Period', 190], '/': ['Slash', 191],
  '+': ['Equal', 187], '`': ['Backquote', 192], '[': ['BracketLeft', 219], '\\': ['Backslash', 220], ']': ['BracketRight', 221], "'": ['Quote', 222]
}
const MODIFIERS: Record<string, number> = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, win: 4, super: 4, shift: 8 }
const KEY_HELP = 'Keys: one character, or Enter, Tab, Escape, Backspace, Delete, Insert, Space, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, F1-F12. Modifiers: Control, Shift, Alt, Meta.'

/**
 * A key or chord ("Enter", "ctrl+a", "Shift+Tab", "Control++") as the page's key event. Names are
 * matched whatever their case; one character keeps its own. A name that is no key or modifier is an
 * error: it used to be sent as a key event for nothing, and reported as pressed.
 */
export const parseKeys = (combo: string): PageKey & { modifiers: number } => {
  const parts = comboParts(combo.trim().replace(/\s*\+\s*/g, '+')).filter(Boolean)
  const name = parts.pop() ?? ''
  if (!name) throw new Error(`No key in "${combo}". ${KEY_HELP}`)
  let modifiers = 0
  for (const m of parts) {
    const bit = MODIFIERS[m.toLowerCase()]
    if (!bit) throw new Error(`Unknown modifier "${m}" in "${combo}". ${KEY_HELP}`)
    modifiers |= bit
  }
  // With Ctrl, Alt or Meta held a key types nothing.
  const chord = (modifiers & ~8) !== 0
  const known = KEYS[name.toLowerCase()]
  if (known) {
    const { text, ...k } = known
    return { ...k, modifiers, ...(text && !chord ? { text } : {}) }
  }
  if (Array.from(name).length !== 1) throw new Error(`Unknown key "${name}" in "${combo}". ${KEY_HELP}`)
  const letter = /^[a-z]$/i.test(name)
  // As a keyboard gives it: the capital with Shift, the small letter in a chord without it.
  const key = letter ? (modifiers & 8 ? name.toUpperCase() : chord ? name.toLowerCase() : name) : name
  const code = letter ? `Key${name.toUpperCase()}` : /^\d$/.test(name) ? `Digit${name}` : (PUNCT[name]?.[0] ?? '')
  const vk = letter || /^\d$/.test(name) ? name.toUpperCase().charCodeAt(0) : (PUNCT[name]?.[1] ?? 0)
  return { key, code, vk, modifiers, ...(chord ? {} : { text: key }) }
}

const searchUrl = (query: string) => `${process.env.CHAT_V2_SEARCH_URL ?? 'https://html.duckduckgo.com/html/?q='}${encodeURIComponent(query)}`
const fallbackSearchUrl = (query: string) => `https://www.bing.com/search?q=${encodeURIComponent(query)}`

type Emit = (event: BrowserEvent) => void

// Never crosses IPC. The generation changes on every guest, navigation,
// ownership or assignment change, including switches away and back.
export interface PanelHandoff {
  generation: symbol
  recipient: BrowserOwner
}

export interface BrowserApi {
  readonly attach: (webContentsId: number) => Effect.Effect<void, BrowserError>
  readonly setPanelSession?: (webContentsId: number, sessionId: string | null) => Effect.Effect<void>
  readonly forgetObservation?: (by: BrowserOwner, observation: string) => void
  readonly refreshObservation?: (by: BrowserOwner, observation: string) => Effect.Effect<PageSnapshot, BrowserError>
  readonly pageSignals?: (by: BrowserOwner, observation: string) => Promise<PageSignals | null>
  readonly panelGeneration?: (sessionId: string) => symbol | undefined
  readonly initialSnapshot?: (by: BrowserOwner, signal: AbortSignal, handoff?: PanelHandoff) => Promise<{
    snapshot: PageSnapshot
    valid: () => Promise<boolean>
    discard: () => void
  } | null>
  readonly navigate: (url: string, onDispatch?: () => void) => Effect.Effect<PageSnapshot, BrowserError>
  readonly history: (direction: 'back' | 'forward' | 'reload', onDispatch?: () => void) => Effect.Effect<PageSnapshot, BrowserError>
  readonly snapshot: Effect.Effect<PageSnapshot, BrowserError>
  readonly search: (query: string) => Effect.Effect<SearchResult[], BrowserError>
  readonly read: (url: string | null) => Effect.Effect<Reading, BrowserError>
  readonly click: (target: BrowserTarget, guards?: BrowserGuards) => Effect.Effect<PageSnapshot, BrowserError>
  readonly type: (ref: string, text: string, submit: boolean, guards?: BrowserGuards, draft?: BrowserDraft) => Effect.Effect<PageSnapshot & { verified?: true }, BrowserError>
  readonly press: (keys: string, observation?: string, guards?: BrowserGuards) => Effect.Effect<PageSnapshot, BrowserError>
  readonly scroll: (dy: number, guards?: BrowserGuards) => Effect.Effect<PageSnapshot, BrowserError>
  readonly screenshot: (rect?: { x: number; y: number; width: number; height: number }) => Effect.Effect<Shot, BrowserError>
  readonly evaluate: (code: string) => Effect.Effect<string, BrowserError>
  readonly elementAt: (x: number, y: number) => Effect.Effect<ElementInfo | null, BrowserError>
  readonly screencast: (on: boolean) => Effect.Effect<void, BrowserError>
  /** The panel saying whether anyone can see it (false while it is parked behind another chat or tab). */
  readonly shown: (on: boolean) => Effect.Effect<void>
  readonly startRecording: Effect.Effect<void, BrowserError>
  /** Stops the assistant's recording and returns the saved file; null when none was made. */
  readonly stopRecording: Effect.Effect<Recording | null, BrowserError>
  /** The panel answering a `record` event, or reporting an assistant recording that ended on its own. */
  readonly recordReply: (reply: PanelReply) => Effect.Effect<void>
  /** Route the browser panel and step updates to the reply that controls it. */
  readonly status: (label: string, by: BrowserOwner) => Effect.Effect<void, BrowserError>
  /** Hands the browser back to the user, saving a recording the assistant left running. Safe to call when not in control. */
  readonly release: (by: BrowserOwner) => Effect.Effect<void>
}

export class Browser extends Context.Service<Browser, BrowserApi>()('chat-v2/Browser') {
  static readonly layer = (
    emit: Emit,
    fromId: (id: number) => WebContents | undefined,
    options: { scriptMs?: number; evaluateMs?: number; commandMs?: number; createReadView?: CreateReadView } = {}
  ) =>
    Layer.sync(Browser, () => {
      // A frozen page may never answer. Bound every script, debugger command and capture.
      const continuous = process.env.TOMO_CONTINUOUS_OBSERVATION === '1'
      const shotJs = observeShotJs(continuous)
      const snapshotJs = continuous ? WATCHED_SNAPSHOT_JS : SNAPSHOT_JS
      const scriptMs = options.scriptMs ?? PAGE_SCRIPT_MS
      const evaluateMs = options.evaluateMs ?? PAGE_EVALUATE_MS
      const commandMs = options.commandMs ?? PAGE_COMMAND_MS
      let guest: WebContents | null = null
      let guestId: number | null = null
      let panelSession: string | null = null
      let generation = Symbol()
      let discardInitial: (() => void) | null = null
      let waiting: Array<() => void> = []
      let casting = false
      // The token is random and lives only as long as the page and its owner.
      let current: { observation: string; boundSession?: string; delegated?: boolean } | null = null
      let lastShot: { observation: string; scale: number; boundSession?: string } | null = null
      // A reply that lost its observed page needs a fresh view before sending keys.
      let invalidatedFor: BrowserOwner | null | undefined
      // Coalesce frames but always send the latest.
      let frameAt = 0
      let heldFrame: string | null = null
      let frameTimer: ReturnType<typeof setTimeout> | undefined
      const sendFrame = (data: string) => {
        const wait = frameAt + FRAME_MS - Date.now()
        if (wait <= 0 && !frameTimer) {
          frameAt = Date.now()
          return emit({ type: 'frame', data })
        }
        heldFrame = data
        frameTimer ??= setTimeout(() => {
          frameTimer = undefined
          frameAt = Date.now()
          emit({ type: 'frame', data: heldFrame! })
          heldFrame = null
        }, Math.max(0, wait))
      }
      // Whether the panel is on show, as it last said; until it says, it is taken to be.
      let onShow = true
      // A user can stop a recording before the assistant requests the result.
      let agentRecording = false
      let unclaimed: Recording | null = null
      let answer: ((reply: PanelReply) => void) | null = null
      let owner: BrowserOwner | null = null
      // A new reply cannot reuse the previous reply's observations of this panel.

      const fail = (message: string) => new BrowserError({ message })
      const hidden = hiddenReads(options.createReadView, fail)
      // Lock an entire action through its resulting snapshot. Panel lifecycle callbacks
      // (attach, recording replies and screencast) must still be able to answer it.
      const panel = Semaphore.makeUnsafe(1)
      const onPanel = panel.withPermits(1)
      const attempt = <A>(what: string, f: (signal: AbortSignal) => Promise<A>) =>
        Effect.tryPromise({ try: f, catch: (cause) => fail(`${what}: ${errorMessage(cause)}`) })

      const live = () => (guest && !guest.isDestroyed() ? guest : null)
      const checkInput = (guards?: BrowserGuards) => Effect.suspend(() => {
        const blocked = guards?.beforeInput?.()
        return blocked ? Effect.fail(fail(blocked)) : Effect.void
      })

      /** The browser panel may be closed; ask the window to open it and wait for the page. */
      const ensure = Effect.suspend(() => {
        const wc = live()
        if (wc) return Effect.succeed(wc)
        emit({ type: 'open', sessionId: owner?.sessionId ?? null })
        return attempt('Opening the browser', (signal) =>
          new Promise<WebContents>((resolve, reject) => {
            const waiter = () => {
              clearTimeout(timer)
              signal.removeEventListener('abort', remove)
              resolve(live()!)
            }
            const remove = () => {
              clearTimeout(timer)
              waiting = waiting.filter((w) => w !== waiter)
            }
            signal.addEventListener('abort', remove, { once: true })
            const timer = setTimeout(() => {
              remove()
              reject(new Error('the browser panel did not open'))
            }, 12000)
            waiting.push(waiter)
          })
        )
      })

      const anchor = (target: BrowserTarget) =>
        target.x !== undefined && target.y !== undefined ? lastShot?.observation : current?.observation
      const cdp = (wc: WebContents, method: string, params: object = {}, guards?: BrowserGuards, target?: BrowserTarget) =>
        attempt(method, async () => {
          const observation = target?.observation
          const blocked = guards?.beforeInput?.()
          if (blocked) throw new Error(blocked)
          if (observation && current?.delegated && guards?.canObserve?.() === false)
            throw new Error('Read access to the observed page changed. Check the current state before continuing.')
          if (live() !== wc || (target?.observation && anchor(target) !== target.observation) ||
              (guards?.observation && guards.observation !== current?.observation)) throw new Error('Browser tab changed.')
          if (!wc.debugger.isAttached()) wc.debugger.attach('1.3')
          // A hover can force a fresh target check that prevents the click.
          if (!('type' in params && params.type === 'mouseMoved')) guards?.onDispatch?.()
          return (await within(wc.debugger.sendCommand(method, params), method === 'Runtime.evaluate' ? evaluateMs : commandMs, 'The page')) as unknown
        })

      // Use the main frame. WebContents.executeJavaScript can block on slow subframes.
      const run = <A>(wc: WebContents, js: string, ms = scriptMs) => within(wc.mainFrame.executeJavaScript(js, wc === guest) as Promise<A>, ms, 'The page')
      const exec = <A>(wc: WebContents, js: string, ms = scriptMs) => attempt('Page script', () => run<A>(wc, js, ms))

      /** The main document can be ready long before the full page load resolves. */
      const loadPage = (wc: WebContents, url: string, onDispatch?: () => void) =>
        attempt('Navigation', async (signal) => {
          if (!/^https?:\/\//i.test(url)) throw new Error('Expected a web address')
          let ready!: () => void
          const parsed = new Promise<void>((resolve) => (ready = resolve))
          const detach = () => {
            signal.removeEventListener('abort', stop)
            if (!wc.isDestroyed()) wc.off('dom-ready', ready)
          }
          const stop = () => {
            // Interruption can release the panel or close a hidden view before
            // the promise's finally runs. Detach before stopping the load.
            detach()
            ready()
            if (!wc.isDestroyed()) wc.stop()
          }
          wc.once('dom-ready', ready)
          signal.addEventListener('abort', stop, { once: true })
          try {
            onDispatch?.()
            const loaded = wc.loadURL(url).catch((e: Error) => {
              // A redirect can abort loadURL. Wait for the replacement document,
              // never extract the previous page or an initial about:blank.
              if (!/ERR_ABORTED/.test(e.message)) throw e
              return parsed
            })
            await within(Promise.race([parsed, loaded]), 15000, 'Navigation', stop)
            signal.throwIfAborted()
            await Promise.race([loaded, sleep(0)])
          } finally {
            detach()
          }
        }).pipe(Effect.andThen(waitForDocument(wc)))

      const isolated = <A>(wc: WebContents, code: string) =>
        within(wc.executeJavaScriptInIsolatedWorld(TARGET_WORLD, [{ code }]) as Promise<A>, scriptMs, 'The page')
      const drop = (wc: WebContents, observation: string, screenshot = false) => {
        if ((continuous || screenshot) && !wc.isDestroyed())
          void Promise.resolve().then(() => isolated(wc, dropObservationJs(observation))).catch(() => {})
      }
      const forgetShot = () => {
        if (!lastShot) return
        if (guest) drop(guest, lastShot.observation, true)
        if (current?.observation === lastShot.observation) {
          invalidatedFor = owner
          current = null
        }
        lastShot = null
      }
      const checkShotPrivacy = (wc: WebContents) =>
        checkPagePrivacy(wc, scriptMs).catch(error => {
          forgetShot()
          throw error
        })
      const forget = () => {
        forgetShot()
        if (current && guest) drop(guest, current.observation)
        current = null
      }
      const invalidate = () => {
        if (current) invalidatedFor = owner
        forget()
      }
      const observeFocus = (wc: WebContents) =>
        attempt('Checking keyboard focus', async signal => {
          const by = owner, started = generation
          const observation = await isolated<string>(wc, OBSERVE_FOCUS_JS)
          if (!observation || live() !== wc || owner !== by || started !== generation || signal.aborted) {
            if (observation) drop(wc, observation)
            throw new Error('Browser tab changed.')
          }
          // Only the focus token leaves the isolated world.
          current = { observation, boundSession: by?.sessionId }
          return observation
        })
      const snapshotOf = (wc: WebContents) =>
        attempt('Observing page', async signal => {
          const by = owner, started = generation
          const snap = await isolated<PageSnapshot>(wc, snapshotJs)
          if (live() !== wc || owner !== by || !snap.observation || (continuous && (started !== generation || signal.aborted))) {
            if (snap.observation) drop(wc, snap.observation)
            throw new Error('Browser tab changed.')
          }
          current = { observation: snap.observation, boundSession: continuous ? by?.sessionId : undefined }
          invalidatedFor = undefined
          return snap
        })

      // Input permission does not imply permission to read the resulting page.
      const feedbackSnapshot = (wc: WebContents, guards?: BrowserGuards) => {
        if (guards?.canObserve?.() !== false) return snapshotOf(wc)
        forget()
        return Effect.succeed(emptySnapshot())
      }

      const stale = (refresh = false) => new BrowserError({ refresh, message: 'The observed browser target changed or is unavailable. Check the current state before continuing.', stale: true })
      const resolve = (wc: WebContents, target: BrowserTarget, check: Check, point?: BrowserPoint, expectedText?: string) =>
        Effect.gen(function* () {
          if (!target.observation || live() !== wc || target.observation !== anchor(target)) return yield* Effect.fail(stale())
          const found = yield* attempt('Checking target', () => isolated<BrowserPoint | null>(wc, targetJs(target, check, point && { x: point.x, y: point.y }, expectedText)))
          if (anchor(target) !== target.observation || live() !== wc) return yield* Effect.fail(stale())
          if (!found) return yield* Effect.fail(stale(true))
          return found
        })

      // The renderer animates independently. Never hold input for a CSS transition.
      const moveCursor = (x: number, y: number, click = false) =>
        Effect.sync(() => {
          if (onShow || casting || agentRecording) emit({ type: 'cursor', x, y, click })
        })

      const mouseClick = (wc: WebContents, target: BrowserTarget, point: BrowserPoint, check: 'click' | 'type', guards?: BrowserGuards) =>
        Effect.gen(function* () {
          const { x, y } = point
          yield* moveCursor(x, y)
          yield* resolve(wc, target, check, point)
          yield* cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, guards, target)
          // Hover handlers can open menus, move the target or replace the field.
          yield* resolve(wc, target, check, point)
          // Once the button is down, Stop must not strand it there.
          yield* Effect.uninterruptible(Effect.gen(function* () {
            yield* cdp(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, guards, target)
            // A mousedown handler can change the form before click is fired.
            // Release off the control if the target moved or input was interrupted.
            const release = (x: number, y: number) =>
              cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
            yield* resolve(wc, target, check, point).pipe(
              Effect.andThen(checkInput(guards)),
              Effect.onError(() => release(-1, -1).pipe(Effect.ignore))
            )
            yield* release(x, y)
          }))
          yield* moveCursor(x, y, true)
        })

      const pressKeys = (wc: WebContents, combo: string, target: BrowserTarget, guards?: BrowserGuards, point?: BrowserPoint, expectedText?: string) =>
        Effect.gen(function* () {
          const { key, code, vk, modifiers, text } = yield* Effect.try({ try: () => parseKeys(combo), catch: (e) => fail(errorMessage(e)) })
          const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers }
          if (point) yield* resolve(wc, target, 'submit', point, expectedText)
          else yield* resolve(wc, target, 'press')
          yield* Effect.uninterruptible(Effect.gen(function* () {
            yield* cdp(wc, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text, unmodifiedText: text } : {}) }, guards, target)
            yield* cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base })
          }))
        })

      const shoot = (wc: WebContents, rect?: { x: number; y: number; width: number; height: number }) =>
        attempt('Screenshot', async signal => {
          const r = rect ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) } : undefined
          // Map the viewport to CSS pixels for clicks. Region captures and PNGs keep device resolution.
          const by = owner, started = generation
          const checkOwner = () => {
            if (live() !== wc || by !== owner || started !== generation || signal.aborted) throw new Error('Browser tab changed.')
          }
          await checkShotPrivacy(wc)
          checkOwner()
          if (!r) forgetShot()
          const shot = r ? null : await isolated<{ observation: string; width: number }>(wc, shotJs)
          const cssWidth = shot?.width
          let image: Electron.NativeImage
          try {
            checkOwner()
            image = await within(wc.capturePage(r), commandMs, 'The page')
            await checkShotPrivacy(wc)
            checkOwner()
          } catch (e) {
            if (shot) drop(wc, shot.observation, true)
            throw e
          }
          const full = image.getSize().width
          const width = Math.max(1, Math.min(Math.round(cssWidth || full), full, SHOT_MAX_WIDTH))
          // Encode only the requested format. Both encoders block the main process.
          let dataUrl: string | undefined
          let png: Uint8Array<ArrayBuffer> | undefined
          if (shot) {
            if (live() !== wc || by !== owner) throw new Error('Browser tab changed.')
            current = { observation: shot.observation, boundSession: by?.sessionId }
            lastShot = { ...current, scale: shot.width / width }
            invalidatedFor = undefined
          }
          return {
            observation: shot?.observation,
            get dataUrl() {
              return (dataUrl ??= `data:image/jpeg;base64,${(width < full ? image.resize({ width }) : image).toJPEG(72).toString('base64')}`)
            },
            get png() {
              return (png ??= Uint8Array.from(image.toPNG()))
            }
          }
        })

      const askPanel = (on: boolean) =>
        Effect.tryPromise({
          try: (signal) =>
            new Promise<PanelReply>((resolve, reject) => {
              const done = () => {
                clearTimeout(timer)
                if (answer === waiter) answer = null
              }
              const waiter = (reply: PanelReply) => {
                done()
                resolve(reply)
              }
              const timer = setTimeout(() => {
                done()
                reject(new Error('the browser panel did not answer'))
              }, on ? 8000 : 30000)
              // A reply that stops waiting (the user pressed Stop) leaves no waiter behind.
              signal.addEventListener('abort', done)
              answer = waiter
              emit({ type: 'record', on })
            }),
          catch: (cause) => fail(`${on ? 'Starting the recording' : 'Saving the recording'}: ${errorMessage(cause)}`)
        }).pipe(Effect.flatMap((reply) => (reply.ok ? Effect.succeed(reply) : Effect.fail(fail(reply.error)))))

      const stopRecording = Effect.gen(function* () {
        const ended = unclaimed
        unclaimed = null
        if (!agentRecording) return ended
        agentRecording = false
        if (!live()) return ended
        const reply = yield* askPanel(false)
        return reply.ok && reply.path ? { path: reply.path, seconds: reply.seconds ?? 0 } : ended
      })

      const api: BrowserApi = {
        attach: (id) =>
          Effect.suspend(() => {
            const wc = fromId(id)
            if (!wc || wc.getType() !== 'webview') return Effect.fail(fail('Not a browser view'))
            invalidate()
            discardInitial?.()
            generation = Symbol()
            panelSession = null
            guestId = id
            guest = wc
            casting = false
            wc.on('did-start-navigation', (event) => {
              if (guest === wc && event.isMainFrame) {
                generation = Symbol()
                invalidate()
                discardInitial?.()
              }
            })
            agentRecording = false
            wc.debugger.on('message', (_e, method, params) => {
              if (method !== 'Page.screencastFrame') return
              // Every frame must be acknowledged or Chromium stops sending them.
              void wc.debugger.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => undefined)
              sendFrame(params.data as string)
            })
            wc.once('destroyed', () => {
              if (guest === wc) {
                invalidate()
                discardInitial?.()
                guest = null
              }
            })
            for (const resolve of waiting.splice(0)) resolve()
            return Effect.void
          }),

        setPanelSession: (id, sessionId) => Effect.sync(() => {
          if (id !== guestId || panelSession === sessionId) return
          // status() promotes a quiet reservation before authorization and
          // hover. Its references still belong to the original panel session.
          if ((current?.boundSession !== undefined && current.boundSession !== sessionId) ||
              (lastShot?.boundSession !== undefined && lastShot.boundSession !== sessionId)) invalidate()
          discardInitial?.()
          // The first explicit action promotes the reservation. Its renderer
          // acknowledgment can arrive while reading post-action feedback.
          if (sessionId !== owner?.sessionId) generation = Symbol()
          panelSession = sessionId
        }),

        // No ensure(), focus or control events for a speculative read. Skip
        // a busy panel instead of queuing behind another reply's operation.
        forgetObservation: (by, observation) => {
          if (owner !== by || current?.observation !== observation) return
          invalidate()
          discardInitial?.()
        },
        refreshObservation: (by, observation) => onPanel(Effect.suspend(() => {
          const wc = live()
          return wc && owner === by && current?.observation === observation
            ? snapshotOf(wc) : Effect.fail(stale())
        })),
        pageSignals: continuous ? async (by, observation) => {
          const wc = live()
          const valid = () => owner === by && current?.observation === observation && live() === wc
          if (!wc || !valid()) return null
          const result = await isolated<PageSignals | null>(wc, changeProbeJs(observation)).catch(() => null)
          return valid() ? result : null
        } : undefined,
        panelGeneration: sessionId => live() && !owner && panelSession === sessionId ? generation : undefined,
        initialSnapshot: async (by, signal, handoff) => {
          const wc = live()
          if (!wc || owner || signal.aborted || wc.isLoadingMainFrame?.()) return null
          if (handoff) {
            const { recipient } = handoff
            if (handoff.generation !== generation || recipient.sessionId !== by.sessionId || recipient.messageId !== by.messageId) return null
          } else if (panelSession !== by.sessionId) return null
          generation = Symbol()
          const discard = () => {
            signal.removeEventListener('abort', discard)
            if (discardInitial !== discard) return
            discardInitial = null
            forget()
            owner = null
          }
          const active = () => discardInitial === discard && !signal.aborted && live() === wc && !wc.isLoadingMainFrame?.()
          discardInitial = discard
          forget()
          owner = by
          signal.addEventListener('abort', discard, { once: true })
          try {
            const result = await Effect.runPromise(
              Effect.promise(async () => {
                if (!active()) return null
                const snap = await isolated<PageSnapshot>(wc, snapshotJs)
                if (snap?.observation && !active()) drop(wc, snap.observation)
                return snap
              }).pipe(panel.withPermitsIfAvailable(1)), { signal })
            const snapshot = result._tag === 'Some' ? result.value : null
            if (!snapshot?.observation || !active()) {
              discard()
              return null
            }
            current = { observation: snapshot.observation, boundSession: by.sessionId, delegated: !!handoff }
            invalidatedFor = undefined
            const valid = async () => {
              try {
                if (active()) {
                  const check = await isolated<PageSnapshot | null>(wc, CHECK_INITIAL_JS)
                  // A ticking clock can change body text while the target refs
                  // and layout remain intact. Send the latest redacted text.
                  if (active() && check && current?.observation === snapshot.observation &&
                      JSON.stringify(check) === JSON.stringify(continuous ? { ...snapshot, text: check.text } : snapshot)) {
                    snapshot.text = check.text
                    signal.removeEventListener('abort', discard)
                    return true
                  }
                }
              } catch { /* Fall back to a normal observation. */ }
              discard()
              return false
            }
            return { snapshot, valid, discard }
          } catch {
            discard()
            return null
          }
        },

        navigate: (url, onDispatch) =>
          Effect.gen(function* () {
            const wc = yield* ensure
            yield* loadPage(wc, normalizeUrl(url), onDispatch)
            return yield* snapshotOf(wc)
          }).pipe(onPanel),

        history: (direction, onDispatch) =>
          Effect.gen(function* () {
            const wc = yield* ensure
            const settle = yield* watchPage(wc, { kind: 'navigation' })
            if (direction === 'back' && wc.navigationHistory.canGoBack()) {
              onDispatch?.()
              wc.navigationHistory.goBack()
            } else if (direction === 'forward' && wc.navigationHistory.canGoForward()) {
              onDispatch?.()
              wc.navigationHistory.goForward()
            } else if (direction === 'reload') {
              onDispatch?.()
              wc.reload()
            }
            yield* settle
            return yield* snapshotOf(wc)
          }).pipe(onPanel),

        snapshot: Effect.flatMap(ensure, snapshotOf).pipe(onPanel),

        search: (query) =>
          hidden((wc) => Effect.gen(function* () {
            const load = (url: string) => loadPage(wc, url).pipe(Effect.andThen(exec<SearchResult[]>(wc, RESULTS_JS)))
            const results = yield* load(searchUrl(query))
            // DuckDuckGo sometimes answers automated traffic with a challenge page instead.
            if (results.length > 0 || process.env.CHAT_V2_SEARCH_URL) return results
            return yield* load(fallbackSearchUrl(query))
          })),

        read: (url) => url
          ? hidden((wc) => loadPage(wc, normalizeUrl(url)).pipe(Effect.andThen(exec<Reading>(wc, READ_JS))))
          : onPanel(Effect.flatMap(ensure, (wc) => exec<Reading>(wc, READ_JS))),

        click: (input, guards) =>
          Effect.gen(function* () {
            yield* checkInput(guards)
            const wc = yield* ensure
            let target: BrowserTarget
            if (input.ref) {
              target = { ref: input.ref, observation: /^e([a-z0-9]+)-[0-9]+$/.exec(input.ref)?.[1] }
            } else {
              const shot = lastShot
              if (input.x === undefined || input.y === undefined || !shot ||
                  (input.observation && input.observation !== shot.observation)) return yield* Effect.fail(stale())
              yield* attempt('Checking screenshot privacy', () => checkShotPrivacy(wc))
              target = { observation: shot.observation, x: input.x * shot.scale, y: input.y * shot.scale }
            }
            const point = yield* resolve(wc, target, 'click')
            const settle = yield* watchPage(wc, { kind: 'click', ref: target.ref, x: point.x, y: point.y })
            yield* mouseClick(wc, target, point, 'click', guards)
            yield* settle
            return yield* feedbackSnapshot(wc, guards)
          }).pipe(onPanel),

        type: (ref, text, submit, original, draft) =>
          Effect.gen(function* () {
            // Keep the original observation alive only across verified fills.
            // Recheck the deadline and read permission at every dispatch.
            let guards = original
            if (draft) {
              const beforeInput = () => original?.beforeInput?.() ||
                (performance.now() >= draft.deadline || original?.canObserve?.() === false
                  ? 'The form plan expired or page reading is unavailable. Check the fields before continuing.' : null)
              guards = { ...original, beforeInput }
              if (submit || draft.refs[draft.index] !== ref || beforeInput()) return yield* Effect.fail(stale())
            }
            yield* checkInput(guards)
            const wc = yield* ensure
            const target = { ref, observation: /^e([a-z0-9]+)-[0-9]+$/.exec(ref)?.[1], draft }
            const point = yield* resolve(wc, target, 'type')
            const settle = yield* watchPage(wc, submit ? { kind: 'navigation' } : { kind: 'type', ref, length: text.length }, submit ? 700 : 150)
            yield* mouseClick(wc, target, point, 'type', guards)
            yield* resolve(wc, target, 'select', point)
            yield* resolve(wc, target, 'insert', point)
            yield* cdp(wc, 'Input.insertText', { text }, guards, target)
            if (submit) yield* pressKeys(wc, 'Enter', target, guards, point, text)
            yield* settle
            if (draft) {
              if (guards?.beforeInput?.()) return yield* Effect.fail(stale())
              yield* resolve(wc, target, 'verify', point, text)
              if (guards?.beforeInput?.()) return yield* Effect.fail(stale())
              const snap = draft.index + 1 === draft.refs.length ? yield* snapshotOf(wc) : emptySnapshot()
              return { ...snap, verified: true as const }
            }
            return yield* feedbackSnapshot(wc, guards)
          }).pipe(onPanel),

        press: (keys, observation, guards) =>
          Effect.gen(function* () {
            yield* checkInput(guards)
            const wc = yield* ensure
            const started = generation
            let focus = observation ?? current?.observation ?? guards?.observation
            const settle = yield* watchPage(wc, { kind: /^(shift\+)?tab$/i.test(keys) ? 'tab' : 'navigation' }, 300)
            if (live() !== wc || started !== generation) return yield* Effect.fail(stale())
            if (!focus && invalidatedFor !== owner) {
              yield* checkInput(guards)
              focus = yield* observeFocus(wc)
            }
            yield* pressKeys(wc, keys, { observation: focus }, guards)
            yield* settle
            return yield* feedbackSnapshot(wc, guards)
          }).pipe(onPanel),

        scroll: (dy, guards) =>
          Effect.gen(function* () {
            yield* checkInput(guards)
            const wc = yield* ensure
            const [w, h] = (yield* exec<[number, number]>(wc, '[innerWidth, innerHeight]'))
            const settle = yield* watchPage(wc, { kind: 'scroll' }, 350)
            yield* moveCursor(w / 2, h / 2)
            yield* cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: w / 2, y: h / 2, deltaX: 0, deltaY: dy }, guards)
            yield* settle
            // Scrolling is itself an explicit read. An approved read can include
            // the new viewport unless permission was revoked during settlement.
            const blocked = guards?.beforeInput?.()
            if (blocked) return yield* Effect.fail(fail(blocked))
            return yield* snapshotOf(wc)
          }).pipe(onPanel),

        screenshot: (rect) => Effect.flatMap(ensure, (wc) => shoot(wc, rect)).pipe(onPanel),

        evaluate: (code) =>
          Effect.gen(function* () {
            const wc = yield* ensure
            const check = attempt('Page script', () => checkPagePrivacy(wc, scriptMs))
            yield* check
            // Don't let a script synthesize an unapproved click or form submission.
            // V8 refuses operations it can't establish are free of side effects.
            const response = (yield* cdp(wc, 'Runtime.evaluate', {
              expression: `(() => { ${code}\n})()`,
              throwOnSideEffect: true, returnByValue: true, silent: true, timeout: evaluateMs
            })) as { result?: { value?: unknown }; exceptionDetails?: unknown }
            yield* check
            if (response.exceptionDetails || !response.result)
              return yield* Effect.fail(fail('Could not inspect this page without possible side effects. Use snapshot or the dedicated action tools.'))
            const result = response.result.value
            const text = typeof result === 'string' ? result : JSON.stringify(result ?? null)
            return text.length > 8000 ? `${text.slice(0, 8000)}…[truncated]` : text
          }).pipe(onPanel),

        elementAt: (x, y) => Effect.flatMap(ensure, (wc) => exec<ElementInfo | null>(wc, elementAtJs(x, y))).pipe(onPanel),

        shown: (on) => Effect.sync(() => void (onShow = on)),

        screencast: (on) =>
          Effect.gen(function* () {
            const wc = yield* ensure
            if (on === casting) return
            casting = on
            if (on) yield* cdp(wc, 'Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: 1920, maxHeight: 1200, everyNthFrame: 1 })
            else yield* cdp(wc, 'Page.stopScreencast')
          }),

        startRecording: Effect.gen(function* () {
          yield* ensure
          if (agentRecording) return
          unclaimed = null
          yield* askPanel(true)
          agentRecording = true
        }).pipe(onPanel),

        stopRecording: onPanel(stopRecording),

        recordReply: (reply) =>
          Effect.sync(() => {
            if (answer) return answer(reply)
            if (agentRecording && reply.ok && reply.path) {
              agentRecording = false
              unclaimed = { path: reply.path, seconds: reply.seconds ?? 0 }
            }
          }),

        status: (label, by) =>
          Effect.suspend(() => {
            // Each module keeps its own owner object, even when a reply is resumed.
            if (owner && owner !== by) return Effect.fail(fail('Another reply is using the browser panel. Try again when it finishes.'))
            if (owner !== by) {
              generation = Symbol()
              forget()
            }
            discardInitial = null
            owner = by
            emit({ type: 'control', active: true, label, by })
            return Effect.void
          }),

        // A recording left running is stopped without waiting: the panel saves it and says where.
        release: (by) => Effect.sync(() => {
          if (owner !== by) return
          if (discardInitial) return discardInitial()
          unclaimed = null
          if (agentRecording) {
            agentRecording = false
            emit({ type: 'record', on: false })
          }
          emit({ type: 'control', active: false, label: '', by: owner })
          forget()
          if (invalidatedFor === by) invalidatedFor = undefined
          owner = null
        })
      }
      return Browser.of(api)
    })
}
