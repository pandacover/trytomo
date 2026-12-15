import { lookupReasons, type DesktopTarget, type UiElement, type WindowInfo } from './platform/types'

export const decisionReasons = [...lookupReasons, 'routine', 'approval_required', 'access_denied',
  'approval_denied', 'stopped', 'uncertain_delivery', 'repeat_blocked'] as const
export type DecisionReason = typeof decisionReasons[number]
export type Decision = {
  reason: DecisionReason
  platform: 'windows' | 'macos' | 'linux'
  outcome: 'allowed' | 'approved' | 'blocked' | 'uncertain'
  inspections: 0 | 1
  elapsedMs: number
}

export const editorCommand = /^(undo|redo|stroke|background|transparent|#[\da-f]{6}|more tools|inspector|blade|trim|deshacer|rehacer|annuler|rétablir|inspecteur|recortar|cuchilla|rückgängig|wiederholen|元に戻す|やり直す)$/i
export const historyShortcut = /^(?:ctrl|control|cmd|command|meta)\+(?:shift\+)?[zy]$/i
const panel = /^(?:drawing canvas|drawing tools|whiteboard|editor|timeline|edit page|timeline tools|video editor|linea de tiempo|línea de tiempo|chronologie|zeichenfläche|タイムライン)$/i
const tool = /^(?:pen|pencil|brush|marker|rectangle|ellipse|line|arrow|blade|trim|selection|select|lasso)(?:\s+—.*)?$/i

const toolbar = (type: string, name: string) => /^(?:toolbar|palette|colorwell)$/i.test(type) ||
  (/^(?:group|pane|menu)$/i.test(type) && /^(?:edit|editing tools|drawing tools|stroke|palette|colors?|timeline tools|barra de herramientas|outils)$/i.test(name))

// Only controls which contributed evidence are rechecked after hover. In
// particular, changing status text elsewhere in the app cannot veto a click.
const selected = (e: UiElement) => !e.disabled && /^(?:radiobutton|togglebutton|checkbox|button)$/i.test(e.type) &&
  (e.checked === true || e.selected === true) && tool.test(e.name)
const workspace = (e: UiElement) => !e.disabled && /^(?:canvas|image|document|group|pane)$/i.test(e.type) && panel.test(e.name)
export function editorEvidence(w: WindowInfo, t: DesktopTarget, tree: readonly UiElement[]) {
  const tools = tree.filter(selected)
  // A single selected tool can be sufficient when the hit already identifies
  // the editing panel. Avoid binding delivery to unrelated workspaces.
  const context = tools.length === 1 ? tools : []
  if (!editorTarget(w, t, context)) {
    const surfaces = tree.filter(workspace)
    if (surfaces.length === 1) context.push(surfaces[0]!)
  }
  return context.every(e => e.nativeId) ? context : []
}

/** An enabled, unoccluded hit establishes identity. It does not by itself establish the effect. */
export function editorTarget(w: WindowInfo, t: DesktopTarget, inspected: readonly UiElement[] = []) {
  if (!w.id || w.modal || t.modal || !t.hitId || t.enabled !== true) return false
  const parents = t.ancestors ?? []
  if (parents.some(a => /^(?:link|hyperlink|button|splitbutton|menuitem|dialog|sheet)$/i.test(a.type))) return false
  // The Windows provider verifies the inline palette, shape panel and editor
  // together. A generic dialog or a color label alone cannot establish this.
  const row = parents[0]
  if (t.panel === 'Selected shape actions' && row?.type === 'Palette' && /^(Background|Stroke)$/.test(row.name))
    return t.type === 'Button' && /^(#[\da-f]{6}|transparent)$/i.test(t.name) && t.actions?.includes('invoke') === true
  const isPanel = panel.test(t.panel ?? '') || parents.some(a => panel.test(a.name))
  const drawing = tool.test(t.selectedTool ?? '') || inspected.filter(selected).length === 1
  const surface = inspected.some(workspace)
  const editor = isPanel || (drawing && surface) ||
    (/^(?:resolve|davinci resolve|mspaint|paint|krita|inkscape)(?:\.exe)?$/i.test(w.process) && (drawing || surface))
  if (/^(?:custom|group|image|canvas)$/i.test(t.type))
    return editor && drawing && panel.test(t.name) && !t.actions?.some(a => /press|invoke|open/i.test(a))
  if (!editor || !parents.some(a => toolbar(a.type, a.name))) return false
  if (/^radiobutton$/i.test(t.type)) return !!t.actions?.some(a => /^(?:select|press)$/i.test(a))
  if (/^checkbox$/i.test(t.type)) return !!t.actions?.some(a => /^(?:toggle|press)$/i.test(a))
  return /^(?:button|splitbutton|menuitem)$/i.test(t.type) && !!t.actions?.some(a => /^(?:ax)?(?:press|invoke|toggle|select)$/i.test(a))
}
