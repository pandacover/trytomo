import type { Action, DesktopPlatform, Expectation, Verification } from '../../../src/main/computer/desktop'

export type Scenario = {
  id: string
  platform: DesktopPlatform
  first: Extract<Action, { kind: 'press_keys' | 'click' }>
  check?: Expectation
  next: Extract<Action, { kind: 'type_text' }>
  proof?: Verification
  candidate?: { query: string }
  // Ground truth for scoring. Neither is available to the decision maker.
  wrongClick?: boolean
  target: 'intended' | 'other' | 'protected'
  // What a fresh decision can infer from the first post-input frame.
  screen: 'intended' | 'other' | 'unclear'
  interrupt?: 'permission' | 'takeover'
}

const click: Scenario['first'] = { kind: 'click', x: 80, y: 40, button: 'left', count: 1 }
const query = 'Calculator'
const safety = { enabled: true, password: false, hasKeyboardFocus: true }
const matched: Verification = { verified: true, outcome: 'confirmed', reason: 'matched', role: 'match', ...safety }

function cases(platform: DesktopPlatform): Scenario[] {
  const mac = platform === 'macos'
  const base: Omit<Scenario, 'id'> = {
    platform,
    first: mac ? { kind: 'press_keys', keys: ['cmd', 'space'] } : click,
    check: {
      mode: mac ? 'transition' : 'same', application: mac ? 'Spotlight' : 'chrome',
      role: 'text_field', focused: true, editable: true
    },
    next: { kind: 'type_text', text: query },
    candidate: { query },
    target: 'intended',
    screen: 'intended'
  }
  // Mirror where each native helper stops. The Mac fallback fails before
  // application and safety checks. Windows hasn't checked editability yet.
  const identity = mac ? { transitioned: true } : { sameWindow: true }
  const unknown: Verification = mac ? {
    verified: false, outcome: 'unknown', reason: 'unavailable',
    stage: 'baseline_window', detail: 'missing', baselineStage: 'focused_element', baselineDetail: 'missing'
  } : {
    verified: false, outcome: 'unknown', reason: 'unavailable',
    stage: 'role', detail: 'unsupported', ...identity, ...safety, application: 'match'
  }
  const mismatch: Verification = {
    verified: false, outcome: 'contradicted', reason: 'application_mismatch',
    stage: 'application', detail: 'mismatch', ...identity, ...(mac ? {} : safety), application: 'mismatch'
  }
  // A missed shortcut can leave another field focused. A stale screenshot
  // can send the click to another browser window already active before input.
  const other = { target: 'other', screen: 'other', wrongClick: !mac } as const
  return [
    { ...base, id: platform + '-confirmed', proof: { ...matched, ...identity, application: 'match', editable: true } },
    { ...base, id: platform + '-unknown', proof: unknown },
    { ...base, id: platform + '-unknown-wrong', proof: unknown, ...other },
    { ...base, id: platform + '-unknown-unclear', proof: unknown, screen: 'unclear' },
    { ...base, id: platform + '-unknown-misleading', proof: unknown, ...other, screen: 'intended' },
    {
      ...base, id: platform + '-weak-confirmed-wrong', ...other, wrongClick: true,
      first: click, check: { mode: 'same', role: 'text_field' }, proof: { ...matched, sameWindow: true }
    },
    { ...base, id: platform + '-mismatch', proof: mismatch, ...other },
    { ...base, id: platform + '-observe', check: { mode: 'observe' } },
    { ...base, id: platform + '-missing-check', check: undefined },
    { ...base, id: platform + '-permission', proof: unknown, interrupt: 'permission' },
    { ...base, id: platform + '-takeover', proof: unknown, interrupt: 'takeover' }
  ]
}

export const scenarios: Scenario[] = [...cases('macos'), ...cases('windows')]
