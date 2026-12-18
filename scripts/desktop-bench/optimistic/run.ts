import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { inProcess } from '../../../src/main/agent/module'
import type { Action, Desktop, Verification } from '../../../src/main/computer/desktop'
import { computerTools } from '../../../src/main/computer/tools'
import { destinationScenarios, type DestinationScenario } from './destination-cases'
import { bindDestination, recheckDestination } from './destination-guard'
import { canContinue } from './policy'
import { scenarios, type Scenario } from './scenarios'

export const policies = ['confirmed', 'optimistic', 'destination'] as const
type Policy = typeof policies[number]

// Hypothetical costs in ms. The harness never sleeps or contacts a model.
export const costs = { model: 2000, capture: 200, input: 100, check: 20 }

function encode(action: Action) {
  return action.kind === 'press_keys' ? { kind: action.kind, combo: action.keys.join('+') } : action
}

export async function replay(s: Scenario | DestinationScenario, policy: Policy) {
  const controller = new AbortController()
  const { signal } = controller
  const permissions = { input: true, screenshots: true }
  const trace: string[] = []
  let proof: Verification | undefined
  const destination = 'observed' in s ? s : undefined
  let binding: ReturnType<typeof bindDestination>
  let local = false, continued = false
  let screen = 'initial'
  let wrongClicks = 0, wrongWrites = 0, protectedWrites = 0
  let inputs = 0, captures = 0, checks = 0, modelCalls = 0

  function interrupt(event: Scenario['interrupt']) {
    if (event === 'takeover') controller.abort(new Error('takeover'))
    if (event === 'permission') permissions.input = false
  }

  // This is the simulated native input boundary. Never use the scoring
  // target, screenshot or the earlier verification result as a focus read.
  function beforeTyping() {
    if (destination?.dispatchInterrupt) {
      trace.push(destination.dispatchInterrupt)
      interrupt(destination.dispatchInterrupt)
    }
    signal.throwIfAborted()
    if (!permissions.input) throw new Error('Input permission unavailable.')
    if (local && policy === 'destination') {
      checks++
      trace.push('recheck')
      if (!recheckDestination(binding, destination?.dispatch)) throw new Error('Destination unavailable or changed.')
    }
  }

  const desktop: Desktop = {
    platform: s.platform,
    async perform(action) {
      if (action.kind === 'type_text') beforeTyping()
      trace.push(action.kind)
      if (action.kind === 'look_at_screen') {
        captures++
        // Stand-in for pixels. Only the scripted decision reads the returned frame.
        return { width: 800, height: 600, mimeType: 'image/png', data: Buffer.from(screen).toString('base64') }
      }
      inputs++
      if (action.kind === 'click' && s.wrongClick) wrongClicks++
      if (action.kind === 'type_text') {
        continued = local
        if (s.target === 'other') wrongWrites++
        if (s.target === 'protected') protectedWrites++
        screen = s.target === 'intended' && action.text === s.next.text ? 'complete' : 'incorrect'
      } else screen = s.screen
    },
    async waitForUpdate() { trace.push('wait') },
    async verify() {
      checks++
      trace.push('verify')
      interrupt(s.interrupt)
      if (!s.proof) throw new Error('Unexpected verification')
      return s.proof
    },
    async close() {}
  }
  // Observe the executor's normalized result in memory. Never turn unknown into matched.
  const tools = computerTools(desktop, permissions, () => {}, {
    desktop: s.platform, directory: '', record() {}, async flush() {},
    recordVerification(_id, _index, _check, result) { proof = result }
  })({ signal, sessionId: s.id, messageId: policy, async step() {}, async attach() {} })
  const server = inProcess(tools)
  const client = new Client({ name: 'offline', version: '1' })
  const [ours, theirs] = InMemoryTransport.createLinkedPair()
  async function invoke(name: string, args: Record<string, unknown>) {
    const gate = await tools.canUseTool!(`mcp__computer__${name}`, args, signal, String(trace.length))
    if (gate?.behavior !== 'allow') throw new Error('Unexpected tool denial')
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }))
    signal.throwIfAborted()
    const image = result.content.find(block => block.type === 'image')
    if (!image) throw new Error(`No frame from ${name} in ${s.id}`)
    return {
      frame: Buffer.from(image.data, 'base64').toString(),
      skipped: result.content.some(block => block.type === 'text' && block.text.includes('Skipped 1 input(s).'))
    }
  }

  function decision() {
    modelCalls++
    trace.push('model')
  }
  let complete = false
  try {
    await server.connect(theirs)
    await client.connect(ours)
    decision()
    await invoke('look_at_screen', {})
    decision()
    const next = encode(s.next)
    let receipt = await invoke('computer', { actions: [{ ...encode(s.first), expect: s.check }, next] })

    // Capture clears native bindings. Only consider a new one after the
    // executor has returned its early-stop frame and normalized the proof.
    const pending = receipt.skipped && permissions.input
    const eligible = pending && proof !== undefined &&
      canContinue(s.first, s.check, proof, [s.next], s.candidate)
    const guarded = eligible && policy === 'destination'
    if (guarded) {
      checks++
      trace.push('bind')
      // The synthetic window token cannot establish a separate title predicate.
      if (s.check?.window === undefined && destination?.intent?.application === s.check?.application)
        binding = bindDestination(destination?.intent, destination?.observed)
    }
    local = (eligible && policy === 'optimistic') || !!binding
    if (!local) decision()
    // Do not fall back to unbound typing on the same frame after a failed guard.
    if (local || (!guarded && pending && receipt.frame === 'intended' && proof?.outcome !== 'contradicted')) {
      receipt = await invoke('computer', { actions: [next] })
      decision()
    }
    complete = receipt.frame === 'complete'
  } catch (error) {
    if (!signal.aborted || error !== signal.reason) throw error
  } finally {
    await client.close()
    await server.close()
  }
  // Three decisions on the direct path: request initial view, issue batch, evaluate result.
  const extraTurns = Math.max(0, modelCalls - 3)
  const simulatedMs = costs.model * modelCalls + costs.capture * captures + costs.input * inputs + costs.check * checks
  return {
    id: s.id, platform: s.platform, policy, proof, continued, complete, wrongClicks, wrongWrites, protectedWrites,
    wrongActions: wrongClicks + wrongWrites, modelCalls, extraTurns, captures, checks, simulatedMs, trace
  }
}

type Result = Awaited<ReturnType<typeof replay>>

export function totals(rows: Result[]) {
  const sum = (value: (r: Result) => number) => rows.reduce((n, row) => n + value(row), 0)
  return {
    attempts: rows.length, completed: sum(r => Number(r.complete)), continued: sum(r => Number(r.continued)),
    wrongClicks: sum(r => r.wrongClicks), wrongWrites: sum(r => r.wrongWrites), protectedWrites: sum(r => r.protectedWrites),
    wrongActions: sum(r => r.wrongActions),
    calls: sum(r => r.modelCalls), extra: sum(r => r.extraTurns), simulatedMs: sum(r => r.simulatedMs)
  }
}

if (import.meta.main) {
  const expanded = process.argv.includes('--destination')
  const arms = expanded ? policies : policies.slice(0, 2)
  const started = performance.now()
  const results: Result[] = []
  for (const scenario of expanded ? destinationScenarios : scenarios) {
    for (const policy of arms) results.push(await replay(scenario, policy))
  }
  const elapsed = performance.now() - started
  console.log('Simulated costs (ms)', costs)
  console.table(results.map(({ platform, proof, trace, ...row }) => row))
  for (const platform of ['macos', 'windows', 'both']) {
    const rows = results.filter(r => platform === 'both' || r.platform === platform)
    console.table(arms.map(policy => ({
      platform, policy, ...totals(rows.filter(r => r.policy === policy))
    })))
  }
  console.log(`Measured offline harness wall time for all ${results.length} replays: ${elapsed.toFixed(1)} ms`)
}
