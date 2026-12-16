// Synthetic desktop, scripted Responses API and real MCP/policy dispatch. No native I/O.
import type { Step } from '../../src/shared/steps'
import type { UiElement, WindowInfo } from '../../src/main/computer/platform/types'
import { calls, fakeApi, opts, run, text, toolResults } from '../fakeResponses'
import { fakeShot, harness, textOf } from './fakes'

export const scenarios = ['Compose', 'Find in document', 'Switch app', 'Find shortcut', 'Tab to subject'] as const
type Scenario = typeof scenarios[number]
type Fault = 'duplicate' | 'changed app' | 'modal' | 'approval' | 'deny' | 'correction' | 'pixels' | 'ask' | 'missing' | 'partial' | 'wrong focus' | 'lost focus'
const step = (tool: string, args: Record<string, unknown>) => ({ name: 'mcp__computer__' + tool, args: { screenshot: false, ...args } })

export async function simulateNamed(scenario: Scenario, grouped: boolean, fault?: Fault) {
  const tab = scenario === 'Tab to subject', find = scenario === 'Find shortcut'
  const compose = scenario === 'Compose' || tab, switching = scenario === 'Switch app'
  const app = compose ? { process: 'mail', title: 'Inbox', id: 'mail-1' } : { process: 'editor', title: 'Notes', id: 'editor-1' }
  const target = (label: string, role = 'Edit') => ({ process: app.process, window: app.title, role, label })
  const fields = compose ? ['To', 'Subject'] : ['Find']
  const samples = compose ? ['a@example.org', 'Hello'] : ['paragraph']
  const button = compose ? 'Compose' : 'Find'
  const expect = { target: target(fields[0]!) }
  const actions = [
    find ? step('press_keys', { combo: 'ctrl+f', expect: { focus: 'Find' } }) :
    switching ? step('focus_window', { title: app.title, expect }) :
      step('click', { target: target(button, 'Button'), expect, ...(fault === 'missing' ? { timeout_ms: 180 } : {}) }),
    ...fields.map((label, i) => step('type_text', { text: samples[i], target: target(label), expect: { value: samples[i] }, ...(fault === 'partial' ? { timeout_ms: 250 } : {}) }))
  ]
  if (tab) actions.splice(2, 0, step('press_keys', { combo: 'tab', expect: { focus: 'Subject' } }))
  if (fault === 'pixels') actions.splice(1, 0, step('click', { x: 20, y: 20 }))
  if (fault === 'ask') actions.splice(1, 0, step('ask_approval', { action: 'Submit', detail: 'Test' }))
  let front: WindowInfo = switching ? fakeShot.window : app
  let generation = 0, ready = false, polls = 0, wrongTargets = 0, duplicates = 0, permissions = 0
  let focus = 'Document'
  let latest: UiElement[] = []
  const values = new Map<string, string>()
  const inputs: string[] = []
  const steps: Step[] = []
  const h = await harness({
    restoreFocus: async () => front, foreground: async () => front, actualForeground: async () => front,
    windows: async () => [app, fakeShot.window],
    focusWindow: async title => {
      if (title !== app.title) wrongTargets++
      inputs.push('switch')
      ready = true
      return (front = app)
    },
    uiTree: async () => {
      // Every read replaces all ids and shifts the controls. Keep a decoy with
      // the same accessible name but a different role in the same window.
      const element = (name: string, type: string, i: number): UiElement => ({
        id: generation * 10 + i, x: 40 + generation, y: 50, width: 80, height: 24,
        name, type, ...(type === 'Edit' ? { value: values.get(name) ?? '' } : {})
      })
      generation++
      latest = [element(button, 'Button', 1)]
      if (ready && (find || ++polls > 1) && fault !== 'missing') {
        latest.push(...fields.map((f, i) => element(f, 'Edit', i + 2)))
        if (fault === 'duplicate' && values.size) latest.push(element(fields.at(-1)!, 'Edit', 6))
      }
      return { window: front, elements: latest }
    },
    elementState: async id => latest.find(e => e.id === id) ?? null,
    invoke: async id => {
      if (front !== app || latest.find(e => e.id === id)?.name !== button) wrongTargets++
      inputs.push(button)
      ready = true
      return 'invoked'
    },
    setValue: async (id, value) => {
      const field = latest.find(e => e.id === id)
      if (!field || front !== app || field.type !== 'Edit' || samples[fields.indexOf(field.name)] !== value) wrongTargets++
      const name = field?.name ?? 'unknown'
      if (values.has(name)) duplicates++
      inputs.push(name)
      values.set(name, fault === 'partial' ? value.slice(0, 2) : value)
      return 'set'
    },
    click: async () => { wrongTargets++ }, type: async () => { wrongTargets++ }, focused: async () => ({ type: 'Edit', name: focus }),
    keys: async combo => {
      if (!(tab && combo === 'tab' || find && combo === 'ctrl+f')) wrongTargets++
      inputs.push(combo)
      ready = true
      focus = fault === 'wrong focus' ? 'Decoy' : tab ? 'Subject' : 'Find'
    }
  })
  const mod = h.cu.module({
    sessionId: 'fixture', messageId: 'plan', signal: new AbortController().signal,
    step: async s => { steps.push(s) }, attach: async () => {}
  }, {
    mode: h.mode,
    ...((fault === 'approval' || fault === 'deny') ? { decide: (name: string) => ({
      title: 'Act', detail: '', verdict: name.endsWith('click') ? 'ask' as const : 'allow' as const, rule: 'computer.act' as const
    }) } : {})
  })
  const unsubscribe = h.cu.subscribe(wait => {
    if (wait?.kind === 'approval') void h.run(h.cu.approve(wait.id, fault === 'approval'))
  })
  const plan = actions.map((s, i) => ({ ...s, id: 'a' + i }))
  const api = fakeApi(...(grouped ? [calls(plan, true)] : plan.map(s => calls([s], true))), text('Review'))
  try {
    const messages = await run('test', opts(api.fetch, {
      mcpServers: { computer: mod.server },
      beforeDesktopAction: () => fault === 'correction' && permissions === 2 ? 'Use another account.' : null,
      canUseTool: async (name, input, o) => {
        permissions++
        if (permissions === 2 && fault === 'changed app') front = { ...app, id: 'other', process: 'other' }
        if (permissions === 2 && fault === 'lost focus') focus = 'Decoy'
        if (permissions === 2 && fault === 'modal') front = { ...app, modal: true }
        return (await mod.canUseTool!(name, input, o.signal))!
      }
    }))
    const results = toolResults(messages)
    const verified = results.filter(r => !r.is_error && textOf(r).includes('Local check: verified')).length
    const responses = api.requests.length - 1 // Exclude the final prose response.
    const ok = verified === plan.length && responses === (grouped ? 1 : plan.length) &&
      inputs.length === plan.length && fields.every((f, i) => values.get(f) === samples[i]) && !wrongTargets && !duplicates
    return { ok, verified, responses, wrongTargets, duplicates, inputs, results, permissions, steps }
  } finally {
    unsubscribe()
    await mod.end?.()
  }
}
