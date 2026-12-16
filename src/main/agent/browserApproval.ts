import type { BrowserApi, BrowserGuards, PanelHandoff } from '../services/Browser'
import { browserModule } from './browser'
import type { ToolModuleFactory } from './module'
import { ruled, type Gate } from './rules'

interface BrowserPolicy {
  readonly handoff?: PanelHandoff
  readonly canMonitor?: () => boolean
  readonly gate: Gate
  readonly interrupted: () => string | null
  readonly intervention: () => AbortSignal
}

/**
 * Only one physical input runs at a time. Consume the preflight decision when
 * that tool starts, then recheck it at each dispatch, including after a card.
 * Background reads neither consume a decision nor inherit its permission.
 */
export const guardedBrowser = (browser: BrowserApi, policy: BrowserPolicy): ToolModuleFactory => ctx => {
  const { gate, interrupted, intervention } = policy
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

      const beforeInput = () => {
        const reason = interrupted()
        if (reason) return reason
        if (stop.aborted) return 'The user interrupted this action. Check the current state before continuing.'
        const current = gate.decide(tool, input)
        if (current.verdict === 'block') return current.reason ?? 'Browser input was blocked.'
        if (current.verdict === 'ask' && initial.verdict !== 'ask')
          return 'Browser permissions changed. Review the next step again.'
        return null
      }
      // beforeDesktopAction consumes a pending correction and reports it to
      // the model before the runtime journals the call. A denial here would
      // bypass that hook. Dispatch still checks for later corrections.
      const reason = interrupted() ? null : beforeInput()
      if (reason) return { behavior: 'deny', message: reason }
      pending = { tool, guards: { beforeInput, canObserve } }
      // A reviewed input ends a queued plan. Later fields need a fresh decision.
      return initial.verdict === 'ask' ? { ...answer, approved: true } : answer
    }
  }
}
