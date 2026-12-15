import type { WebContents } from 'electron'
import { TimedOut, within } from '../bounded'

/**
 * Shared by page scripts, including isolated worlds. Keep values local to a single
 * observation. A field can also be echoed in a label, page text, URL or title.
 * Scrub before clipping, including fields beyond the snapshot's element limit.
 */
export const FIELD_PRIVACY_JS = String.raw`
  const fields = (() => {
    const controls = 'input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=combobox],[role=spinbutton]'
    const labelledBy = (el) => (el.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(id => id && el.getRootNode().getElementById(id)?.innerText).filter(Boolean).join(' ')
    const label = (el) => labelledBy(el) || el.getAttribute('aria-label') || el.labels?.[0]?.innerText
    const sensitive = (el) => {
      if (el.type === 'password' || el.getAttribute('type')?.toLowerCase() === 'password') return true
      const tokens = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/)
      if (tokens.some(t => /^(?:current-password|new-password|one-time-code|cc-.+|transaction-.+)$/.test(t))) return true
      // Also cover revealed passwords and sites without autocomplete metadata.
      const hints = ['name', 'id', 'aria-label', 'placeholder', 'title', 'data-testid', 'autocomplete'].map(k => el.getAttribute(k))
      hints.push(labelledBy(el), el.labels?.[0]?.innerText)
      const words = hints.filter(Boolean).join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^a-zA-Z0-9]+/g, ' ')
      return /pass *(?:word|code|phrase)|passwd|\b(?:pwd|pin|t?otp\d*|2fa|mfa)\b/i.test(words) ||
        /(?:one *time|verification|security|login|auth(?:entication)?|sms|confirmation) *code/i.test(words) ||
        /\b(?:cvv2?|cvc2?|csc|cc|ccnum(?:ber)?|pan|iban|card|exp|mm yy(?:yy)?)\b/i.test(words) ||
        /(?:credit|debit) *card|card *(?:number|no\b|num|holder|name|exp|security|code|cvc|cvv)|expir(?:y|ation)|(?:bank|account|routing) *number/i.test(words)
    }
    const state = new Map()
    const values = new Set()
    const remember = value => {
      if (!value) return
      value = String(value)
      // The page reader collapses horizontal whitespace before redaction.
      const trimmed = value.trim()
      for (const variant of new Set([value, trimmed, trimmed.replace(/[ \t\u00a0]+/g, ' ')])) {
        if (!variant) continue
        values.add(variant)
        values.add(encodeURIComponent(variant.toWellFormed()))
        // Form serialization uses "+" for spaces and escapes additional punctuation.
        values.add(new URLSearchParams([['', variant]]).toString().slice(1))
      }
    }
    const scan = root => {
      for (const el of root.querySelectorAll(controls)) {
        if (!sensitive(el)) continue
        const value = el.value ?? el.innerText
        state.set(el, value ? 'filled' : 'empty')
        remember(value)
        remember(el.getAttribute('value'))
        remember(el.defaultValue)
        if (value) for (const option of el.selectedOptions || []) remember(option.label)
      }
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) scan(el.shadowRoot)
    }
    scan(document)
    const echoes = [...values].sort((a, b) => b.length - a.length)
    const clean = text => {
      let result = String(text || '')
      for (const value of echoes) result = result.replaceAll(value, '••••••')
      return result
    }
    const name = el => label(el) || (!state.has(el) && (el.innerText ||
      (el.tagName === 'INPUT' && /^(button|submit|reset)$/.test(el.type) && el.value))) ||
      el.placeholder || el.title || el.alt || el.name
    const touches = el => [...state.keys()].some(field => el.contains(field) || field.contains(el))
    return { state, clean, name, touches, populated: values.size > 0 }
  })()
`

/** Pixels and arbitrary script output cannot be scrubbed like structured observations. */
export const PRIVATE_CONTENT_JS = `(() => {
  ${FIELD_PRIVACY_JS}
  return fields.populated
})()`

/** Check every frame, including cross-origin payment widgets. An unavailable frame
 * is not evidence that the page is clear. Repeat after capture before releasing pixels. */
export const checkPagePrivacy = async (wc: WebContents, ms: number) => {
  const main = wc.mainFrame
  const states = await within(Promise.all(main.framesInSubtree.map(async frame =>
    frame === main
      ? wc.executeJavaScriptInIsolatedWorld(1002, [{ code: PRIVATE_CONTENT_JS }])
      : frame.executeJavaScript(PRIVATE_CONTENT_JS)
  )), ms, 'The page').catch((e: unknown) => {
    if (e instanceof TimedOut) throw e
    throw new Error('Could not check the page for protected fields.')
  })
  if (!states.length || states.some(value => value !== false))
    throw new Error('This page may contain protected field values. Use a snapshot to check field state instead.')
}
