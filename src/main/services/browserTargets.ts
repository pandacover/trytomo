// Run these scripts in a dedicated isolated world. The page shares the DOM, but cannot
// read or replace the object holding the actual nodes or forge refs with DOM attributes.
export const TARGET_WORLD = 1009

export const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick]'

export const PROTECTED_FIELD_JS = `
  const protectedField = el => el.type === 'password' ||
    /password|cc-|one-time-code|otp|cvc|cvv|card.?number|security.?code|verification.?code/i.test(
      [el.autocomplete, el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' '))
`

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
    el.isContentEditable ? null : el.innerText?.slice(0, 300)])
  const remember = el => ({ el, rect: rect(el), identity: identity(el) })
  const refs = new Map()
  const focus = document.activeElement && remember(document.activeElement)
  let changed = false
  const invalidate = () => { changed = true }
  const mutations = new MutationObserver(invalidate)
  mutations.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['href','role','type','name','aria-label','disabled','aria-disabled','hidden','inert','open','aria-modal','data-account','formaction','action','class','style'] })
  addEventListener('pagehide', invalidate)
  addEventListener('resize', invalidate)
  const state = globalThis[Symbol.for('tomo.observation')] = {
    observation, refs, remember, rect, identity, focus, position, scroll: position(),
    valid: () => {
      if (mutations.takeRecords().length) invalidate()
      return !changed && viewport() === frame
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
export const OBSERVE_SHOT_JS = `(() => {
  ${BEGIN_OBSERVATION_JS}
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

export type Check = 'click' | 'type' | 'select' | 'insert' | 'submit' | 'press' | 'enter'

/**
 * Resolve once before the glide and check again at the same point after moving.
 * A click may legitimately focus a field. Never refocus it after the click.
 */
export const targetJs = (target: BrowserTarget, check: Check, point?: BrowserPoint, expectedText?: string) => `(() => {
  const { ref, observation, x, y } = ${JSON.stringify(target)}
  const check = ${JSON.stringify(check)}
  const point = ${JSON.stringify(point ?? null)}
  const expectedText = ${JSON.stringify(expectedText ?? null)}
  const s = globalThis[Symbol.for('tomo.observation')]
  if (!s || !s.valid() || s.observation !== observation || s.position() !== s.scroll) return null
  const keyboard = check === 'press' || check === 'enter'
  let record = keyboard ? s.focus : s.refs.get(ref)
  if (!keyboard && !ref && s.sameLayout && Number.isFinite(x) && Number.isFinite(y)) {
    const under = document.elementFromPoint(x, y)
    if (!under || !s.sameLayout()) return null
    if (!point) s.hit = s.remember(under)
    record = s.hit
    if (record?.el !== under) return null
  }
  if (!record) return null
  const { el } = record
  if (!el.isConnected || el.ownerDocument !== document || s.identity(el) !== record.identity ||
      s.rect(el) !== record.rect || el.closest('iframe,frame,[inert],[aria-disabled=true],:disabled') ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null
  const editing = !keyboard && check !== 'click'
  if (editing && (el.readOnly || !(el.isContentEditable || el.matches('textarea,input:not([type]),input:is([type=text],[type=search],[type=email],[type=tel],[type=url],[type=password],[type=number])')))) return null
  const focused = keyboard || check === 'select' || check === 'insert' || check === 'submit'
  if (focused && document.activeElement !== el) return null
  const pageKey = keyboard && el === document.body && !el.isContentEditable
  if (pageKey && check !== 'press') return null
  if (!keyboard && ref && !point) {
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

  ${PROTECTED_FIELD_JS}
  const subject = control || el
  const form = subject.form || subject.closest('form')
  const scope = form || subject.closest('[role=dialog],dialog,fieldset,section,article,main') || document.body
  const name = field => field.getAttribute('aria-label') || field.labels?.[0]?.innerText ||
    (!field.isContentEditable && !protectedField(field) && field.innerText) ||
    (field.tagName === 'INPUT' && /^(button|submit|reset|image)$/.test(field.type) && (field.value || field.alt)) || field.placeholder || field.title || field.name || ''
  const value = field => field.isContentEditable ? field.innerText : field.value
  const fields = [...new Set([...(form?.elements || []), ...scope.querySelectorAll('input,textarea,select,[contenteditable=true],[contenteditable=""]')])]
  const submitControl = field => field.matches('button:not([type]),button[type=submit],input[type=submit],input[type=image]')
  const submits = !!form && submitControl(subject)
  const submitter = submits ? subject : form && (editing || check === 'enter') ? fields.find(submitControl) : null
  if (submitter?.disabled && (check === 'enter' || check === 'submit')) return null
  const account = document.querySelector('[data-account]') || document.querySelector('[aria-label*=account i],[aria-label*=profile i]')
  const accountName = account && [account.getAttribute('data-account'), name(account)].filter(Boolean).join(' · ')
  const destination = subject.href || (subject.hasAttribute('formaction') && subject.formAction) ||
    (submitter?.hasAttribute('formaction') && submitter.formAction) || form?.action
  const label = pageKey ? document.title : name(subject)
  const role = subject.matches('input:is([type=button],[type=submit],[type=reset],[type=image])') ? 'button' :
    subject.getAttribute('role') || subject.tagName.toLowerCase()
  const privateValues = fields.filter(protectedField).map(value).filter(Boolean)
  const redact = text => privateValues.reduce((out, secret) => out.replaceAll(secret, '[protected]'), text)
  const summary = [
    accountName && 'Account: ' + accountName,
    submitter && 'Submit: ' + name(submitter),
    destination && 'Destination: ' + destination,
    ...fields.filter(field => field.type !== 'hidden').map(field =>
      name(field) + ': ' + (protectedField(field) ? '[protected]' : value(field))),
    scope !== document.body && !scope.querySelector('textarea,[contenteditable]') && scope.innerText
  ].filter(Boolean).join(' · ')
  // Keep the complete comparison inside this world. A field being filled is the only
  // allowed change, and only after the actual insert has happened.
  const seal = JSON.stringify([label, role, submits, accountName, destination, form?.action, subject.href,
    subject.formAction, submitter?.formAction, submitter && name(submitter), fields.map(field =>
      [name(field), field === el && editing ? null : value(field), field.checked])])
  if (!point) {
    record.seal = seal
    record.value = value(el)
  } else if (record.seal !== seal || (editing && value(el) !== (check === 'submit' ? expectedText : record.value))) {
    return null
  }
  if (check === 'select') {
    if (typeof el.select === 'function') el.select()
    else if (!document.execCommand('selectAll')) return null
  }
  if (point) return p
  return { ...p, url: redact(location.href), label: redact(label).slice(0, 240), role,
    context: redact(summary).slice(0, 2000), submits, protected: protectedField(subject) }
})()`
