import { expect, test } from 'bun:test'
import { compare } from '../scripts/desktop-bench/fields/run'
import { replay, suites, totals } from '../scripts/desktop-bench/fields/recovery'
import { policies, provider, task, type Case, type Policy } from '../scripts/desktop-bench/fields/recovery-provider'
import { query } from '../scripts/desktop-bench/fields/fixture'
import { createComputerTask } from '../src/main/computer/run'
import { call, fakeApi, text } from './fakeResponses'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-recovery-')

for (const platform of ['windows', 'macos'] as const) {
  test(platform + ' resumed tasks retain field identity, fallback, local execution, readback and concurrent edit checks', async () => {
    for (const id of ['incomplete-recheck', 'walk-failed', 'unknown-keyboard', 'unknown-delayed', 'during-check',
      'duplicate-field', 'field-replaced', 'readback-lost', 'post-write-edit'] as const) {
      const { desktop, permissions, controller, score, trace } = provider(platform, id, 'combined')
      const { shortcut, selector } = task(id)
      const work = createComputerTask('Use the search field.')
      const api = fakeApi(call('mcp__task__ask_user', { question: 'Which field?' }),
        call('mcp__computer__computer', { actions: [
          ...(shortcut ? [{ kind: 'press_keys', combo: platform === 'windows' ? 'Ctrl+F' : 'Cmd+F',
            expect: { application: 'Editor', focus: 'Find' } }] : []),
          { kind: 'fill_field', ...selector, text: query }
        ] }), text('Review the result.'))
      const request = {
        signal: controller.signal, permissions, open: async () => desktop, checkTarget: (d: unknown) => d === desktop,
        sessionsDir: tempDir(), auth: { kind: 'apiKey' as const, key: 'fixture' }, fetch: api.fetch
      }
      const { question } = await work.start(request)
      work.answer(question!, 'Find.')
      const { progress } = await work.resume(request)
      const blocked = ['during-check', 'duplicate-field', 'field-replaced'].includes(id)
      expect(score()).toMatchObject({ completed: !blocked && id !== 'post-write-edit', deliveries: blocked ? 0 : 1, unintended: 0 })
      if (shortcut) expect(progress[0]?.outcome).toBe('unknown')
      if (id === 'post-write-edit') expect(progress.at(-1)).toMatchObject({ outcome: 'uncertain', evidence: 'changed' })
      else if (!blocked) expect(progress.at(-1)?.outcome).toBe(id === 'readback-lost' ? 'uncertain' : 'written')
      expect(api.requests).toHaveLength(3)
      expect(trace[0]).toBe('look_at_screen')
      expect(JSON.stringify(work.snapshot)).not.toMatch(/Café|Project A|token/)
    }
  })

  test(platform + ' field recovery matches frozen Direct before changing one capability at a time', async () => {
    const frozen = await compare(platform, 'direct')
    const cases = [...suites.original, ...suites.additional]
    expect(new Set(cases).size).toBe(57)
    const results = new Map<Policy, Awaited<ReturnType<typeof replay>>[]>()
    for (const policy of policies) {
      const rows = await Promise.all(cases.map(id => replay(platform, id, policy)))
      expect(rows.every(r => r.deliveries <= 1 && !r.trace.includes('type_text') && !r.trace.includes('click'))).toBe(true)
      results.set(policy, rows)
    }
    const row = (id: Case, policy: Policy = 'combined') => results.get(policy)!.find(r => r.id === id)!
    for (const { id, status, trace, completed, available, deliveries, unintended, falseStop } of frozen.rows)
      expect(row(id, 'direct')).toMatchObject({ status, trace, completed, available, deliveries, unintended, falseStop })

    for (const id of ['incomplete-recheck', 'ambiguous-recheck'] as const) {
      expect(row(id, 'direct').deliveries).toBe(0)
      expect(row(id, 'identity').verified).toBe(true)
      expect(row(id).probes.filter(p => p === 'search')).toHaveLength(1)
    }
    for (const id of ['section', 'walk-failed', 'keyboard', 'hit-missing', 'unknown-section', 'unknown-keyboard'] as const) {
      expect(row(id, 'direct').deliveries).toBe(0)
      expect(row(id, 'fallback').verified).toBe(true)
      expect(row(id).verified).toBe(true)
    }
    for (const id of ['incomplete-duplicate', 'section-duplicate', 'incomplete-lookalike', 'hit-conflict',
      'hit-missing-unfocused', 'keyboard-focus-moved', 'keyboard-readonly', 'document-ancestor', 'renamed-section',
      'unknown-other-window', 'unknown-duplicate', 'unknown-protected', 'unknown-edited'] as const)
      expect(row(id).deliveries).toBe(0)
    expect(row('missing-baseline', 'direct').decisions).toBe(5)
    expect(row('missing-baseline', 'local')).toMatchObject({
      proof: 'unknown', decisions: 3, verified: true,
      trace: ['look_at_screen', 'press_keys', 'wait', 'verify', 'inspect_field', 'write_field', 'look_at_screen']
    })
    for (const id of ['unknown-permission', 'unknown-takeover', 'contradiction'] as const)
      expect(row(id).trace).not.toContain('inspect_field')
    expect(row('unknown-takeover').trace.at(-1)).toBe('verify')
    for (const id of ['readback-missing', 'setter-error-applied', 'delayed', 'unknown-delayed'] as const) {
      expect(row(id, 'direct')).toMatchObject({ status: 'uncertain', completed: true })
      expect(row(id, 'recovery')).toMatchObject({ status: 'written', completed: true })
    }
    expect(row('readback-lost')).toMatchObject({ status: 'uncertain', evidence: undefined, completed: true })
    expect(row('ignored-set')).toMatchObject({ status: 'uncertain', evidence: 'unchanged', completed: false })
    expect(row('post-write-edit')).toMatchObject({ status: 'uncertain', evidence: 'changed', completed: false })
    expect(row('during-check', 'direct').overwrites).toBe(1)
    expect(row('during-check', 'lastRead').deliveries).toBe(0)
    expect(row('late-edit')).toMatchObject({ overwrites: 1, falseSuccess: true })
    expect(row('opaque-reuse')).toMatchObject({ wrong: 1, falseSuccess: true })
    expect(row('keyboard-late-focus')).toMatchObject({ method: 'keyboard', wrong: 1, status: 'uncertain' })
    // The scoring oracle can see a different recipient even with exactly
    // the same observed evidence and provider calls.
    for (const id of ['late-edit', 'opaque-reuse'] as const) {
      expect(row(id).probes).toEqual(row('stable').probes)
      expect(row(id).trace).toEqual(row('stable').trace)
    }
    expect(totals(suites.original.map(id => row(id)))).toMatchObject({
      completed: 8, verified: 8, falseStops: 5, unintended: 1, overwrites: 1, uncertain: 1, decisions: 75
    })
    expect(totals(suites.additional.map(id => row(id)))).toMatchObject({
      completed: 10, verified: 9, falseStops: 6, unintended: 2, overwrites: 0, uncertain: 3, decisions: 96
    })
  })
}
