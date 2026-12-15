import { canvasPattern, pickerPattern, swatchPattern } from './platform/editorPatterns'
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

const historyButton = /^(undo|redo|deshacer|rehacer|annuler|rétablir|rückgängig|wiederholen|元に戻す|やり直す)$/i
export const editorCommand = new RegExp(historyButton.source + '|^(stroke|background|transparent|#[0-9a-f]{6}|more tools|inspector|blade|trim|inspecteur|recortar|cuchilla)$', 'i')
export const historyShortcut = /^(?:ctrl|control|cmd|command|meta)\+(?:(?:shift\+)?z|y)$/i

// Detect every candidate above so unsupported chords still go through dispatch.
// Windows maps cmd to Ctrl and meta to Win. Linux maps both to Super.
export function isHistoryShortcut(platform: Decision['platform'], chord: string): boolean {
  if (!historyShortcut.test(chord)) return false
  if (platform === 'macos') return /^(cmd|command|meta)\+(shift\+)?z$/i.test(chord)
  return /^(ctrl|control)\+/i.test(chord) || (platform === 'windows' && /^(cmd|command)\+/i.test(chord))
}

const panel = /^(?:drawing canvas|drawing tools|whiteboard|editor|timeline|edit page|timeline tools|video editor|linea de tiempo|línea de tiempo|chronologie|zeichenfläche|タイムライン)$/i
const stylePanel = /^(?:selected )?(?:shape|object|drawing|text|layer) (?:actions|properties|styles?|tools)$/i
const tool = /^(?:pen|pencil|brush|marker|rectangle|ellipse|line|arrow|blade|trim|selection|select|lasso)(?:\s+—.*)?$/i

const toolbar = (type: string, name: string) => /^(?:toolbar|palette|colorwell)$/i.test(type) ||
  (/^(?:group|pane|menu)$/i.test(type) && /^(?:edit|editing tools|drawing tools|stroke|palette|colors?|timeline tools|barra de herramientas|outils)$/i.test(name))

export const tabRole = /^(tab|tabitem)$/i

// Selection is a property of a native role or action. A generic press
// on a toolbar button needs a corroborating control state from the tree.
export function selectionHit(t: DesktopTarget) {
  const actions = t.actions
  if (!actions?.length || !/^(button|togglebutton|splitbutton|menuitem|tab|tabitem)$/i.test(t.type)) return false
  if (tabRole.test(t.type) || /^togglebutton$/i.test(t.type))
    return actions.every(a => /^(select|toggle|press|invoke)$/i.test(a))
  return actions.every(a => /^(select|toggle|expand|showmenu)$/i.test(a))
}

// A point can be safe to use without a semantic control. A native hit token
// binds the pixel to the verified owner and geometry through hover. Never use
// an absent action list or a failed lookup as evidence of a passive surface.
export function passivePoint(t: DesktopTarget) {
  return !!t.hitId && t.pointOnly === true && t.enabled === true && t.modal === false &&
    t.actions?.length === 0 && !/^(?:.*button|menuitem|link|hyperlink|checkbox|switch|tab|tabitem|dialog|sheet|password)$/i.test(t.type) &&
    !t.ancestors?.some(a => /^(?:.*button|menuitem|link|hyperlink|checkbox|switch|tab|tabitem|dialog|sheet|inlinepalette)$/i.test(a.type))
}

export function inspectedButton(t: DesktopTarget, tree: readonly UiElement[], clearContext = false) {
  if (!t.nativeId || !/^(button|togglebutton|splitbutton|menuitem|tab|tabitem)$/i.test(t.type)) return false
  const matches = tree.filter(e => e.nativeId === t.nativeId)
  const item = matches[0]
  if (!item || matches.length !== 1 || item.disabled || item.name !== t.name || item.type !== t.type ||
      item.x !== t.x || item.y !== t.y || item.width !== t.width || item.height !== t.height) return false
  // Expand-only hits went through selectionHit. If expansion and a primary
  // press coexist, menu state cannot tell us what the primary press will do.
  if (!t.actions?.length || !t.actions.every(a => /^(invoke|press|toggle|select)$/i.test(a))) return false
  // Some providers report just the primary action on a split button.
  if (!/^splitbutton$/i.test(t.type) && (item.checked != null || item.selected != null || item.expanded != null)) return true
  // Local playback and shuffle commands often lack toggle state. Use the actual accessible
  // name from the matching control, never a model-provided description.
  if (clearContext && /^(button|menuitem|splitbutton)$/i.test(t.type) &&
      /^(shuffle(?: photos| tracks| songs)?|play|pause|play\/pause|resume playback|stop playback|preview( sequence)?|reproducir|pausar|lecture|lire|wiedergabe|再生|一時停止|播放|暂停)$/i.test(item.name) &&
      t.actions.every(a => /^(press|invoke)$/i.test(a))) return true
  // Identity verifies which control will receive the press, not its effect.
  return false
}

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
  // Only the native verifier can report an inline palette. A color row
  // must also be inside an editing panel in the same document. Neither a
  // matching window title nor a selected tool elsewhere establishes that.
  if (parents[0]?.type === 'InlinePalette') {
    const picker = parents[0].name
    const doc = parents.findIndex(a => a.type === 'Document')
    const swatch = swatchPattern.test(t.name) && t.actions?.length === 1 && /^(?:invoke|press)$/i.test(t.actions[0]!)
    const trigger = t.name === picker && t.actions?.includes('expand') && t.actions.every(a => /^(invoke|expand)$/.test(a))
    return t.modal === false && !!t.nativeId && t.type === 'Button' && !!(swatch || trigger) &&
      pickerPattern.test(picker) && doc > 1 &&
      parents.slice(1, doc).some(a => /^(?:group|pane|toolbar)$/i.test(a.type) && (panel.test(a.name) || stylePanel.test(a.name)))
  }
  // A native hit that already rules out overlays and activation does not
  // need a second control to prove the user can select a point on it.
  if (t.modal === false && t.nativeId) {
    // Web editors can expose a group of commands without a native toolbar.
    // Only rely on it inside the native resolver's verified document wrapper.
    if (t.documentMount && t.type === 'Button' && historyButton.test(t.name) &&
        parents[0]?.type === 'Group' && parents[0].name && parents.some(a => a.type === 'Document') &&
        t.actions?.length === 1 && /^(invoke|press)$/i.test(t.actions[0]!)) return true
    if (/^(custom|image|group|canvas|pane|text|statictext)$/i.test(t.type) && t.actions?.length === 0) return true
    if (t.type === 'Canvas' && canvasPattern.test(t.name) && parents.some(a => a.type === 'Document') &&
        t.actions?.length === 1 && /^(invoke|press)$/i.test(t.actions[0]!)) return true
  }
  const editingPanel = (name: string) => panel.test(name) || (swatchPattern.test(t.name) && stylePanel.test(name))
  const isPanel = editingPanel(t.panel ?? '') || parents.some(a =>
    /^(?:group|pane|toolbar|document|splitgroup|scrollarea|tabgroup)$/i.test(a.type) && editingPanel(a.name))
  const drawing = tool.test(t.selectedTool ?? '') || inspected.filter(selected).length === 1
  const surface = inspected.some(workspace)
  const editor = isPanel || (drawing && surface)
  // A canvas with verified fallback text has no separate tool to inspect.
  if (t.type === 'Canvas' && canvasPattern.test(t.name))
    return !!t.nativeId && t.actions?.length === 0
  if (/^(?:custom|group|image|canvas)$/i.test(t.type))
    return editor && drawing && panel.test(t.name) && !t.actions?.some(a => /press|invoke|open/i.test(a))
  if (!editor || !parents.some(a => toolbar(a.type, a.name))) return false
  if (!t.actions?.length) return false
  if (/^radiobutton$/i.test(t.type)) return t.actions.every(a => /^(?:select|press)$/i.test(a))
  if (/^checkbox$/i.test(t.type)) return t.actions.every(a => /^(?:toggle|press)$/i.test(a))
  return /^(?:button|splitbutton|menuitem)$/i.test(t.type) && t.actions.every(a => /^(?:ax)?(?:press|invoke|toggle|select)$/i.test(a))
}
