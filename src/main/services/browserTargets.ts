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
export const OBSERVE_SHOT_JS = `(() => {
  ${beginObservationJs('tomo.screenshot')}
  const pageKey = Symbol.for('tomo.observation')
  globalThis[pageKey]?.stop()
  delete globalThis[pageKey]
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
  }
  return { observation, width: innerWidth }
})()`

// Cleanup can race a replacement observation. Drop only the matching token.
export const dropObservationJs = (observation: string) => `(() => {
  for (const name of ['tomo.observation', 'tomo.screenshot']) {
    const key = Symbol.for(name)
    const state = globalThis[key]
    if (state?.observation === ${JSON.stringify(observation)}) {
      state.stop()
      delete globalThis[key]
    }
  }
})()`

export interface BrowserPoint {
  x: number
  y: number
}

export interface BrowserTarget {
  ref?: string
  observation?: string
  x?: number
  y?: number
}

export type Check = 'click' | 'type' | 'select' | 'insert' | 'submit' | 'press'

/**
 * Resolve once and check again at the same point after moving the pointer.
 * A click may legitimately focus a field. Never refocus it after the click.
 */
export const targetJs = (target: BrowserTarget, check: Check, point?: BrowserPoint, expectedText?: string) => `(() => {
  const { ref, observation, x, y } = ${JSON.stringify(target)}
  const check = ${JSON.stringify(check)}
  const point = ${JSON.stringify(point ?? null)}
  const expectedText = ${JSON.stringify(expectedText ?? null)}
  const page = globalThis[Symbol.for('tomo.observation')]
  const s = page?.observation === observation ? page : globalThis[Symbol.for('tomo.screenshot')]
  const keyboard = check === 'press'
  if (!s || s.observation !== observation || (!keyboard && s.position() !== s.scroll)) return null
  let record = keyboard ? s.focus : s.refs.get(ref)
  if (!keyboard && !ref && s.sameLayout && Number.isFinite(x) && Number.isFinite(y)) {
    const under = document.elementFromPoint(x, y)
    if (!under || !s.valid() || !s.sameLayout()) return null
    if (!point) s.hit = s.remember(under)
    record = s.hit
    if (record?.el !== under) return null
  } else if (!s.valid(record, keyboard)) return null
  if (!record) return null
  const { el } = record
  if (!el.isConnected || el.ownerDocument !== document || s.identity(el) !== record.identity ||
      el.closest('[inert],[aria-disabled=true],:disabled')) return null
  if (keyboard) return document.activeElement === el ? { x: 0, y: 0 } : null
  if (s.rect(el) !== record.rect || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null
  const editing = check !== 'click'
  const editor = !el.readOnly && (el.isContentEditable || el.matches('textarea,input:not([type]),input:is([type=text],[type=search],[type=email],[type=tel],[type=url],[type=password],[type=number])'))
  if (editing && !editor) return null
  if (['select', 'insert', 'submit'].includes(check) && document.activeElement !== el) return null
  if (ref && !point) {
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

  if (editing) {
    const value = el.isContentEditable ? el.innerText : el.value
    if (!point) record.value = value
    else if (value !== (check === 'submit' ? expectedText : record.value)) return null
  }
  if (check === 'select') {
    if (typeof el.select === 'function') el.select()
    else if (!document.execCommand('selectAll')) return null
  }
  return p
})()`
