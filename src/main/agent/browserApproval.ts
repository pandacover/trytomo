import { createHash } from 'node:crypto'
import { parseKeys, type BrowserApi, type BrowserGuards, type BrowserProposal, type PanelHandoff } from '../services/Browser'
import { REPLACE_LABEL, SEND_LABEL } from '../services/browserTargets'
import { scrubSecrets } from './secrets'
import { browserModule } from './browser'
import type { ToolModuleFactory } from './module'
import { ruled, type Gate } from './rules'

const consequence = /\b(send|submit|publish|post|share|invite|delete|remove|erase|pay|buy|purchase|checkout|place order|confirm|transfer|install|authorize|grant|subscribe|unsubscribe|change password|save changes|sign (?:in|out)|log (?:in|out))\b/i

/** A role alone cannot tell whether a button submits, especially on JS applications. */
export const needsBrowserConfirmation = (p: BrowserProposal) => {
  if (p.action === 'type') return !!p.submit
  if (p.action === 'press') {
    const { key, modifiers } = parseKeys(p.keys ?? '')
    if (p.editable && key === 'a' && (modifiers === 2 || modifiers === 4)) return false
    return key === 'Enter' || key === ' ' || key === 'Delete' || (modifiers & ~8) !== 0
  }
  if (p.submits === false && p.role === 'button' && /^(compose|new (?:draft|message|email))$/i.test(p.label.trim())) return false
  return p.submits || p.replacement !== undefined || REPLACE_LABEL.test(p.label) || consequence.test(p.label) ||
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
  return async (p: BrowserProposal, signal: AbortSignal, retain?: (expiry: AbortSignal) => void) => {
    if (signal.aborted) return false
    if (!needsBrowserConfirmation(p)) return true
    if (!URL.canParse(p.url) || !p.label.trim() || p.label.length >= 240 || p.context.length >= 2000) return false
    const page = new URL(p.url)
    if (page.protocol !== 'https:' && page.protocol !== 'http:') return false
    const sending = p.send !== undefined || SEND_LABEL.test(p.label)
    const replacing = p.replacement !== undefined || REPLACE_LABEL.test(p.label)
    if (replacing) {
      if (sending || !p.replacement || /^(?:a|link)$/i.test(p.role)) return false
      const { account, file, content } = p.replacement
      if ([account, file, content].some(v => !v?.trim() || v.length > 2000 || scrubSecrets(v, 1) !== v)) return false
    }
    const submission = replacing || sending || p.submit || p.submits || consequence.test(p.label) ||
      (p.action === 'press' && parseKeys(p.keys ?? '').key === 'Enter' && p.role !== 'button')
    if (submission && !p.context.trim() && !/^(?:a|link)$/i.test(p.role)) return false
    if (sending) {
      if (!p.send) return false
      const { account, recipient, content } = p.send
      if ([account, recipient, content].some(v => !v?.trim() || v.length > 2000 || scrubSecrets(v, 1) !== v)) return false
    }
    // A reviewed navigation button may recur on the next step of a wizard.
    // Reserve only effects, using the same identity for all send gestures.
    if (submission) {
      const effect = p.send
        ? ['send', page.origin, p.send.account, p.send.recipient, p.send.content]
        : p.replacement
          ? ['overwrite', page.origin, p.replacement.account, p.replacement.file, p.replacement.content]
          : ['submit', p.url, p.context]
      const key = createHash('sha256').update(JSON.stringify(effect)).digest('hex')
      if (attempted.has(key)) return false
      attempted.add(key)
    }
    const action = p.action === 'click' ? 'Click' : p.action === 'press' ? `Press ${p.keys} on` : 'Fill and submit'
    const detail = scrubSecrets([
      page.origin + page.pathname,
      `${action} “${p.label}” (${p.role})`,
      p.send && `From ${JSON.stringify(p.send.account)} to ${JSON.stringify(p.send.recipient)}`,
      p.send && `Message ${JSON.stringify(p.send.content)}`,
      p.replacement && `Overwrite ${JSON.stringify(p.replacement.file)} as ${JSON.stringify(p.replacement.account)}`,
      p.replacement && `New content ${JSON.stringify(p.replacement.content)}`,
      p.context,
      p.action === 'type' ? `New value: ${p.text ?? '[protected]'}` : ''
    ].filter(Boolean).join('\n'))
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(ttlMs)])
    const ok = await confirm('Approve this browser action?', detail, deadline).catch(() => false)
    if (!ok || deadline.aborted) return false
    retain?.(deadline)
    return true
  }
}

interface BrowserPolicy {
  readonly handoff?: PanelHandoff
  readonly canMonitor?: () => boolean
  readonly gate: Gate
  readonly interrupted: () => string | null
  readonly intervention: () => AbortSignal
  readonly allowsSubmission: () => boolean
}

/**
 * Only one physical input runs at a time. Consume the preflight decision when
 * that tool starts, then recheck it at each dispatch, including after a card.
 * Background reads neither consume a decision nor inherit its permission.
 */
export const guardedBrowser = (browser: BrowserApi, policy: BrowserPolicy, ttlMs?: number): ToolModuleFactory => ctx => {
  const { gate, interrupted, intervention, allowsSubmission } = policy
  // No deputy for a potentially irreversible operation.
  const approve = browserAuthorization((title, detail, signal) => gate.ask(ctx, title, detail, signal), ttlMs)
  const canObserve = () => gate.decide('mcp__browser__snapshot', {}).verdict === 'allow'
  let pending: { tool: string; guards: BrowserGuards } | undefined
  const module = ruled(browserModule(browser, {
    canObserve, canMonitor: policy.canMonitor, beforeInput: interrupted, initialSignal: intervention, handoff: policy.handoff,
    forInput: tool => {
      const permission = pending
      pending = undefined
      if (permission?.tool !== 'mcp__browser__' + tool)
        return { beforeInput: () => 'This operation needs a new permission check.' }
      return permission.guards
    }
  }), gate)(ctx)
  return {
    ...module,
    canUseTool: async (tool, input, signal) => {
      if (!/^mcp__browser__(?:click|type|press|scroll)$/.test(tool)) return module.canUseTool!(tool, input, signal)
      pending = undefined
      const initial = gate.decide(tool, input)
      const stop = AbortSignal.any([ctx.signal, signal, intervention()])
      const answer = await module.canUseTool!(tool, input, signal)
      if (answer?.behavior !== 'allow') return answer

      let expiry: AbortSignal | undefined
      const beforeInput = () => {
        const reason = interrupted()
        if (reason) return reason
        if (stop.aborted) return 'The user interrupted this action. Check the current state before continuing.'
        const current = gate.decide(tool, input)
        if (current.verdict === 'block') return current.reason ?? 'Browser input was blocked.'
        if (current.verdict === 'ask' && initial.verdict !== 'ask')
          return 'Browser permissions changed. Review the next step again.'
        if (expiry && (expiry.aborted || !allowsSubmission())) return 'Approval expired or was revoked. Check the result before continuing.'
        return null
      }
      // beforeDesktopAction consumes a pending correction and reports it to
      // the model before the runtime journals the call. A denial here would
      // bypass that hook. Dispatch still checks for later corrections.
      const reason = interrupted() ? null : beforeInput()
      if (reason) return { behavior: 'deny', message: reason }
      pending = { tool, guards: {
        beforeInput, canObserve,
        authorize: async (proposal, request) => {
          if (beforeInput() || (needsBrowserConfirmation(proposal) && !allowsSubmission())) return false
          const ok = await approve(proposal, AbortSignal.any([request, stop]), deadline => { expiry = deadline })
          return ok && !beforeInput()
        }
      } }
      // A reviewed input ends a queued plan. Later fields need a fresh decision.
      return initial.verdict === 'ask' ? { ...answer, approved: true } : answer
    }
  }
}
