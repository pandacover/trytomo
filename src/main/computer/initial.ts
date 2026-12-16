import { Effect } from 'effect'
import { scrubSecrets } from '../agent/secrets'
import type { RecentFrames } from './recentFrames'
import type { Control } from './control'
import type { FocusedControl, UiElement, WindowInfo } from './platform/types'
import { formatElements } from './tools'
import { sameContext } from './verification'

const sameTarget = (a: WindowInfo, b: WindowInfo) =>
  !a.modal && !b.modal && a.title === b.title && sameContext(a, b)

// Keep focus identity local. A provider can return the contents of an edit
// control as its accessible name, even when we never request a value.
const identity = (field: FocusedControl | null) =>
  field && { id: field.id, name: field.name, type: field.type, scopeId: field.scopeId }

const sameFocus = (a: FocusedControl | null, b: FocusedControl | null) =>
  a && b ? a.id === b.id && a.scopeId === b.scopeId && a.type === b.type && a.name === b.name : a === b

const publicControl = (e: UiElement) =>
  !e.sensitive && !/password|securetext/i.test(e.type) &&
  !/^(text|statictext|document|webarea)$/i.test(e.type) &&
  !(e.value && e.name.includes(e.value))

// Prefer named controls. A missing or truncated tree may need a visual
// observation of this window. Never fall back from a failed identity check.
export const prepareDesktop = async (control: Control, signal: AbortSignal, allowed: () => boolean,
  matches?: (window: WindowInfo, front: WindowInfo | null) => boolean, frames?: RecentFrames) => {
  const context = async () => {
    const [window, field, front] = await Promise.all([
      Effect.runPromise(control.foreground(), { signal }),
      Effect.runPromise(control.focused(), { signal }),
      // The observed application can be behind Tomo. Remember the actual
      // foreground owner separately to catch focus changes during the read.
      control.canReadForeground ? Effect.runPromise(control.actualForeground(), { signal }) : null
    ])
    return { window, field: identity(field), front }
  }
  const before = await context()
  const w = before.window
  if (!allowed() || (matches && !matches(w, before.front)) || !w.id || !w.screen || w.blocked || w.modal || before.front?.modal) return null
  let protectedTree = false
  const read = async () => {
    const tree = control.controls ? await Effect.runPromise(control.uiTree(120), { signal }).catch(() => null) : null
    if (!tree) return frames && allowed() ? '' : null
    if (!allowed() || !sameTarget(w, tree.window) ||
        tree.elements.some(e => /^(?:alert)?dialog$|^sheet$/i.test(e.type))) return null
    // A label or window title can repeat another field's text. Remove those
    // values before formatting, including before truncation and JSON escaping.
    const values = [...new Set(tree.elements.flatMap(e => e.value ? [e.value] : []))]
      .sort((a, b) => b.length - a.length)
    const safe = (text: string) => values.reduce((s, v) => s.replaceAll(v, '••••'), scrubSecrets(text, 1))
    const controls = tree.elements.filter(publicControl).map(e => ({ ...e, name: safe(e.name), value: undefined }))
    const { lines } = formatElements(controls, () => null, { max: 60 })
    const sensitive = tree.elements.some(e => e.sensitive || /password|securetext/i.test(e.type))
    if (sensitive) {
      protectedTree = true
      frames?.clear()
    }
    if (frames && !protectedTree && (!lines.length || tree.truncated || !controls.some(e => e.name.trim()))) return ''
    if (!lines.length) return null
    return [
      'Initial desktop observation. Active window ' + JSON.stringify(safe(w.title)) + ' in ' + safe(w.process) + '.',
      'Partial ui_elements list. Field values and coordinates are omitted.',
      ...lines
    ].join('\n')
  }
  // Native list IDs are allocated on each read. Compare the public state
  // without those IDs and supply the freshest handles for the first action.
  const semantics = (text: string) => text.replace(/^\d+ /gm, '')
  const initial = await read()
  if (initial == null) return null
  if (frames && !protectedTree) frames.start(w, signal)
  return async () => {
    if (!allowed()) return null
    const current = await read()
    if (current == null || semantics(initial) !== semantics(current)) return null
    const frame = !current && frames ? frames.latest(150) ?? await frames.sample() : undefined
    const now = await context()
    if (!allowed() || !sameTarget(w, now.window) || !sameFocus(before.field, now.field)) return null
    if (before.front && (!now.front || !sameTarget(before.front, now.front))) return null
    if (!current && (!frame || frames?.latest() !== frame)) return null
    return { text: scrubSecrets(current, 1), frame, window: w, field: now.field }
  }
}
