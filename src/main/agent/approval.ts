import { z } from 'zod'
import { createSdkMcpServer, tool } from './runtime'
import type { ToolModuleFactory } from './module'
import type { Gate } from './rules'
import { scrubSecrets, shownText } from './secrets'

export const APPROVAL_TOOL = 'mcp__approval__ask_approval'
export const APPROVAL_DESCRIPTION = 'Ask the user to approve one specific irreversible or outward-facing action.'
export const APPROVAL_INPUT = {
  action: z.string().trim().min(1).describe('One plain sentence describing what will happen'),
  detail: z.string().trim().describe('The exact target and relevant details, such as the file and replacement, recipient and message, or setting and new value. Leave empty if these are in the action. Omit secrets.')
}

export const approvalInstructions = (name: string) =>
  `Immediately before an irreversible or outward-facing action, call ${name} with the specific action and exact target. Load it with ToolSearch "select:${name}" if needed. This includes submitting forms, sending or publishing, making purchases, deleting or overwriting files, installing or uninstalling software, and changing system or security settings. Prepare drafts and identify the target first. The card asks the user, so use the tool instead of asking in chat. After approval, carry out only the approved action. If the action or target changes, ask again. If denied, stop that action. If delivery is uncertain, check the result before considering another attempt.`

/** Browser-only replies use the same user decision queue as desktop replies. */
export const approvalModule = (gate: Gate, interrupted: () => string | null, intervention: () => AbortSignal): ToolModuleFactory => (ctx) => {
  const blocked = (input: Record<string, unknown>) => {
    const decision = gate.decide(APPROVAL_TOOL, input)
    return interrupted() ?? (decision.verdict === 'block' ? decision.reason ?? 'Approval is blocked by the bot’s rules.' : null)
  }
  const noApproval = (text: string) => ({ content: [{ type: 'text' as const, text }], _meta: { 'tomo/replan': true } })
  const ask = tool('ask_approval', APPROVAL_DESCRIPTION, APPROVAL_INPUT, async (input, extra) => {
    const request = (extra as { signal?: AbortSignal } | undefined)?.signal
    const signal = AbortSignal.any([ctx.signal, intervention(), ...(request ? [request] : [])])
    const reason = blocked(input)
    if (reason || signal.aborted) return noApproval(reason ?? 'Approval was cancelled. Do not proceed.')
    const action = shownText(scrubSecrets(input.action))
    const detail = shownText(scrubSecrets(input.detail))
    // Without a rule kind, the approval queue always asks the user directly.
    const approved = await gate.ask(ctx, action, detail, signal).catch(() => false)
    const changed = blocked(input)
    if (changed || signal.aborted) return noApproval(changed ?? 'Approval was cancelled. Do not proceed.')
    await ctx.step({ tool: 'approval_ask_approval', label: approved ? 'Approval' : 'Denied', detail: action, ok: true, ...(!approved && { denied: true }) })
    return approved
      ? { content: [{ type: 'text' as const, text: 'Approved. Go ahead.' }] }
      : noApproval("Denied. Don't do it; ask what they'd like instead.")
  }, { searchHint: 'approve confirm permission ask before delete overwrite send buy submit install change settings' })
  return {
    name: 'approval',
    instructions: approvalInstructions(APPROVAL_TOOL),
    server: createSdkMcpServer({ name: 'approval', tools: [ask] }),
    canUseTool: async (name, input) => {
      if (name !== APPROVAL_TOOL) return null
      const reason = blocked(input)
      return reason ? { behavior: 'deny', message: reason } : { behavior: 'allow', updatedInput: input }
    }
  }
}
