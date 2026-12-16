import { afterEach, expect, test } from 'bun:test'
import { Effect } from 'effect'
import { guardedBrowser } from '../src/main/agent/browserApproval'
import { startObservation } from '../src/main/agent/initialObservation'
import { setSecretVault } from '../src/main/agent/secrets'
import { BrowserError, type BrowserApi } from '../src/main/services/Browser'
import type { Verdict } from '../src/shared/rules'
import { connectTools } from './toolKit'

const secret = 'private-echo'
afterEach(() => setSecretVault(null))

async function fixture(monitor = false) {
  const state = {
    permission: 'allow' as Verdict, correction: null as string | null, intervention: new AbortController(),
    captures: 0, prompts: 0, discards: 0, releases: 0, inputs: 0, probes: 0, forgotten: 0,
    validate: async () => true
  }
  const snapshot = {
    url: 'https://example.test/' + secret, title: 'Draft ' + secret, observation: 'abc',
    elements: '[eabc-1] textbox "Subject ' + secret + '"', text: 'Echo ' + secret,
    scroll: { y: 0, height: 400, viewport: 400 }
  }
  const api: Partial<BrowserApi> = {
    initialSnapshot: async by => {
      expect(by).toEqual({ sessionId: 's1', messageId: 'm1' })
      state.captures++
      return { snapshot, valid: () => state.validate(), discard: () => { state.discards++ } }
    },
    pageSignals: monitor ? async () => {
      state.probes++
      return { initiallyBusy: false, busy: false, dialog: false, focus: false, targets: [] }
    } : undefined,
    forgetObservation: () => { state.forgotten++ },
    status: () => Effect.void,
    release: () => Effect.sync(() => { state.releases++ }),
    type: (_ref, _text, _submit, guards) => Effect.gen(function* () {
      const reason = guards?.beforeInput?.()
      if (reason) return yield* Effect.fail(new BrowserError({ message: reason }))
      state.inputs++
      return snapshot
    })
  }
  const tools = await connectTools(guardedBrowser(api as BrowserApi, {
    gate: {
      decide: tool => tool.endsWith('__snapshot')
        ? { rule: 'browser.read', verdict: state.permission, title: '', detail: '' }
        : { rule: 'browser.act', verdict: 'ask', title: '', detail: '' },
      ask: async () => { state.prompts++; return true }
    },
    interrupted: () => state.correction, intervention: () => state.intervention.signal, allowsSubmission: () => false
  }))
  const observe = () => startObservation({
    source: 'browser', prepare: tools.module.initialObservation!
  }, new AbortController().signal).take()
  return { ...tools, state, observe }
}

for (const verdict of ['ask', 'block'] as const) {
  test('startup skips browser reads without prompting when access is ' + verdict, async () => {
    await using t = await fixture()
    t.state.permission = verdict
    expect(await t.observe()).toBeUndefined()
    expect(t.state).toMatchObject({ prompts: 0, captures: 0 })
    expect(t.steps).toHaveLength(0)
  })
}

for (const change of ['block', 'ask', 'steering', 'takeover', 'stale', 'exception'] as const) {
  test('browser startup discards a pending observation on ' + change, async () => {
    await using t = await fixture()
    t.state.validate = async () => {
      if (change === 'exception') throw Error(secret)
      if (change === 'block' || change === 'ask') t.state.permission = change
      if (change === 'steering') t.state.correction = 'Stop.'
      if (change === 'takeover') {
        t.state.intervention.abort()
        t.state.intervention = new AbortController()
      }
      return change !== 'stale'
    }
    expect(await t.observe()).toBeUndefined()
    await t.module.end!()
    expect(t.state).toMatchObject({ captures: 1, discards: 1, prompts: 0, releases: 0, inputs: 0 })
    expect(t.steps).toHaveLength(0)
  })
}

test('a quiet browser read masks saved values and neither grants nor consumes input permission', async () => {
  await using t = await fixture()
  setSecretVault({ get: () => secret, values: () => [secret], used: () => {} })
  const args = { ref: 'eabc-1', text: 'Example' }
  const decision = await t.module.canUseTool!('mcp__browser__type', args, new AbortController().signal)
  expect(decision?.behavior).toBe('allow')
  const observation = await t.observe()
  expect(observation).toContain('[eabc-1] textbox "Subject')
  expect(observation).not.toContain(secret)
  expect(t.steps).toHaveLength(0)
  expect((await t.call('type', args)).isError).toBe(false)
  expect((await t.call('type', args)).isError).toBe(true)
  await t.module.end!()
  expect(t.state).toMatchObject({ prompts: 1, inputs: 1, releases: 1, discards: 0 })
  expect(JSON.stringify(t.steps)).not.toContain(secret)
})

for (const change of ['steer', 'permission', 'none'] as const)
  test('pending browser input stays bound to its observation across planning: ' + change, async () => {
    await using t = await fixture(true)
    expect(await t.observe()).toContain('[eabc-1]')
    if (change === 'steer') {
      // The runtime may already have consumed the correction and reset its
      // signal before the model returns its old plan.
      t.state.intervention.abort()
      t.state.intervention = new AbortController()
    }
    if (change === 'permission') t.state.permission = 'block'
    await Bun.sleep(110)
    t.module.activity!({ kind: 'tool', name: 'mcp__browser__type' })
    expect(t.state.probes).toBe(change === 'none' ? 1 : 0)
    expect(t.state.forgotten).toBe(change === 'none' ? 0 : 1)
    t.state.permission = 'allow'
    const args = { ref: 'eabc-1', text: 'Example' }
    const decision = await t.module.canUseTool!('mcp__browser__type', args, new AbortController().signal)
    expect(decision?.behavior).toBe('allow')
    expect((await t.call('type', args)).isError).toBe(change !== 'none')
    expect(t.state.inputs).toBe(change === 'none' ? 1 : 0)
    await Bun.sleep(90)
    expect(t.state.probes).toBe(change === 'none' ? 1 : 0)
    await t.module.end!()
  })
