import { WATCH_PAGE_JS } from './pageSignals'
import { FIELD_PRIVACY_JS } from './browserPrivacy'
import type { BrowserDraft } from '../agent/runtime/batch'

// Run these scripts in a dedicated isolated world. The page shares the DOM, but cannot
// read or replace the object holding the actual nodes or forge refs with DOM attributes.
export const TARGET_WORLD = 1009
export const REPLACE_LABEL = /\b(?:overwrite|replace)\b/i
export const SEND_LABEL = /\bsend\b/i

export const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick]'

/** Shared by snapshots and viewport captures. Only the most recent observation is usable. */
export const BEGIN_OBSERVATION_JS = `
  globalThis[Symbol.for('tomo.observation')]?.stop()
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
    el.isContentEditable ? null : el.innerText?.slice(0, 300)])
  const formOf = el => el.form || el.closest?.('form')
  const remember = el => ({ el, rect: rect(el), identity: identity(el), form: formOf(el) })
  const refs = new Map()
  const focus = document.activeElement && remember(document.activeElement)
  const accounts = () => {
    const explicit = document.querySelectorAll('[data-account]')
    return explicit.length ? explicit : document.querySelectorAll('[aria-label*=account i],[aria-label*=profile i]')
  }
  const observedAccounts = Array.from(accounts())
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
      // A form-associated control can be outside the form's subtree.
      if (change.target.form) touched.add(change.target.form)
      for (const node of change.removedNodes) removed.add(node)
    }
  }
  const mutations = new MutationObserver(noteChanges)
  mutations.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['href','role','type','name','aria-label','aria-labelledby','disabled','aria-disabled','hidden','inert','open','aria-modal','data-account','form','formaction','action','class','style'] })
  addEventListener('pagehide', invalidate)
  addEventListener('resize', invalidate)
  const state = globalThis[Symbol.for('tomo.observation')] = {
    observation, refs, remember, rect, identity, focus, accounts, position, scroll: position(),
    valid: record => {
      noteChanges(mutations.takeRecords())
      if (invalid || viewport() !== frame) return false
      if (!changed) return true
      if (!record) return false
      const current = accounts()
      if (current.length !== observedAccounts.length ||
          observedAccounts.some((el, i) => el !== current[i] || touched.has(el))) return false
      const { el, form } = record
      if (touched.has(el) || touched.has(form) || form !== formOf(el)) return false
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

// A coordinate identifies a pixel, not a node. Record the geometry of potential hit
// targets before capture so movement while the model was thinking can't retarget it.
export const observeShotJs = (watch: boolean) => `(() => {
  ${BEGIN_OBSERVATION_JS}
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

export type Check = 'click' | 'type' | 'select' | 'insert' | 'submit' | 'press' | 'enter' | 'verify'

/**
 * Resolve once before the glide and check again at the same point after moving.
 * A click may legitimately focus a field. Never refocus it after the click.
 */
export const targetJs = (target: BrowserTarget, check: Check, point?: BrowserPoint, expectedText?: string) => `(() => {
  const { ref, observation, x, y, draft } = ${JSON.stringify(target)}
  const check = ${JSON.stringify(check)}
  const point = ${JSON.stringify(point ?? null)}
  const expectedText = ${JSON.stringify(expectedText ?? null)}
  const s = globalThis[Symbol.for('tomo.observation')]
  if (!s || s.observation !== observation || s.position() !== s.scroll) return null
  if (s.draft && !draft) return null
  const keyboard = check === 'press' || check === 'enter'
  let record = keyboard ? s.focus : s.refs.get(ref)
  if (!keyboard && !ref && s.sameLayout && Number.isFinite(x) && Number.isFinite(y)) {
    const under = document.elementFromPoint(x, y)
    const known = s.candidates?.get(under)
    if (!under || !s.valid(known) || !(known ? s.sameHitLayout(x, y) : s.sameLayout())) return null
    if (!point) s.hit = known || s.remember(under)
    record = s.hit
    if (record?.el !== under) return null
  } else if (!s.valid(record)) return null
  if (!record || s.stale?.(record, check === 'verify' || check === 'submit')) return null
  const { el } = record
  if (!el.isConnected || el.ownerDocument !== document || s.identity(el) !== record.identity ||
      s.rect(el) !== record.rect || el.closest('iframe,frame,[inert],[aria-disabled=true],:disabled') ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null
  const editing = !keyboard && check !== 'click'
  const editor = !el.readOnly && (el.isContentEditable || el.matches('textarea,input:not([type]),input:is([type=text],[type=search],[type=email],[type=tel],[type=url],[type=password],[type=number])'))
  if (editing && !editor) return null
  const focused = keyboard || check === 'select' || check === 'insert' || check === 'submit' || check === 'verify'
  if (focused && document.activeElement !== el) return null
  const pageKey = keyboard && el === document.body && !el.isContentEditable
  if (pageKey && check !== 'press') return null
  if (!keyboard && ref && !point && !draft) {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    record.rect = s.rect(el)
    s.scroll = s.position()
  }
  const r = el.getBoundingClientRect()
  if (!pageKey && (r.width < 2 || r.height < 2)) return null
  const p = point || (!keyboard && !ref ? { x, y } : { x: r.left + r.width / 2, y: r.top + r.height / 2 })
  const hit = pageKey ? el : document.elementFromPoint(p.x, p.y)
  if (!hit || !el.contains(hit) || hit.closest('[inert],[aria-disabled=true],:disabled')) return null
  const control = hit.closest(${JSON.stringify(INTERACTIVE)})
  if (control && control !== el && el.contains(control)) return null

  ${FIELD_PRIVACY_JS}
  const protectedField = el => fields.state.has(el)
  const subject = control || el
  const form = subject.form || subject.closest('form')
  const scope = form || subject.closest('[role=dialog],dialog,fieldset,section,article,main') || document.body
  const name = field => field.getAttribute('aria-label') || field.labels?.[0]?.innerText ||
    (!field.isContentEditable && !protectedField(field) && field.innerText) ||
    (field.tagName === 'INPUT' && /^(button|submit|reset|image)$/.test(field.type) && (field.value || field.alt)) || field.placeholder || field.title || field.name || ''
  const value = field => field.isContentEditable ? field.innerText : field.value
  const related = [...new Set([...(form?.elements || []), ...scope.querySelectorAll('input,textarea,select,[contenteditable=true],[contenteditable=""]')])]
  // Only this isolated world can bind refs to nodes. Recheck all remaining
  // destinations before each input, including hover and focus transitions.
  // Native value assignments can change a sibling without a DOM mutation.
  if (draft) {
    const { refs, index } = draft
    if (!form || el.form !== form || refs[index] !== ref || (s.draft?.next ?? 0) !== index ||
        document.querySelector('dialog[open],[aria-modal=true]') || related.some(protectedField)) return null
    for (const [i, id] of refs.entries()) {
      const entry = s.refs.get(id)
      const field = entry?.el
      if (!entry?.emptyEditor || !s.valid(entry) || !field.isConnected || field.form !== form || protectedField(field) ||
          field.readOnly || field.closest('[inert],[aria-disabled=true],[aria-hidden=true],:disabled') ||
          s.identity(field) !== entry.identity || s.rect(field) !== entry.rect ||
          !field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
          field.value !== (i < index ? entry.filled : i === index && check === 'verify' ? expectedText : '')) return null
      const r = field.getBoundingClientRect()
      if (document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) !== field) return null
    }
    const context = JSON.stringify([refs, draft.deadline, form.action, related.map(field =>
      [name(field), field.type, field.checked, refs.some(id => s.refs.get(id).el === field) ? null : value(field)])])
    if (s.draft && (s.draft.form !== form || s.draft.context !== context)) return null
    if (!s.draft) s.draft = { next: 0, form, context }
  }
  const submitControl = field => field.matches('button:not([type]),button[type=submit],input[type=submit],input[type=image]')
  const submits = !!form && submitControl(subject)
  const submitter = submits ? subject : form && (editing || check === 'enter') ? related.find(submitControl) : null
  if (submitter?.disabled && (check === 'enter' || check === 'submit')) return null
  const accounts = s.accounts()
  const account = accounts.length === 1 ? accounts[0] : null
  const accountName = account && [account.getAttribute('data-account'), name(account)].filter(Boolean).join(' · ')
  const destination = subject.href || (subject.hasAttribute('formaction') && subject.formAction) ||
    (submitter?.hasAttribute('formaction') && submitter.formAction) || form?.action
  const label = pageKey ? document.title : name(subject)
  const role = subject.matches('input:is([type=button],[type=submit],[type=reset],[type=image])') ? 'button' :
    subject.getAttribute('role') || subject.tagName.toLowerCase()
  const redact = fields.clean
  // Derive the proposal from distinct live fields, never by parsing page text
  // or treating a form endpoint as the recipient. Keep protected data local.
  const sends = ${SEND_LABEL}
  const sendButton = (editing || check === 'enter') && [...scope.querySelectorAll('button,[role=button],input[type=submit],input[type=button]')]
    .some(button => sends.test(name(button)))
  const isSend = sends.test(label) || (submitter && sends.test(name(submitter))) || sendButton
  const replaces = ${REPLACE_LABEL}
  const replacing = replaces.test(label) || (submitter && replaces.test(name(submitter))) ||
    ((editing || check === 'enter') && [...scope.querySelectorAll('button,[role=button],input[type=submit],input[type=button]')]
      .some(button => replaces.test(name(button))))
  const draftField = pattern => {
    const matches = related.filter(f => f.type !== 'hidden' && !submitControl(f) && pattern.test(name(f).trim().replace(/:$/, '')))
    if (matches.length !== 1) return null
    const field = matches[0]
    if (protectedField(field) || !field.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return null
    return field
  }
  const from = draftField(/^(?:from|sender|sending account)$/i)
  const to = draftField(/^(?:to|recipient|recipients|send to)$/i)
  const message = draftField(/^(?:message|body|content|message body|email body|compose message)$/i)
  const proposed = f => f === el && editing && expectedText !== null ? expectedText : value(f)
  const sender = from ? proposed(from) : account && !protectedField(account) &&
    (account.getAttribute('data-account')?.trim() || name(account).replace(/^(?:account|profile)[: ]*/i, '').trim())
  const send = isSend && sender && to && message
    ? { account: sender, recipient: proposed(to), content: proposed(message) } : null
  const complete = send && Object.values(send).every(v => typeof v === 'string' && v.trim() && redact(v) === v)
  // Only an actual overwrite form can supply the file and new contents.
  // Never infer either from a link, endpoint or nearby text.
  const file = replacing && draftField(/^(?:file path|target file|target path)$/i)
  const replacementBody = replacing && draftField(/^(?:new content|replacement content|content)$/i)
  const replacement = replacing && form && submitter && replaces.test(name(submitter)) &&
    !isSend && sender && file && replacementBody && file.form === form && replacementBody.form === form
    ? { account: sender, file: proposed(file), content: proposed(replacementBody) } : null
  const knownReplacement = replacement && Object.values(replacement).every(v => typeof v === 'string' && v.trim() && redact(v) === v)
  const summary = [
    accountName && 'Account: ' + accountName,
    submitter && 'Submit: ' + name(submitter),
    destination && 'Destination: ' + destination,
    ...related.filter(field => field.type !== 'hidden').map(field =>
      name(field) + ': ' + (protectedField(field) ? '[protected]' : value(field))),
    scope !== document.body && !scope.querySelector('textarea,[contenteditable]') && scope.innerText
  ].filter(Boolean).join(' · ')
  // Keep the complete comparison inside this world. A field being filled is the only
  // allowed change, and only after the actual insert has happened.
  const seal = JSON.stringify([label, role, submits, !!isSend, !!replacing, file && name(file), replacementBody && name(replacementBody), !!editor, accountName, destination, form?.action, subject.href,
    from && name(from), to && name(to), message && name(message),
    subject.formAction, submitter?.formAction, submitter && name(submitter), related.map(field =>
      [name(field), field === el && editing ? null : value(field), field.checked])])
  if (!point) {
    record.seal = seal
    record.value = value(el)
  } else if (record.seal !== seal || (editing && value(el) !== (check === 'submit' || check === 'verify' ? expectedText : record.value))) {
    return null
  }
  if (draft && check === 'verify') {
    record.filled = expectedText
    s.draft.next++
  }
  if (check === 'select') {
    if (typeof el.select === 'function') el.select()
    else if (!document.execCommand('selectAll')) return null
  }
  if (point) return p
  return { ...p, url: redact(location.href), label: redact(label).slice(0, 240), role,
    context: redact(summary).slice(0, 2000), submits, protected: protectedField(subject),
    editable: keyboard && !!editor && subject === el,
    ...(isSend ? { send: complete ? send : null } : {}),
    ...(replacing ? { replacement: knownReplacement ? replacement : null } : {}) }
})()`
