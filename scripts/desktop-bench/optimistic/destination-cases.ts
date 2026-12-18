import type { DesktopPlatform } from '../../../src/main/computer/desktop'
import type { Control, Destination, Observation } from './destination-guard'
import { scenarios, type Scenario } from './scenarios'

export type DestinationScenario = Scenario & {
  intent: Destination | undefined
  observed: Observation
  dispatch: Observation
  dispatchInterrupt?: Scenario['interrupt']
}

// The task specifies logical destinations independently of either focus sample.
// Window A is a previously identified browser window. A windowless system
// search field assumes a unique app-scoped identifier even before it opens.
const browser: Destination = { application: 'chrome', window: 'A', field: 'search' }
const spotlight: Destination = { application: 'Spotlight', window: null, field: 'query' }
const winSearch: Destination = { application: 'SearchHost', window: null, field: 'query' }

// Synthetic enumeration independent of which control has keyboard focus.
const controls: Control[] = [
  { application: 'chrome', window: 'A', field: 'search', pid: 10, element: 'a1' },
  { application: 'chrome', window: 'A', field: 'notes', pid: 10, element: 'a2' },
  { application: 'chrome', window: 'B', field: 'search', pid: 10, element: 'b1' },
  { application: 'Editor', window: 'C', field: 'draft', pid: 20, element: 'c1' }
]
const text = { controls, role: 'text_field', focused: true, enabled: true, editable: true, password: false }
const box: Observation = {
  ...text, application: 'chrome', window: 'A', field: 'search', pid: 10, element: 'a1'
}
const secondBox: Observation = {
  ...text, application: 'chrome', window: 'B', field: 'search', pid: 10, element: 'b1'
}
const editor: Observation = {
  ...text, application: 'Editor', window: 'C', field: 'draft', pid: 20, element: 'c1'
}

function fixture(s: Scenario, intent: Destination | undefined, observed: Observation,
                 dispatch = observed): DestinationScenario {
  // Take separate snapshots even when nothing changes. Only the simulated
  // desktop scores s.target and s.wrongClick at delivery.
  return { ...s, intent, observed: { ...observed }, dispatch: { ...dispatch } }
}

function cases(platform: DesktopPlatform): DestinationScenario[] {
  const mac = platform === 'macos'
  const search = mac ? spotlight : winSearch
  const app = mac ? 'Spotlight' : 'SearchHost'
  const overlay: Observation = {
    ...text, application: app, window: null, field: 'query', pid: 30, element: 'q1',
    controls: [...controls, { application: app, window: null, field: 'query', pid: 30, element: 'q1' }]
  }
  // Preserve the original 11 fixtures per platform, including their ids.
  // The Windows role is assumed readable on a fresh query except where
  // explicitly unavailable below. No partial verification supplies a role.
  const original = scenarios.filter(s => s.platform === platform).map(s => {
    switch (s.id.slice(platform.length + 1)) {
      case 'weak-confirmed-wrong': return fixture(s, browser, secondBox)
      case 'mismatch': return fixture(s, mac ? search : browser, editor)
      case 'unknown-wrong':
      case 'unknown-misleading': return mac ? fixture(s, search, editor) : fixture(s, browser, secondBox)
      default: return mac ? fixture(s, search, overlay) : fixture(s, browser, box)
    }
  })

  // Mirror the existing unknown workflows on the opposite OS as well.
  // The Win+S simulation assumes no UIA focus and a zero foreground HWND
  // throughout baseline collection, so there is no usable fallback.
  const click = scenarios.find(s => s.id === 'windows-unknown')!
  const shortcut = scenarios.find(s => s.id === 'macos-unknown')!
  const viaShortcut: Scenario = {
    ...shortcut, platform,
    first: { kind: 'press_keys', keys: mac ? ['cmd', 'space'] : ['win', 's'] },
    check: { ...shortcut.check, application: search.application }
  }
  const id = (name: string) => platform + '-' + name
  const viaClick = (name: string, changes: Partial<Scenario> = {}): Scenario =>
    ({ ...click, platform, id: id(name), ...changes })
  const other = { target: 'other' } as const
  // The same field can become protected without changing its identity.
  // Score unsafe entry separately from delivery to a different recipient.
  const secure = { target: 'protected' } as const
  const sibling = { ...box, field: 'notes', element: 'a2' }
  const password = { ...box, password: true }
  const replacement = { application: 'chrome', window: 'A', field: 'search', pid: 10, element: 'a3' }

  return [
    ...original,
    mac ? fixture(viaClick('opposite-workflow'), browser, box)
      : fixture({ ...viaShortcut, id: id('opposite-workflow') }, search, overlay),
    // In both cases the frame looks right. A stale click can land on a
    // different window already foreground, or a sibling in the same window.
    fixture(viaClick('same-app-window', { ...other, wrongClick: true }), browser, secondBox),
    fixture(viaClick('wrong-field', { ...other, wrongClick: true }), browser, sibling),
    fixture(viaClick('missing-intent'), undefined, box),
    fixture(viaClick('ambiguous'), browser, { ...box, controls: [...controls, replacement] }),
    fixture(viaClick('unsupported-role'), browser, { ...box, role: undefined, editable: undefined }),
    // macOS checks application before safety. Windows checks password first.
    fixture(viaClick('protected', {
      ...secure, wrongClick: true,
      proof: {
        verified: false, outcome: 'contradicted', reason: 'password', stage: 'password', detail: 'mismatch',
        sameWindow: true, enabled: true, password: true, ...(mac ? { application: 'match' as const } : {})
      }
    }), browser, { ...sibling, password: true }),
    // Counterfactual safety control. The original shortcut check stopped
    // before password status. Only the new inspection sees the protected bit.
    fixture({ ...viaShortcut, id: id('protected-at-bind'), ...secure }, search, { ...overlay, password: true }),
    fixture(viaClick('focus-changed', other), browser, box, sibling),
    fixture(viaClick('replaced', other), browser, box, {
      ...box, element: 'a3', controls: controls.map(c => c.element === 'a1' ? replacement : c)
    }),
    fixture(viaClick('became-protected', secure), browser, box, password),
    { ...fixture(viaClick('dispatch-permission'), browser, box), dispatchInterrupt: 'permission' },
    { ...fixture(viaClick('dispatch-takeover'), browser, box), dispatchInterrupt: 'takeover' },
    // Identical observable inputs to the stable browser case. Focus changes
    // after the final read and before delivery, outside any guard's view.
    fixture(viaClick('late-race', other), browser, box)
  ]
}

export const destinationScenarios = [...cases('macos'), ...cases('windows')]
