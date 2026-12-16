import { WATCH_PAGE_JS } from './pageSignals'
import { FIELD_PRIVACY_JS } from './browserPrivacy'
import type { BrowserDraft } from '../agent/runtime/batch'

// Run these scripts in a dedicated isolated world. The page shares the DOM, but cannot
// read or replace the object holding the actual nodes or forge refs with DOM attributes.
export const TARGET_WORLD = 1009

export const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick]'

/** The latest DOM observation and viewport capture have separate lifetimes. */
const beginObservationJs = (name: 'tomo.observation' | 'tomo.screenshot') => `
  const key = Symbol.for(${JSON.stringify(name)})
  globalThis[key]?.stop()
  const observation = crypto.getRandomValues(new BigUint64Array(1))[0].toString(36)
  const viewport = () => [location.href, innerWidth, innerHeight, devicePixelRatio, visualViewport?.scale].join('|')
  const position = () => [scrollX, scrollY, visualViewport?.offsetLeft, visualViewport?.offsetTop].join('|')
  const frame = viewport()
  const rect = el => {
    const r = el.getBoundingClientRect()
    return [r.left, r.top, r.width, r.height].join('|')
  }
  const identity = el => JSON.stringify([el.getAttribute('role'), el.getAttribute('aria-label'),
    el.getAttribute('name'), el.getAttribute('type'), el.href, el.formAction, el.form?.action,
    el.getAttribute('aria-labelledby')?.split(/\\s+/).map(id => document.getElementById(id)?.innerText),
    el.labels?.[0]?.innerText, el.title, el.placeholder,
    el.isContentEditable || el === document.body || el === document.documentElement ? null : el.innerText?.slice(0, 300)])
  const formOf = el => el.form || el.closest?.('form')
  const remember = el => ({ el, rect: rect(el), identity: identity(el), form: formOf(el) })
  const refs = new Map()
  const focus = document.activeElement && remember(document.activeElement)
  // Pixels depend on the whole layout. A ref still identifies the same node
  // when an unrelated part of the page changes, such as a clock ticking.
  let invalid = false, changed = false
  const invalidate = () => { invalid = true }
  const touched = new WeakSet(), removed = new WeakSet()
  const noteChanges = records => {
    for (const change of records) {
      changed = true
      state.direct?.add(change.target.nodeType === 3 ? change.target.parentElement || change.target : change.target)
      for (let node = change.target; node && !touched.has(node); node = node.parentNode) touched.add(node)
      for (const node of change.removedNodes) removed.add(node)
    }
  }
  const mutations = new MutationObserver(noteChanges)
  mutations.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['href','role','type','name','aria-label','aria-labelledby','disabled','aria-disabled','hidden','inert','open','aria-modal','form','formaction','action','class','style'] })
  addEventListener('pagehide', invalidate)
  addEventListener('resize', invalidate)
  const state = globalThis[key] = {
    observation, refs, remember, rect, identity, focus, position, scroll: position(),
    valid: (record, keyboard) => {
      noteChanges(mutations.takeRecords())
      if (invalid || viewport() !== frame) return false
      if (!changed) return true
      if (!record) return false
      const { el, form } = record
      if ((!keyboard && touched.has(el)) || form !== formOf(el)) return false
      for (let node = el; node; node = node.parentNode) if (removed.has(node)) return false
      return true
    },
    stop: () => {
      mutations.disconnect()
      removeEventListener('pagehide', invalidate)
      removeEventListener('resize', invalidate)
    }
  }
`

export const BEGIN_OBSERVATION_JS = beginObservationJs('tomo.observation')

// A coordinate identifies a pixel, not a node. Record the geometry of potential hit
// targets before capture so movement while the model was thinking can't retarget it.
export const observeShotJs = (watch: boolean) => `(() => {
  ${beginObservationJs('tomo.screenshot')}
  const pageKey = Symbol.for('tomo.observation')
  globalThis[pageKey]?.stop()
  delete globalThis[pageKey]
  ${watch ? WATCH_PAGE_JS : ''}
  const nodes = document.getElementsByTagName('*')
  if (nodes.length <= 10000) {
    const layout = el => {
      const css = getComputedStyle(el)
      return [rect(el), css.visibility, css.opacity, css.pointerEvents, css.zIndex].join('|')
    }
    // Check even nodes that have moved away. The newly exposed node may itself
    // have identical geometry to when it was covered by a different control.
    const geometry = Array.from(nodes, el => [el, layout(el)])
    state.sameLayout = () => geometry.every(([el, before]) => layout(el) === before)
    if (state.changes) {
      // Keep a bounded set of original controls. Coordinates can survive a
      // clock or animation elsewhere only when we can also verify the node.
      state.direct = new WeakSet()
      const candidates = new Map()
      for (const [el] of geometry) {
        if (!el.matches(${JSON.stringify(INTERACTIVE)})) continue
        candidates.set(el, { ...remember(el), attributes: state.attributes(el) })
        if (candidates.size >= 300) break
      }
      state.candidates = candidates
      state.sameHitLayout = (x, y) => {
        const covers = signature => {
          const [left, top, width, height] = signature.split('|', 4).map(Number)
          return left <= x && x < left + width && top <= y && y < top + height
        }
        return nodes.length === geometry.length && geometry.every(([el, before], i) => {
          if (nodes[i] !== el) return false
          const after = layout(el)
          if (before === after && !state.direct.has(el)) return true
          return !covers(before) && !covers(after) && !['STYLE', 'LINK', 'SCRIPT'].includes(el.tagName)
        })
      }
    }
  }
  return { observation, width: innerWidth }
})()`

export const OBSERVE_SHOT_JS = observeShotJs(false)

export interface BrowserPoint {
  x: number
  y: number
}

export interface BrowserTarget {
  ref?: string
  observation?: string
  x?: number
  y?: number
  draft?: BrowserDraft
}

export type Check = 'click' | 'type' | 'select' | 'insert' | 'submit' | 'press' | 'verify'

/**
 * Resolve once and check again at the same point after moving the pointer.
 * A click may legitimately focus a field. Never refocus it after the click.
 */
export const targetJs = (target: BrowserTarget, check: Check, point?: BrowserPoint, expectedText?: string) => `(() => {
  const { ref, observation, x, y, draft } = ${JSON.stringify(target)}
  const check = ${JSON.stringify(check)}
  const point = ${JSON.stringify(point ?? null)}
  const expectedText = ${JSON.stringify(expectedText ?? null)}
  const page = globalThis[Symbol.for('tomo.observation')]
  const s = page?.observation === observation ? page : globalThis[Symbol.for('tomo.screenshot')]
  const keyboard = check === 'press'
  if (!s || s.observation !== observation || (!keyboard && s.position() !== s.scroll)) return null
  if (s.draft && !draft) return null
  let record = keyboard ? s.focus : s.refs.get(ref)
  if (!keyboard && !ref && s.sameLayout && Number.isFinite(x) && Number.isFinite(y)) {
    const under = document.elementFromPoint(x, y)
    const known = s.candidates?.get(under)
    if (!under || !s.valid(known) || !(known ? s.sameHitLayout(x, y) : s.sameLayout())) return null
    if (!point) s.hit = known || s.remember(under)
    record = s.hit
    if (record?.el !== under) return null
  } else if (!s.valid(record, keyboard)) return null
  if (!record || s.stale?.(record, check === 'verify' || check === 'submit')) return null
  const { el } = record
  if (!el.isConnected || el.ownerDocument !== document || s.identity(el) !== record.identity ||
      el.closest('[inert],[aria-disabled=true],:disabled')) return null
  if (keyboard) return document.activeElement === el ? { x: 0, y: 0 } : null
  if (s.rect(el) !== record.rect || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null
  const editing = check !== 'click'
  const editor = !el.readOnly && (el.isContentEditable || el.matches('textarea,input:not([type]),input:is([type=text],[type=search],[type=email],[type=tel],[type=url],[type=password],[type=number])'))
  if (editing && !editor) return null
  if (['select', 'insert', 'submit', 'verify'].includes(check) && document.activeElement !== el) return null
  if (ref && !point && !draft) {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    record.rect = s.rect(el)
    s.scroll = s.position()
  }
  const r = el.getBoundingClientRect()
  if (r.width < 2 || r.height < 2) return null
  const p = point || (!ref ? { x, y } : { x: r.left + r.width / 2, y: r.top + r.height / 2 })
  const hit = document.elementFromPoint(p.x, p.y)
  if (!hit || !el.contains(hit) || hit.closest('[inert],[aria-disabled=true],:disabled')) return null
  const control = hit.closest(${JSON.stringify(INTERACTIVE)})
  if (control && control !== el && el.contains(control)) return null

  // Only the verified draft optimization depends on the state of other fields.
  if (draft) {
    ${FIELD_PRIVACY_JS}
    const { refs, index } = draft
    const form = el.form
    if (!form || refs[index] !== ref || (s.draft?.next ?? 0) !== index ||
        document.querySelector('dialog[open],[aria-modal=true]')) return null
    const related = [...new Set([...form.elements, ...form.querySelectorAll('[contenteditable=true],[contenteditable=""]')])]
    if (related.some(field => fields.state.has(field))) return null
    for (const [i, id] of refs.entries()) {
      const entry = s.refs.get(id)
      const field = entry?.el
      if (!entry?.emptyEditor || !s.valid(entry) || !field.isConnected || field.form !== form || fields.state.has(field) ||
          field.readOnly || field.closest('[inert],[aria-disabled=true],[aria-hidden=true],:disabled') ||
          s.identity(field) !== entry.identity || s.rect(field) !== entry.rect ||
          !field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
          field.value !== (i < index ? entry.filled : i === index && check === 'verify' ? expectedText : '')) return null
      const r = field.getBoundingClientRect()
      if (document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) !== field) return null
    }
    const context = JSON.stringify([refs, draft.deadline, form.action, related.map(field =>
      [s.identity(field), field.checked, refs.some(id => s.refs.get(id).el === field) ? null :
        field.isContentEditable ? field.innerText : field.value])])
    if (s.draft && (s.draft.form !== form || s.draft.context !== context)) return null
    if (!s.draft) s.draft = { next: 0, form, context }
  }
  if (editing) {
    const value = el.isContentEditable ? el.innerText : el.value
    if (!point) record.value = value
    else if (value !== (check === 'submit' || check === 'verify' ? expectedText : record.value)) return null
  }
  if (draft && check === 'verify') {
    record.filled = expectedText
    s.draft.next++
  }
  if (check === 'select') {
    if (typeof el.select === 'function') el.select()
    else if (!document.execCommand('selectAll')) return null
  }
  return p
})()`
