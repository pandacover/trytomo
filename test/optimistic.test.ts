import { expect, test } from 'bun:test'
import { costs, replay, totals } from '../scripts/desktop-bench/optimistic/run'
import { scenarios } from '../scripts/desktop-bench/optimistic/scenarios'

for (const platform of ['macos', 'windows'] as const) {
  const cases = scenarios.filter(s => s.platform === platform)
  const scenario = (name: string) => cases.find(s => s.id === platform + '-' + name)!
  const start = ['model', 'look_at_screen', 'model', scenario('unknown').first.kind, 'wait']
  const finish = ['type_text', 'wait', 'look_at_screen', 'model']

  test(platform + ' keeps real batch confirmation separate from local continuation and fresh recovery', async () => {
    for (const policy of ['confirmed', 'optimistic'] as const) {
      const direct = await replay(scenario('confirmed'), policy)
      expect(direct.trace).toEqual([...start, 'verify', ...finish])
      expect(direct).toMatchObject({ continued: false, complete: true, modelCalls: 3, captures: 2 })
    }
    const fresh = await replay(scenario('unknown'), 'confirmed')
    const local = await replay(scenario('unknown'), 'optimistic')
    expect(fresh.trace).toEqual([...start, 'verify', 'look_at_screen', 'model', ...finish])
    expect(local.trace).toEqual([...start, 'verify', 'look_at_screen', ...finish])
    expect(local.proof).toEqual(fresh.proof)
    expect(local.proof?.outcome).toBe('unknown')
    expect(fresh).toMatchObject({ complete: true, modelCalls: 4, extraTurns: 1, simulatedMs: 8820 })
    expect(local).toMatchObject({ complete: true, continued: true, extraTurns: 0 })
    expect(fresh.simulatedMs - local.simulatedMs).toBe(costs.model)
  })

  test(platform + ' scores the receiving field independently of partial evidence and screenshot judgment', async () => {
    for (const policy of ['confirmed', 'optimistic'] as const) {
      const wrong = await replay(scenario('unknown-wrong'), policy)
      expect(wrong.proof).toEqual(scenario('unknown').proof)
      expect(wrong).toMatchObject({
        complete: false, wrongClicks: platform === 'windows' ? 1 : 0, wrongWrites: policy === 'optimistic' ? 1 : 0
      })
      const unclear = await replay(scenario('unknown-unclear'), policy)
      expect(unclear.complete).toBe(policy === 'optimistic')
      const misleading = await replay(scenario('unknown-misleading'), policy)
      expect(misleading).toMatchObject({ complete: false, wrongWrites: 1 })
      const weak = await replay(scenario('weak-confirmed-wrong'), policy)
      expect(weak).toMatchObject({
        proof: { outcome: 'confirmed' }, complete: false, wrongClicks: 1, wrongWrites: 1, continued: false
      })
    }
  })

  test(platform + ' preserves explicit observation, missing check, contradiction, permission and takeover boundaries', async () => {
    for (const policy of ['confirmed', 'optimistic'] as const) {
      const observe = await replay(scenario('observe'), policy)
      const missing = await replay(scenario('missing-check'), policy)
      expect(observe.trace).toEqual([...start, 'look_at_screen', 'model', ...finish])
      expect(observe.proof).toBeUndefined()
      expect(missing.trace).toEqual(observe.trace)
      expect(missing.proof?.reason).toBe('missing_check')
      const mismatch = await replay(scenario('mismatch'), policy)
      expect(mismatch.proof?.outcome).toBe('contradicted')
      expect(mismatch.trace).toEqual([...start, 'verify', 'look_at_screen', 'model'])
      const denied = await replay(scenario('permission'), policy)
      expect(denied.proof).toEqual(scenario('unknown').proof)
      expect(denied.trace).toEqual(mismatch.trace)
      const takeover = await replay(scenario('takeover'), policy)
      expect(takeover.trace).toEqual([...start, 'verify'])
      for (const stopped of [mismatch, denied, takeover])
        expect(stopped).toMatchObject({ complete: false, continued: false, wrongWrites: 0 })
    }
  })

  test(platform + ' treats an inconsistent helper response as invalid even when the frame looks right', async () => {
    const s = scenario('unknown')
    const malformed = await replay({ ...s, proof: { ...s.proof!, verified: true } }, 'optimistic')
    expect(malformed.proof).toMatchObject({ outcome: 'unknown', stage: 'response', detail: 'invalid' })
    expect(malformed.trace).toEqual([...start, 'verify', 'look_at_screen', 'model', ...finish])
    const conflict = await replay({ ...scenario('mismatch'), screen: 'intended' }, 'optimistic')
    expect(conflict.trace).toEqual([...start, 'verify', 'look_at_screen', 'model'])
  })

  test(platform + ' reproduces the published matched totals', async () => {
    const clicks = platform === 'macos' ? 1 : 4
    for (const policy of ['confirmed', 'optimistic'] as const) {
      const rows = await Promise.all(cases.map(s => replay(s, policy)))
      const optimistic = policy === 'optimistic'
      expect(totals(rows)).toEqual({
        attempts: 11, completed: optimistic ? 5 : 4, continued: optimistic ? 4 : 0,
        wrongClicks: clicks, wrongWrites: optimistic ? 3 : 2, protectedWrites: 0, wrongActions: clicks + (optimistic ? 3 : 2),
        calls: optimistic ? 34 : 36, extra: optimistic ? 2 : 4, simulatedMs: optimistic ? 75480 : 78880
      })
    }
  })
}
