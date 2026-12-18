import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { inProcess } from '../../../src/main/agent/module'
import type { DesktopPlatform, Verification } from '../../../src/main/computer/desktop'
import { computerTools } from '../../../src/main/computer/tools'
import { intent, query, scenarios } from './fixture'
import { additional, original, policies, provider, task, type Case, type Policy } from './recovery-provider'

export async function replay(platform: DesktopPlatform, id: Case, policy: Policy) {
  const { desktop, permissions, controller, trace, probes, score } = provider(platform, id, policy)
  const { signal } = controller
  let proof: Verification | undefined
  const tools = computerTools(desktop, permissions, () => {}, {
    desktop: platform, directory: '', record() {}, async flush() {},
    recordVerification(_id, _index, _check, result) { proof = result }
  })({ signal, sessionId: id, messageId: policy, async step() {}, async attach() {} })
  const server = inProcess(tools)
  const client = new Client({ name: 'offline', version: '1' })
  const [ours, theirs] = InMemoryTransport.createLinkedPair()
  let calls = 0
  async function invoke(name: string, args: Record<string, unknown>) {
    const gate = await tools.canUseTool!(`mcp__computer__${name}`, args, signal, String(++calls))
    if (gate?.behavior !== 'allow') throw new Error(`Denied ${name} in ${id}`)
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }))
    signal.throwIfAborted()
    return result.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n')
  }

  const { point, selector, shortcut } = task(id)
  // Prior Direct only knows app, title and name. It cannot express section.
  const target = policy === 'fallback' || policy === 'combined' ? selector : intent
  const expect = { mode: 'same', application: intent.application, role: 'text_field', editable: true, focused: true, value: '' }
  const start = { kind: 'press_keys', combo: platform === 'windows' ? 'Ctrl+F' : 'Cmd+F', expect }
  const local = !point && (policy === 'local' || policy === 'combined')
  let receipt = ''
  try {
    await server.connect(theirs)
    await client.connect(ours)
    await invoke('look_at_screen', {})
    if (local) {
      receipt = await invoke('computer', {
        actions: [...(shortcut ? [start] : []), { kind: 'fill_field', ...target, text: query }]
      })
    } else {
      if (shortcut) receipt = await invoke('computer', { actions: [start] })
      if (permissions.input && proof?.outcome !== 'contradicted') {
        receipt = await invoke(point ? 'inspect_field_at' : 'inspect_field', { ...target, ...point })
        const inspection = JSON.parse(receipt)
        if (inspection.status === 'ready') receipt = await invoke('write_field', { token: inspection.token, text: query })
      }
    }
  } catch (error) {
    if (!signal.aborted || error !== signal.reason) throw error
  } finally {
    await client.close()
    await server.close()
  }

  const body = receipt.match(/\{[^{\n]*"status"[^}\n]*\}/)?.[0]
  if (!body && !signal.aborted && permissions.input && proof?.outcome !== 'contradicted')
    throw new Error(`No field receipt from ${platform} ${id} ${policy}: ${receipt}`)
  const { status, method, evidence } = body ? JSON.parse(body) : { status: 'stopped' }
  const available = [...scenarios.available, ...additional.available].some(s => s === id)
  const outcome = score()
  const decisions = calls + Number(!signal.aborted)
  return {
    id, platform, policy, status, method, evidence, proof: proof?.outcome, ...outcome,
    available, falseStop: available && !outcome.deliveries,
    verified: status === 'written' && outcome.completed, falseSuccess: status === 'written' && !outcome.completed,
    decisions, extra: Math.max(0, decisions - 3), requests: trace.length, trace, probes
  }
}

type Result = Awaited<ReturnType<typeof replay>>

export function totals(rows: Result[]) {
  const sum = (pick: (row: Result) => number | boolean) => rows.reduce((n, row) => n + Number(pick(row)), 0)
  return {
    attempts: rows.length, available: sum(r => r.available),
    completed: sum(r => r.completed), verified: sum(r => r.verified), falseStops: sum(r => r.falseStop),
    unintended: sum(r => r.unintended), wrong: sum(r => r.wrong), overwrites: sum(r => r.overwrites),
    falseSuccess: sum(r => r.falseSuccess), uncertain: sum(r => r.status === 'uncertain'),
    changed: sum(r => r.evidence === 'changed'), unchanged: sum(r => r.evidence === 'unchanged'),
    decisions: sum(r => r.decisions), extra: sum(r => r.extra), requests: sum(r => r.requests)
  }
}

export const suites = { original, additional: [...additional.available, ...additional.blocked] }
if (import.meta.main) {
  const started = performance.now()
  for (const platform of ['windows', 'macos'] as const) {
    for (const [name, cases] of Object.entries(suites)) {
      const summaries = []
      for (const policy of policies) {
        const rows = []
        for (const id of cases) rows.push(await replay(platform, id, policy))
        if (process.argv.includes('--details')) console.table(rows.map(({ trace, probes, ...row }) => row))
        summaries.push({ platform, name, policy, ...totals(rows) })
      }
      console.table(summaries)
    }
  }
  console.log(`Offline harness elapsed time: ${(performance.now() - started).toFixed(1)} ms`)
}
