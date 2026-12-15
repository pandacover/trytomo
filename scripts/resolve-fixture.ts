// Offline only. Accept an existing, authorized observation. Never start a
// platform helper, request access, capture a screen or forward provider errors.
import { decisionReasons, type DecisionReason } from '../src/main/computer/decision'
import { lookupReasons, type DesktopTarget, type PointHit, type UiElement, type WindowInfo } from '../src/main/computer/platform/types'

type Observation = {
  hit: PointHit
  tree: { window: WindowInfo; elements: readonly UiElement[]; truncated?: boolean }
  point: { x: number; y: number }
  reason: DecisionReason
}

const labels = new Set(['Inspector', 'Inspecteur', 'Blade', 'Trim', 'Selection', 'Zoom', 'Timeline', 'Edit page',
  'Media Pool', 'Mixer', 'Effects', 'Play/Pause', 'Médiathèque', 'Mezclador', 'メディアプール', 'エフェクト',
  'Timeline tools', 'Overwrite', 'Target file', 'New content', 'Chronologie', 'Outils'])
const roles = new Set(['Button', 'SplitButton', 'MenuItem', 'RadioButton', 'ToggleButton', 'CheckBox', 'ToolBar', 'Toolbar',
  'Tab', 'TabItem', 'TabGroup',
  'Group', 'Custom', 'Image', 'Pane', 'Slider', 'Row', 'DataItem', 'ListItem', 'Dialog', 'Sheet', 'Window', 'Link', 'Hyperlink', 'TextField', 'Edit'])
const actions = new Set(['invoke', 'select', 'range', 'toggle', 'expand', 'value', 'Press', 'Increment', 'Decrement', 'open', 'other'])
const label = (raw?: string) => raw && labels.has(raw) ? raw : ''
const role = (item: { type: string; name: string }) => ({
  type: roles.has(item.type) ? item.type : 'Unknown', name: label(item.name)
})

export function sanitizeResolve({ hit, point, tree, reason }: Observation) {
  const w = hit.window, b = w.bounds
  if (!w.id || w.id !== tree.window.id || w.process !== tree.window.process ||
      !/^(resolve(\.exe)?|davinci resolve)$/i.test(w.process) || !b || !(b.width > 0 && b.height > 0) ||
      !decisionReasons.includes(reason)) throw Error('Invalid observation')
  const position = (v: number, offset: number, size: number) => {
    if (![v, offset, size].every(Number.isFinite)) throw Error('Invalid bounds')
    return Math.max(0, Math.min(1000, Math.round((v - offset) * 1000 / size)))
  }
  const xy = (p: { x: number; y: number }) => ({
    x: position(p.x, b.x, b.width), y: position(p.y, b.y, b.height)
  })
  const bounds = (item: DesktopTarget | UiElement) => {
    const { x, y } = xy(item)
    const end = xy({ x: item.x + item.width, y: item.y + item.height })
    return { x, y, width: Math.max(0, end.x - x), height: Math.max(0, end.y - y) }
  }
  const ids = new Map<string, string>()
  const alias = (id?: string) => {
    if (!id) return undefined
    if (!ids.has(id)) ids.set(id, 'n' + (ids.size + 1))
    return ids.get(id)!
  }
  const control = hit.control
  const target: DesktopTarget | null = control && {
    ...role(control), ...bounds(control), enabled: control.enabled === true, modal: control.modal === true,
    nativeId: alias(control.nativeId), hitId: control.hitId ? 'hit-1' : undefined,
    panel: label(control.panel), selectedTool: label(control.selectedTool),
    ancestors: control.ancestors?.slice(0, 32).map(role), actions: control.actions?.filter(a => actions.has(a))
  }
  const relevant = tree.elements.filter(e => label(e.name) || e.selected === true || e.checked === true || e.expanded === true ||
    (point.x >= e.x && point.x < e.x + e.width && point.y >= e.y && point.y < e.y + e.height))
  const elements: UiElement[] = relevant.slice(0, 40).map((e, i) => ({
    ...role(e), ...bounds(e), id: i + 1, nativeId: alias(e.nativeId), disabled: e.disabled === true,
    // An explicit false identifies an inactive control. Absence supplies no evidence.
    ...(typeof e.selected === 'boolean' && { selected: e.selected }),
    ...(typeof e.checked === 'boolean' && { checked: e.checked }),
    ...(typeof e.expanded === 'boolean' && { expanded: e.expanded })
  }))
  return {
    reason, point: xy(point), modal: w.modal === true || tree.window.modal === true,
    hitReason: hit.reason && lookupReasons.includes(hit.reason) ? hit.reason : undefined,
    target, elements, truncated: tree.truncated === true || relevant.length > elements.length
  }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(sanitizeResolve(await Bun.stdin.json()), null, 2))
  } catch {
    console.error('No fixture written. Provide a valid Resolve observation from one window.')
    process.exitCode = 1
  }
}
