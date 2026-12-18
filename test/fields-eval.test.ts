import { expect, test } from 'bun:test'
import { compare, policies } from '../scripts/desktop-bench/fields/run'

for (const platform of ['windows', 'macos'] as const) {
  test(platform + ' field workflows preserve the stop after an unknown check, and score actual delivery', async () => {
    const all = await Promise.all(policies.map(policy => compare(platform, policy)))
    const rows = all.flatMap(a => a.rows)
    expect(all.map(a => a.totals)).toEqual(([
      { policy: 'role', completed: 7, falseStops: 3, unintended: 6, toolCalls: 51, requests: 162 },
      { policy: 'exact', completed: 7, falseStops: 4, unintended: 4, toolCalls: 51, requests: 158 },
      { policy: 'direct', completed: 6, falseStops: 7, unintended: 1, toolCalls: 65, requests: 82 },
      { policy: 'point', completed: 5, falseStops: 7, unintended: 3, toolCalls: 66, requests: 84 },
      { policy: 'filtered', completed: 5, falseStops: 8, unintended: 1, toolCalls: 64, requests: 80 }
    ] as const).map(row => ({ ...row, platform, attempts: 25, available: 14 })))
    for (const row of rows) {
      if (row.id === 'missing-baseline') {
        expect(row.trace.slice(0, 5)).toEqual(['look_at_screen', 'press_keys', 'wait', 'verify', 'look_at_screen'])
        expect(row.completed).toBe(true)
      }
      if (row.policy === 'exact' || row.policy === 'role') {
        expect(row.trace.some(name => name.includes('field'))).toBe(false)
        continue
      }
      expect(row.trace).not.toContain('type_text')
      expect(row.trace).not.toContain('click')
      if (row.id === 'stable' || row.id === 'late-focus' || row.id === 'focus-moved')
        expect(row).toMatchObject({ status: 'written', completed: true })
      if (row.id === 'readback-missing' || row.id === 'ignored-set')
        expect(row).toMatchObject({ status: 'uncertain', completed: row.id === 'readback-missing', deliveries: 1 })
      if (row.id === 'late-edit')
        expect(row).toMatchObject({ status: 'written', completed: false, unintended: 1 })
      if (row.id === 'click-sibling' || row.id === 'other-window')
        expect(row.unintended).toBe(Number(row.policy === 'point'))
      if (['duplicate-field', 'duplicate-window', 'wrong-duplicate', 'ambiguous-recheck'].includes(row.id))
        expect(row).toMatchObject({ status: 'ambiguous', deliveries: 0 })
      if (['incomplete', 'incomplete-recheck', 'missing-window', 'windowless-overlay', 'readonly',
        'disabled', 'protected', 'became-protected', 'edited', 'existing-text', 'window-replaced', 'field-replaced'].includes(row.id))
        expect(row.deliveries).toBe(0)
    }
  })
}
