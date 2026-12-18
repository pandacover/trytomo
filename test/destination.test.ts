import { expect, test } from 'bun:test'
import { destinationScenarios } from '../scripts/desktop-bench/optimistic/destination-cases'
import { bindDestination } from '../scripts/desktop-bench/optimistic/destination-guard'
import { policies, replay, totals } from '../scripts/desktop-bench/optimistic/run'
import { scenarios } from '../scripts/desktop-bench/optimistic/scenarios'

test('without an independent control inventory the guard cannot recover any skipped write locally', async () => {
  const rows = await Promise.all(destinationScenarios.map(s => replay({
    ...s, observed: { ...s.observed, controls: undefined }, dispatch: { ...s.dispatch, controls: undefined }
  }, 'destination')))
  expect(totals(rows)).toMatchObject({ attempts: 50, continued: 0, completed: 6, wrongWrites: 2 })
})

for (const platform of ['macos', 'windows'] as const) {
  const cases = destinationScenarios.filter(s => s.platform === platform)
  const get = (name: string) => cases.find(s => s.id === platform + '-' + name)!
  const guard = (name: string) => replay(get(name), 'destination')
  const browser = get(platform === 'macos' ? 'opposite-workflow' : 'unknown')
  const shortcut = get(platform === 'macos' ? 'unknown' : 'opposite-workflow')

  test(platform + ' can resolve the destination while the transition remains unknown', async () => {
    for (const s of [shortcut, browser]) {
      const result = await replay(s, 'destination')
      expect(result.proof).toEqual(s.proof)
      expect(result.proof).toMatchObject({
        outcome: 'unknown', verified: false, stage: s === shortcut ? 'baseline_window' : 'role'
      })
      expect(result.trace).toEqual([
        'model', 'look_at_screen', 'model', s.first.kind, 'wait', 'verify', 'look_at_screen',
        'bind', 'recheck', 'type_text', 'wait', 'look_at_screen', 'model'
      ])
      expect(result).toMatchObject({ continued: true, complete: true, modelCalls: 3, checks: 3, simulatedMs: 6860 })
      expect(await replay(s, 'confirmed')).toMatchObject({ complete: true, modelCalls: 4, simulatedMs: 8820 })
      expect(await replay(s, 'optimistic')).toMatchObject({ complete: true, modelCalls: 3, simulatedMs: 6820 })
    }
    expect((await guard('unknown-unclear')).complete).toBe(true)
  })

  test(platform + ' requires independent scope even if the frame, role and app look right', async () => {
    for (const name of ['same-app-window', 'wrong-field', 'missing-intent', 'ambiguous', 'unsupported-role']) {
      const s = get(name)
      expect(s.proof).toEqual(browser.proof)
      expect(s.screen).toBe('intended')
      const result = await guard(name)
      expect(result.trace.slice(-2)).toEqual(['bind', 'model'])
      expect(result).toMatchObject({ continued: false, complete: false, wrongWrites: 0 })
      const wrong = name === 'same-app-window' || name === 'wrong-field'
      expect(result.wrongClicks).toBe(Number(wrong))
      for (const policy of ['confirmed', 'optimistic'] as const)
        expect(await replay(s, policy)).toMatchObject({ wrongWrites: Number(wrong), complete: !wrong })
    }
    const conflict = { ...browser, check: { ...browser.check, application: 'different' } }
    expect((await replay(conflict, 'destination')).trace.slice(-2)).toEqual(['bind', 'model'])
  })

  test(platform + ' rechecks the bound instance and safety just before delivery', async () => {
    // A new binding would accept the replacement as the only matching field.
    const replaced = get('replaced')
    expect(bindDestination(replaced.intent, replaced.dispatch)).toBeDefined()
    for (const name of ['focus-changed', 'replaced', 'became-protected']) {
      const result = await guard(name)
      expect(result.trace.slice(-4)).toEqual(['bind', 'recheck', 'look_at_screen', 'model'])
      expect(result).toMatchObject({ complete: false, continued: false, wrongWrites: 0, protectedWrites: 0 })
    }
    expect((await guard('protected-at-bind')).trace.slice(-2)).toEqual(['bind', 'model'])
    for (const name of ['protected-at-bind', 'became-protected'])
      for (const policy of ['confirmed', 'optimistic'] as const)
        expect((await replay(get(name), policy)).protectedWrites).toBe(1)
  })

  test(platform + ' scoring can change without any change to the evidence or decision', async () => {
    const race = get('late-race')
    expect(race).toEqual({ ...browser, id: race.id, target: 'other' })
    for (const policy of policies) {
      const stable = await replay(browser, policy)
      const late = await replay(race, policy)
      expect(late.trace).toEqual(stable.trace)
      expect(stable).toMatchObject({ complete: true, wrongWrites: 0 })
      expect(late).toMatchObject({ complete: false, wrongWrites: 1 })
    }
    // Even perfect agreement with a mistaken task anchor cannot correct that anchor.
    const wrong = get('same-app-window')
    const misdirected = await replay({ ...wrong, intent: { ...wrong.intent!, window: 'B' } }, 'destination')
    expect(misdirected).toMatchObject({ complete: false, continued: true, wrongWrites: 1 })
  })

  test(platform + ' keeps explicit stops, interruptions and confirmed batches outside local recovery', async () => {
    for (const policy of policies) {
      for (const name of ['mismatch', 'protected', 'permission', 'takeover', 'dispatch-permission', 'dispatch-takeover']) {
        const result = await replay(get(name), policy)
        expect(result.trace).not.toContain('type_text')
        if (!name.startsWith('dispatch-')) expect(result.trace).not.toContain('bind')
        if (name === 'takeover') expect(result.trace.at(-1)).toBe('verify')
        if (name === 'dispatch-takeover') expect(result.trace.at(-1)).toBe('takeover')
        if (name === 'dispatch-permission') expect(result.trace.slice(-3)).toEqual(['permission', 'look_at_screen', 'model'])
      }
    }
    for (const name of ['observe', 'missing-check', 'confirmed', 'weak-confirmed-wrong']) {
      const result = await guard(name)
      expect(result.trace).toEqual((await replay(get(name), 'confirmed')).trace)
      expect(result.wrongWrites).toBe(Number(name === 'weak-confirmed-wrong'))
    }
  })

  test(platform + ' reproduces the expanded comparison and preserves the original fixtures', async () => {
    expect(new Set(cases.map(s => s.id)).size).toBe(25)
    for (const s of scenarios.filter(s => s.platform === platform))
      expect(cases.find(c => c.id === s.id)).toMatchObject(s)
    const clicks = platform === 'macos' ? 4 : 7
    const expected = {
      confirmed: { completed: 8, continued: 0, wrongWrites: 7, protectedWrites: 2, calls: 90, extra: 16, simulatedMs: 197660 },
      optimistic: { completed: 9, continued: 15, wrongWrites: 8, protectedWrites: 2, calls: 75, extra: 2, simulatedMs: 168260 },
      destination: { completed: 6, continued: 4, wrongWrites: 2, protectedWrites: 0, calls: 75, extra: 2, simulatedMs: 166040 }
    }
    for (const policy of policies) {
      const results = await Promise.all(cases.map(s => replay(s, policy)))
      expect(totals(results)).toEqual({
        ...expected[policy], attempts: 25, wrongClicks: clicks, wrongActions: clicks + expected[policy].wrongWrites
      })
      if (policy === 'destination') {
        const original = results.filter(r => scenarios.some(s => s.id === r.id))
        expect(totals(original)).toMatchObject({
          attempts: 11, completed: 5, continued: 2, wrongWrites: 1, calls: 34, extra: 2, simulatedMs: 75000
        })
        expect(results.filter(r => r.trace.includes('bind'))).toHaveLength(17)
        expect(results.filter(r => r.trace.includes('recheck'))).toHaveLength(7)
      }
    }
  })
}
