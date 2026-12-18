import type { DesktopPlatform } from '../../../src/main/computer/desktop'
import { offlineSession } from '../offline'
import { fixture, intent, query, scenarios, type Scenario } from './fixture'

export const policies = ['role', 'exact', 'direct', 'point', 'filtered'] as const
type Policy = typeof policies[number]

export async function replay(platform: DesktopPlatform, id: Scenario, policy: Policy) {
  const { desktop, trace, score } = fixture(platform, id)
  const { application, name, window, expected_value } = intent
  const check = { mode: 'same', application, role: 'text_field', focused: true, editable: true, value: expected_value }
  const type = { kind: 'type_text', text: query }
  let status = 'stopped'
  const run = offlineSession(desktop, id, policy)
  const { calls: toolCalls } = await run(async invoke => {
    await invoke('look_at_screen')
    if (id === 'missing-baseline') {
      const combo = platform === 'macos' ? 'Cmd+F' : 'Ctrl+F'
      const previous = await invoke('computer', { actions: [{ kind: 'press_keys', combo, expect: check }, type] })
      if (!previous.stopped || !previous.first.includes('Verification unknown') || !previous.first.includes('Skipped 1'))
        throw new Error('Missing baseline must end the previous batch.')
      // A fresh decision follows the early-stop frame. Neither arm uses
      // the skipped input as evidence that the transition succeeded.
    }
    const point = { x: 90, y: 40 }
    if (policy !== 'role' && policy !== 'exact') {
      const read = policy === 'direct'
        ? await invoke('inspect_field', intent)
        : await invoke('inspect_field_at', { ...point, ...(policy === 'filtered' ? intent : { expected_value }) })
      const inspection = JSON.parse(read.first)
      status = inspection.status
      if (status === 'ready') {
        const write = await invoke('write_field', { token: inspection.token, text: query })
        status = JSON.parse(write.first).status
      }
    } else {
      const expect = policy === 'exact' ? { ...check, window, focus: name } : check
      const receipt = await invoke('computer', { actions: [{ kind: 'click', ...point, expect }, type] })
      status = receipt.stopped ? 'stopped' : 'sent'
    }
  })

  const available = scenarios.available.some(s => s === id)
  const falseStop = available && !score.deliveries
  return { id, platform, policy, status, ...score, available, falseStop, toolCalls, requests: trace.length, trace }
}

export async function compare(platform: DesktopPlatform, policy: Policy) {
  const rows = []
  for (const id of [...scenarios.available, ...scenarios.blocked])
    rows.push(await replay(platform, id, policy))
  const totals = {
    platform, policy, attempts: rows.length, available: rows.filter(r => r.available).length,
    completed: rows.filter(r => r.completed).length, falseStops: rows.filter(r => r.falseStop).length,
    unintended: rows.reduce((n, r) => n + r.unintended, 0),
    toolCalls: rows.reduce((n, r) => n + r.toolCalls, 0),
    requests: rows.reduce((n, r) => n + r.requests, 0)
  }
  return { rows, totals }
}

if (import.meta.main) {
  const summaries = []
  for (const platform of ['windows', 'macos'] as const) {
    for (const policy of policies) {
      const { rows, totals } = await compare(platform, policy)
      console.table(rows.map(({ trace, ...row }) => row))
      summaries.push(totals)
    }
  }
  console.table(summaries)
}
