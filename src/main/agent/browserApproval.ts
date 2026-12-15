import { createHash } from 'node:crypto'
import { parseKeys, type BrowserProposal } from '../services/Browser'
import { scrubSecrets } from './secrets'

const consequence = /\b(send|submit|publish|post|share|invite|delete|remove|erase|pay|buy|purchase|checkout|place order|confirm|transfer|install|authorize|grant|subscribe|unsubscribe|change password|save changes|sign (?:in|out)|log (?:in|out))\b/i
const activation = (keys: string) => {
  const { key, modifiers } = parseKeys(keys)
  return key === 'Enter' || key === ' ' || key === 'Delete' || (modifiers & ~8) !== 0
}

/** A role alone cannot tell whether a button submits, especially on JS applications. */
export const needsBrowserConfirmation = (p: BrowserProposal) => {
  if (p.action === 'type') return !!p.submit
  if (p.action === 'press') return activation(p.keys ?? '')
  return p.submits || consequence.test(p.label) ||
    !/^(?:a|link|input|textbox|textarea|select|option|combobox|tab|radio|checkbox|summary)$/i.test(p.role)
}

type Confirm = (title: string, detail: string, signal: AbortSignal) => Promise<boolean>

/**
 * Per reply. The only grant is the return to the awaiting dispatch. Nothing
 * transferable is handed to the model, saved to history or reused on resume.
 * Reserve before asking, so denial, timeout or an uncertain send cannot be
 * retried in the same reply, including through a different submit gesture.
 */
export const browserAuthorization = (confirm: Confirm, ttlMs = 90_000) => {
  const attempted = new Set<string>()
  return async (p: BrowserProposal, signal: AbortSignal) => {
    if (signal.aborted) return false
    if (!needsBrowserConfirmation(p)) return true
    if (!URL.canParse(p.url) || !p.label.trim() || p.label.length >= 240 || p.context.length >= 2000) return false
    const page = new URL(p.url)
    if (page.protocol !== 'https:' && page.protocol !== 'http:') return false
    const submission = p.submit || p.submits || consequence.test(p.label) || (p.keys && activation(p.keys))
    if (submission && !p.context.trim() && !/^(?:a|link)$/i.test(p.role)) return false
    const key = createHash('sha256').update(JSON.stringify([p.url, p.context, submission ? 'submit' : [p.label, p.keys]])).digest('hex')
    if (attempted.has(key)) return false
    attempted.add(key)
    const action = p.action === 'click' ? 'Click' : p.action === 'press' ? `Press ${p.keys} on` : 'Fill and submit'
    const detail = scrubSecrets([
      page.origin + page.pathname,
      `${action} “${p.label}” (${p.role})`,
      p.context,
      p.action === 'type' ? `New value: ${p.text ?? '[protected]'}` : ''
    ].filter(Boolean).join('\n'))
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(ttlMs)])
    const ok = await confirm('Approve this browser action?', detail, deadline).catch(() => false)
    return ok && !deadline.aborted
  }
}
