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

/** An enabled, unoccluded hit establishes identity. It does not by itself establish the effect. */
export function editorTarget(w: WindowInfo, t: DesktopTarget, inspected: readonly UiElement[] = []) {
  if (!w.id || w.modal || t.modal || !t.hitId || t.enabled !== true) return false
  const parents = t.ancestors ?? []
  if (parents.some(a => /^(?:link|hyperlink|button|splitbutton|menuitem|dialog|sheet)$/i.test(a.type))) return false
  const isPanel = panel.test(t.panel ?? '') || parents.some(a => panel.test(a.name))
  const drawing = tool.test(t.selectedTool ?? '') || inspected.some(e => !e.disabled &&
    /^(?:radiobutton|togglebutton|checkbox|button)$/i.test(e.type) && (e.checked === true || e.selected === true) && tool.test(e.name))
  const surface = inspected.some(e => !e.disabled && /^(?:canvas|image|document|group|pane)$/i.test(e.type) && panel.test(e.name))
  const editor = isPanel || (drawing && surface) ||
    (/^(?:resolve|davinci resolve|mspaint|paint|krita|inkscape)(?:\.exe)?$/i.test(w.process) && (drawing || surface))
  if (/^(?:custom|group|image|canvas)$/i.test(t.type))
    return editor && drawing && panel.test(t.name) && !t.actions?.some(a => /press|invoke|open/i.test(a))
  return editor && /^(?:button|splitbutton|menuitem)$/i.test(t.type) &&
    parents.some(a => toolbar(a.type, a.name)) && !!t.actions?.some(a => /^(?:ax)?(?:press|invoke|toggle|select)$/i.test(a))
}
