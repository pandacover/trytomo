import { createHash } from 'node:crypto'
import { Effect } from 'effect'
import { sameControl } from './paths'
import { isConsequential, normalizeLabel as clean } from './actionRisk'
import { scrubSecrets } from '../agent/secrets'
import { editorCommand, editorEvidence, editorTarget, historyShortcut, inspectedButton, isHistoryShortcut, passivePoint, selectionHit, tabRole, type Decision, type DecisionReason } from './decision'
import { DesktopInputError, lookupReasons, type DesktopTarget, type FocusedControl, type KeyCheck, type Platform, type ScreenRect, type UiElement, type WindowInfo } from './platform/types'

export type Approval = (title: string, detail: string) => Effect.Effect<boolean>
export type Input =
  | { kind: 'invoke'; id: number; expected?: UiElement }
  | { kind: 'click'; x: number; y: number; button: string; count: number; modifiers: readonly string[] }
  | { kind: 'keys'; combo: string }
  | { kind: 'entry'; id?: number; text: string; expected?: UiElement }

const EXPIRES_MS = 60_000
const UNVERIFIED = 'Could not verify the action and its destination. Pause and ask the user to do this step. Do not try another input method.'
const CHANGED = 'The action, target or contents changed, or approval expired. Nothing was submitted. Pause for the user.'
const REPEAT = 'This action was already requested or may have completed. Do not retry it. Ask the user to check the outcome.'
const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
const rect = (r: ScreenRect) => [r.x, r.y, r.width, r.height]
const windowKey = (w: WindowInfo) => [w.process, w.id, w.title, w.bounds && rect(w.bounds), w.screen && rect(w.screen)]
const sameWindow = (a: WindowInfo, b: WindowInfo) =>
  !b.blocked && JSON.stringify(windowKey(a)) === JSON.stringify(windowKey(b))
const contains = (r: ScreenRect, x: number, y: number) => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height

const field = (c: FocusedControl | UiElement) => /^(edit|textfield|textarea|combobox|document|textbox|searchfield)$/i.test(c.type)
const localEntry = (c: FocusedControl | UiElement, w: WindowInfo) => field(c) &&
  (/^(search|find|filter)(\b|$)/i.test(c.name) || (/^(notepad(\.exe)?|textedit)$/i.test(w.process) && /^(document|textarea)$/i.test(c.type)))
const button = (e: { type: string }) => /^(button|togglebutton|splitbutton|menuitem|link|hyperlink)$/i.test(e.type)
// Familiar navigation does not need an inspection of surrounding form fields.
const navigation = /^(back|forward|home|refresh|reload|search|find|find next|find previous|filter|compose|new (draft|message|email|tab|window)|zoom (in|out)|show more|show less|expand|collapse|help|settings|preferences|menu|cancel)$/i
const sensitivePanel = (t: DesktopTarget) => {
  const parents = t.ancestors ?? []
  // All three adapters verify this structure and matching document bounds
  // before setting documentMount. The passive workspace can be named after
  // every control on the page, including actions unrelated to the hit.
  const doc = t.documentMount ? parents.findIndex(a => a.type === 'Document') : -1
  const wrapper = parents[doc - 1]
  const workspace = doc >= 2 && wrapper?.type === 'Group' && !wrapper.name && parents[doc - 2]?.type === 'Group'
    ? parents[doc - 2] : undefined
  const risky = (name: string, summary: boolean) =>
    /^(account|payment|checkout|security|permissions|purchase|billing)$/i.test(clean(name)) ||
    (!summary && isConsequential(name))
  // Some providers also copy the first named group into panel. Check each
  // local ancestor independently, even if it shares the workspace's name.
  if (t.panel && risky(t.panel, t.panel === workspace?.name)) return true
  return parents.some(a => a.name && !/^(window|document|webarea)$/i.test(a.type) && risky(a.name, a === workspace))
}
const complete = (s: string) => s.trim() && !/(?:…|\.\.\.)$/.test(s) && !/[\u202a-\u202e\u2066-\u2069]/.test(s) && scrubSecrets(s) === s

// A key sequence must not prepare one target and then activate a different one.
export const activationKey = (combo: string) => {
  const raw = combo.toLowerCase().trim().replace(/\s*\+\s*/g, '+')
  const compact = raw.replace(/\s/g, '')
  // Raw X keysyms can encode a guarded chord under a second spelling.
  const alias = /^(?:(?:control|super|meta|alt|shift)_[lr]|(?:0x|u)[0-9a-f]+|undo|redo)$/
  if (compact.split('+').some(k => alias.test(k)) || raw.split(/[+\s]+/).some(k => alias.test(k))) return 'ambiguous'
  if (historyShortcut.test(raw)) return raw
  // Some native parsers treat spaces as chord boundaries, others discard
  // them. Check both interpretations before allowing unguarded navigation.
  const guarded = (chord: string) => {
    const parts = chord.split('+')
    return parts.some(k => /^(enter|return|kp_enter|space(bar)?|del(ete)?|backspace|bksp)$/.test(k)) ||
      (parts.some(k => /^(ctrl|control|cmd|command|meta|super|win|windows)$/.test(k)) &&
        parts.some(k => k === 'z' || k === 'y')) ||
      (parts.some(k => /^(alt|option|opt)$/.test(k)) && parts.includes('s')) ||
      (parts.includes('shift') && parts.includes('d'))
  }
  if (raw !== compact && raw.split(/\s+/).some(guarded)) return 'ambiguous'
  if (!guarded(compact)) return null
  if (raw !== compact || !/^(?:(?:ctrl|control|cmd|command|meta|shift|alt|option|super|win)\+)*(?:enter|return|kp_enter|space(bar)?|del(ete)?|backspace|bksp|s|d)$/.test(raw))
    return 'ambiguous'
  return compact
}

const labels = {
  account: /^(from|sender|account|from account|sending account|pay from|signed in as)$/i,
  destination: /^(to|recipient(s)?|send to|payee|pay to|to account|destination|merchant|audience|channel)$/i,
  file: /^(file path|target file|target path)$/i,
  amount: /^(amount|total|payment amount|transfer amount|order total)$/i,
  body: /^(message|body|message body|email body|content|post|comment|compose message)$/i,
  replacement: /^(new content|replacement content)$/i,
  extra: /^(subject|cc|bcc|attachments?|currency|fee|memo|note|reference|description|date|time|item|quantity)$/i
}

// An unfamiliar button in a message, payment or overwrite form might be
// the submit control. Never infer approval from the absence of a known verb.
const sensitiveForm = (elements: readonly UiElement[]) => elements.some(e => {
  if (e.sensitive || e.type === 'Password') return true
  if (!field(e) && !button(e) && !/^(text|statictext|popupbutton|spinner)$/i.test(e.type)) return false
  const label = clean(e.name).split(':', 1)[0]!.replace(/(?:\s*\*|\s*\(required\))$/i, '').trim()
  return [labels.destination, labels.file, labels.amount, labels.body, labels.replacement].some(re => re.test(label)) ||
    /^(payee name|amount \([a-z]{3}\)|e-?mail address|message text)$/i.test(label) ||
    /^(password|passcode|card number|security code|bank account|one.time code|verification code)$/i.test(label) ||
    /^(recipient(?: e-?mail(?: address)?)?|ontvanger|destinataire|destinatario|empfänger|宛先|收件人|수신자|получатель|المستلم)$/iu.test(label)
})

// Accessibility ids are list-local. Only the retained target id is stable across
// reads. Never put a control list, a grant or raw field values into a step.
const form = (elements: readonly UiElement[], submit: UiElement) => {
  const values = new Map<string, string>()
  const fields: string[] = []
  for (const e of elements) {
    if (e === submit) continue
    const inline = /^(text|statictext)$/i.test(e.type) ? /^(.*?):\s*(.+)$/.exec(e.name) : null
    const name = (inline?.[1] ?? e.name).trim().replace(/:$/, '')
    const role = Object.entries(labels).find(([, re]) => re.test(name))?.[0]
    if (!role) {
      // Don't guess whether an unlabelled draft or another input belongs to this form.
      if (field(e) && !/^search\b/i.test(name)) throw Error()
      continue
    }
    if (e.value != null && !field(e) && !/^(popupbutton|statictext|text|spinner)$/i.test(e.type)) throw Error()
    const value = e.value ?? inline?.[2]
    if (value == null && /^(text|statictext)$/i.test(e.type)) continue // standalone field label
    if (role === 'extra' && value === '') continue
    const key = role === 'extra' ? name.toLowerCase() : role
    if (!value || !complete(value) || e.valueTruncated || e.name.length >= 120 || values.has(key)) throw Error()
    values.set(key, value)
    fields.push(name + '  ' + JSON.stringify(value))
  }
  const verb = clean(submit.name)
  if (/^(delete|overwrite|replace)( file)?$/i.test(verb)) {
    if (!values.has('file') || values.has('destination') || values.has('body') || values.has('amount')) throw Error()
    if (!/^delete/i.test(verb) && !values.has('replacement')) throw Error()
  } else {
    if (!values.has('account') || !values.has('destination') || values.has('file') || values.has('replacement')) throw Error()
    const payment = /\b(pay|transfer|buy|purchase|checkout|order|donate)\b/i.test(verb)
    const message = /\b(send|post|publish|share|submit)\b/i.test(verb)
    if (payment === message || !values.has(payment ? 'amount' : 'body')) throw Error()
  }
  return { fields, effect: digest([verb, [...values].sort()]) }
}

const INSPECTION_MS = 750
const reasons: Record<DecisionReason, string> = {
  routine: 'Routine action.',
  ambiguous: UNVERIFIED,
  approval_required: 'An exact approval is required. The destination or content could not be verified. Pause for the user.',
  access_denied: 'Screen or control access is unavailable. Pause for the user.',
  approval_denied: 'Approval denied or expired. Do not retry. Pause for the user.',
  stopped: 'The request was interrupted. Do not retry.',
  stale_hit: 'The control is no longer available. Check the screen again.',
  target_changed: CHANGED,
  missing_identity: 'The control has no stable identity. Pause for the user.',
  provider_failed: 'The accessibility provider did not respond reliably. Pause for the user.',
  budget_exhausted: 'The lookup reached its limit. Pause for the user.',
  unsafe_ancestor: 'A dialog or enclosing action prevents verification. Pause for the user.',
  uncertain_delivery: REPEAT,
  repeat_blocked: REPEAT
}
export class DispatchFailure extends Error {
  constructor(readonly reason: DecisionReason, readonly inspections: 0 | 1 = 0) {
    super(reasons[reason])
  }
}
const reject = (reason: DecisionReason): never => { throw new DispatchFailure(reason) }
type ApprovalRequest = { title: string; detail: string; effect: string; exact: string }
export type Delivery = { keyCheck?: KeyCheck; hitId?: string; point?: { x: number; y: number }; expectedForm?: readonly UiElement[]; editorEvidence?: readonly UiElement[] }
type Proposal = Delivery & { approval?: ApprovalRequest }

const proposal = async (p: Platform, w: WindowInfo, op: Input, recheck: boolean,
  active: () => boolean, inspect: () => void): Promise<Proposal> => {
  const guard = () => { if (!active()) reject('stopped') }
  let inspected: readonly UiElement[] | undefined
  const controls = async (options?: { editorContext?: boolean; panelFor?: string }) => {
    guard()
    if (inspected) return inspected
    const tree = await p.uiTree(400, options)
    if (!sameWindow(w, tree.window)) reject('target_changed')
    if (tree.window.modal) reject('unsafe_ancestor')
    if (tree.truncated) reject('budget_exhausted')
    inspected = tree.elements
    return inspected
  }
  const byId = async (id: number) => {
    const el = await p.elementState?.(id)
    if (!el || el.id !== id || el.disabled) return reject('stale_hit')
    if ((op.kind === 'entry' || op.kind === 'invoke') && op.expected) {
      if (!sameControl(op.expected, el) || (op.kind === 'entry' && (el.value !== '' || el.valueTruncated))) reject('target_changed')
    }
    return el
  }
  const hitAt = async (x: number, y: number, budget?: number) => {
    guard()
    const hit = await p.pointAt?.(x, y, budget, 'click')
    if (!hit) return reject('ambiguous')
    if (hit.reason) reject(lookupReasons.includes(hit.reason) ? hit.reason : 'provider_failed')
    if (!sameWindow(w, hit.window)) reject('target_changed')
    if (hit.window.modal || hit.control?.modal || hit.control?.ancestors?.some(a =>
      /^(?:link|hyperlink|button|togglebutton|splitbutton|menuitem|sheet|dialog|systemdialog)$/i.test(a.type))) reject('unsafe_ancestor')
    if (!hit.control || !contains(hit.control, x, y)) return reject('ambiguous')
    if (hit.control.enabled === false) reject('stale_hit')
    return hit.control
  }
  if (w.modal) reject('unsafe_ancestor')
  if (op.kind === 'entry') {
    const target = op.id != null ? await byId(op.id) : await p.focused?.()
    if (!target || !field(target)) return reject('ambiguous')
    if (/[\r\n]/.test(op.text) && (!localEntry(target, w) || op.text.includes('\t'))) reject('ambiguous')
    return {}
  }

  // Re-read the form before the final hit/focus check, not after it.
  const formBefore = recheck ? await controls() : undefined
  let target: FocusedControl | UiElement | DesktopTarget
  let gesture: string
  let chord: string | null = null
  const delivery: Delivery = {}
  if (op.kind === 'keys') {
    chord = activationKey(op.combo)
    if (!chord || chord === 'ambiguous') return reject('ambiguous')
    const history = historyShortcut.test(chord)
    if (history && !isHistoryShortcut(p.name, chord)) return reject('ambiguous')
    guard()
    target = await p.focused?.(history ? 'history' : undefined) ?? reject('ambiguous')
    if (history && (field(target) || /^(canvas|custom|image|group|pane|webarea|scrollarea)$/i.test(target.type))) {
      // Bind the shortcut to the document as well as the focused object.
      // A tab change can reuse a field ID in the same application window.
      if (!w.id || !target.id || !target.scopeId) return reject('missing_identity')
      return { keyCheck: { focusId: target.id, scopeId: target.scopeId } }
    }
    if (field(target) && (/space|del|backspace|bksp/.test(chord) || (localEntry(target, w) && /^(enter|return)$/.test(chord)))) return {}
    if (/del|backspace|bksp/.test(chord)) reject('ambiguous')
    gesture = 'Press ' + chord
  } else if (op.kind === 'invoke') {
    target = await byId(op.id)
    gesture = 'Click element ' + op.id
  } else {
    if (p.pointAt) {
      const hit = await hitAt(op.x, op.y)
      target = hit
      delivery.hitId = hit.hitId
    } else {
      const hits = (await controls()).filter(e => contains(e, op.x, op.y) && !/^(statictext|text)$/i.test(e.type))
      if (hits.length !== 1 || !field(hits[0]!)) return reject('ambiguous')
      target = hits[0]!
    }
    gesture = 'Left click at screen point (' + op.x + ', ' + op.y + ')'
  }
  const name = clean(target.name)
  // "Order" can describe sorting. Only a verified native selection or
  // expansion below can disambiguate it from a purchase.
  const menuRole = /^(popupbutton|menubutton)$/i.test(target.type)
  const sortOrder = /^sort order$/i.test(name) && (button(target) || menuRole)
  const consequential = !sortOrder && isConsequential(target.name)
  if ('disabled' in target && target.disabled) reject('stale_hit')
  const single = op.kind !== 'click' || (op.button === 'left' && op.count === 1 && !op.modifiers.length)
  if ('pointOnly' in target && target.pointOnly) {
    if (consequential) reject('approval_required')
    if (op.kind !== 'click' || !w.id || sensitivePanel(target) || !passivePoint(target)) reject('ambiguous')
    return delivery
  }
  const choice = /^(radiobutton|checkbox)$/i.test(target.type)
  const editing = choice ? /^(blade|trim|cuchilla|recortar)(?:\s+—.*)?$/i.test(name) : editorCommand.test(name)
  if (choice && !editing && editorCommand.test(name)) reject('ambiguous')
  const custom = /^(canvas|custom|image|group|pane|text|statictext)$/i.test(target.type)
  if (chord && historyShortcut.test(chord)) {
    const redo = chord.endsWith('+y') || chord.includes('shift+')
    if (!/^(button|splitbutton|menuitem)$/i.test(target.type) || !(redo ? /^redo$/i : /^undo$/i).test(name)) reject('ambiguous')
  }
  const tab = tabRole.test(target.type)
  const unfamiliar = tab || sortOrder || (button(target) && !navigation.test(name) && !editing)
  if ((editing || custom || unfamiliar) && !consequential) {
    if (!single || !p.pointAt || (chord && !historyShortcut.test(chord) && !/^(enter|return|space)$/.test(chord))) return reject('ambiguous')
    if (unfamiliar && (!complete(name) || target.name.length >= 120 || name.length >= 120)) return reject('ambiguous')
    if (custom && op.kind !== 'click') return reject('ambiguous')
    let t: DesktopTarget
    let at: { x: number; y: number }
    if (op.kind === 'click') {
      at = { x: op.x, y: op.y }
      t = target as DesktopTarget
    } else {
      // Resolve the control by its retained identity, never its label alone.
      if (!('x' in target)) inspect()
      const candidates = 'x' in target ? [target] : (await controls(unfamiliar ? { panelFor: target.id } : { editorContext: true })).filter(e => e.nativeId && e.nativeId === target.id)
      const el = candidates.length === 1 ? candidates[0] : null
      if (!el || !el.nativeId || el.name !== target.name || el.type !== target.type) return reject('missing_identity')
      at = { x: Math.round(el.x + el.width / 2), y: Math.round(el.y + el.height / 2) }
      t = await hitAt(at.x, at.y)
      if (el.nativeId !== t.nativeId || el.name !== t.name || el.type !== t.type ||
          !rect(el).every((v, i) => v === rect(t)[i])) reject('target_changed')
      if (op.kind === 'invoke') delivery.point = at
    }
    if (!t.hitId || !w.id) return reject('missing_identity')
    // Native identity binds the actual press. Toolbar and editor names
    // are useful evidence, not a prerequisite for a routine interaction.
    const inline = t.ancestors?.[0]?.type === 'InlinePalette'
    const direct = !!t.nativeId && t.enabled === true && t.modal === false
    // AXPopUpButton and AXMenuButton can expose a separate primary press.
    // Only an exclusive AXShowMenu action proves that this opens the menu.
    const selection = sortOrder && menuRole
      ? t.actions?.length === 1 && /^showmenu$/i.test(t.actions[0]!)
      : selectionHit(t)
    if (sortOrder && (!direct || inline || !selection || !t.actions?.every(a => /^(select|expand|showmenu)$/i.test(a)))) reject('ambiguous')
    if (sensitivePanel(t) && !navigation.test(name)) reject('ambiguous')
    const ordinary = !inline && direct && (button(t) || tab || sortOrder) && !!complete(name) && name.length < 120 &&
      (!editing || selection)
    if (ordinary && unfamiliar && !selection) {
      if (!inspected) inspect()
      const context = await controls({ panelFor: t.nativeId })
      if (sensitiveForm(context)) reject('approval_required')
      // Unrecognized field labels are common in localized and custom forms.
      // A generic press beside an editable draft cannot establish a local effect.
      if (context.some(e => field(e) && !/^(search|filter|find)\b/i.test(clean(e.name)))) reject('ambiguous')
      const clearContext = !context.some(e => button(e) && isConsequential(e.name) && !e.disabled)
      if (!inspectedButton(t, context, clearContext)) reject('ambiguous')
      // The same button can expose a new form on hover. Bind the native
      // pre-press check to the context that justified this decision.
      delivery.expectedForm = context
    }
    // An unverified button cannot become safe just because it happens
    // to be near an editor. Inline palettes have a separate native proof.
    if (unfamiliar && !ordinary && !inline) reject('ambiguous')
    const needsEvidence = !ordinary && !editorTarget(w, t)
    if (needsEvidence && inline) reject('unsafe_ancestor')
    // A native hit with a sibling-modal check is sufficient on its own.
    // An older provider may only report a sheet in the accessibility tree.
    if (needsEvidence || t.modal !== false) {
      if (!inspected) inspect()
      const tree = await controls(needsEvidence ? { editorContext: true } : undefined)
      const context = needsEvidence ? editorEvidence(w, t, tree) : []
      if (!editorTarget(w, t, context)) reject('ambiguous')
      if (context.length) delivery.editorEvidence = context
      const live = await hitAt(at.x, at.y, INSPECTION_MS)
      if (live.hitId !== t.hitId || !editorTarget(w, live, context)) reject('target_changed')
    }
    if (op.kind === 'keys') {
      const focus = await p.focused?.()
      if (!focus?.id || focus.id !== t.nativeId || focus.type !== t.type || focus.name !== t.name) return reject('target_changed')
      delivery.keyCheck = { focusId: focus.id, point: at, hitId: t.hitId, editorEvidence: delivery.editorEvidence, expectedForm: delivery.expectedForm }
    }
    return { ...delivery, hitId: t.hitId }
  }
  if (field(target) && op.kind !== 'keys') return delivery
  if (!field(target) && !consequential) {
    if (!name || (chord && !/^(enter|return|space)$/.test(chord))) reject('ambiguous')
    if (button(target)) {
      if (!navigation.test(name)) reject('ambiguous')
    } else if (!/^(checkbox|radiobutton|slider|spinner|listitem|treeitem|dataitem|row|cell|popupbutton|menubutton)$/i.test(target.type)) reject('ambiguous')
    if (delivery.hitId && choice && (!w.id || !complete(name) || !single)) reject('ambiguous')
    return delivery
  }
  if (!single || !complete(name) || name.length >= 120 || !w.id || !w.process || !w.title) return reject('approval_required')

  const elements = formBefore ?? await controls()
  const candidates = elements.filter(e => button(e) && !e.disabled && isConsequential(e.name))
  const matches = candidates.filter(e => field(target) || (e.name === target.name && e.type === target.type &&
    (!('x' in target) || rect(e).every((v, i) => v === rect(target)[i]))))
  const submit = matches[0]
  if (!submit || matches.length !== 1 || !complete(submit.name) || submit.name.length >= 120) return reject('approval_required')
  if (field(target)) {
    const fields = elements.filter(e => e.name === target.name && e.type === target.type)
    const focusLabel = name.replace(/:$/, '')
    if (![labels.body, labels.amount, labels.replacement].some(role => role.test(focusLabel))) reject('approval_required')
    if (fields.length !== 1 || !('value' in target) || target.valueTruncated || target.value == null || fields[0]!.value !== target.value) reject('approval_required')
  }
  if (op.kind === 'click' && !delivery.hitId) reject('missing_identity')
  if (op.kind === 'invoke' && p.pointAt) {
    if (!('nativeId' in target) || !target.nativeId) return reject('missing_identity')
    const x = Math.round(submit.x + submit.width / 2), y = Math.round(submit.y + submit.height / 2)
    const hit = await hitAt(x, y)
    if (!hit.hitId || hit.nativeId !== target.nativeId || hit.type !== target.type || hit.name !== target.name ||
        !rect(hit).every((v, i) => v === rect(submit)[i])) reject('target_changed')
    delivery.hitId = hit.hitId
    delivery.point = { x, y }
  }
  if (op.kind === 'keys') {
    if (!('id' in target) || typeof target.id !== 'string' || !target.id) return reject('missing_identity')
    delivery.keyCheck = { focusId: target.id, expectedForm: elements }
  }
  let details
  try { details = form(elements, submit) } catch { return reject('approval_required') }
  const detail = [w.process + ' · ' + JSON.stringify(w.title), gesture + ' · ' + JSON.stringify(target.name), ...details.fields].join('\n')
  if (scrubSecrets(detail) !== detail) reject('approval_required')
  return {
    ...delivery, expectedForm: elements,
    approval: {
      title: 'Approve “' + submit.name + '”?', detail, effect: details.effect,
      exact: digest([windowKey(w), op, target, delivery.hitId, delivery.point, elements.map(({ id: _, ...e }) => e)])
    }
  }
}

// Reserve a single-use effect before prompting. A rejected pre-press check can
// reconcile the pointer, but it never restores a spent grant or retries input.
export const makeDispatch = (p: Platform, approve: Approval, now = Date.now, record?: (d: Decision) => void) => {
  const attempted = new Set<string>()
  let uncertain = false
  return <A>(w: WindowInfo, op: Input, active: () => boolean, send: (delivery: Delivery) => Promise<A>) => Effect.gen(function* () {
    const start = now()
    let waiting = 0
    let inspections: 0 | 1 = 0
    let approved = false
    const finish = (reason: DecisionReason, outcome: Decision['outcome']) => {
      record?.({ reason, outcome, platform: p.name, inspections, elapsedMs: Math.max(0, now() - start - waiting) })
    }
    const fail = (reason: DecisionReason) => {
      finish(reason, reason === 'uncertain_delivery' ? 'uncertain' : 'blocked')
      return Effect.fail(new DispatchFailure(reason, inspections))
    }
    const read = (restore: boolean) => Effect.tryPromise({
      try: async signal => {
        const allowed = () => active() && !signal.aborted
        if (!allowed() || p.controls === false) return reject('access_denied')
        if (restore && !sameWindow(w, await p.restoreFocus())) reject('target_changed')
        let timer: ReturnType<typeof setTimeout> | undefined
        let expired = false
        const timeout = Promise.withResolvers<never>()
        try {
          const result = await Promise.race([
            proposal(p, w, op, restore, () => !expired && allowed(), () => {
              if (inspections || restore) reject('ambiguous')
              inspections = 1
              timer = setTimeout(() => {
                expired = true
                timeout.reject(new DispatchFailure('budget_exhausted'))
              }, INSPECTION_MS)
            }),
            timeout.promise
          ])
          if (!allowed()) reject('stopped')
          if (result.approval || result.hitId || result.keyCheck || ('expected' in op && op.expected)) {
            const front = await Promise.race([p.actualForeground?.() ?? p.foreground(), timeout.promise])
            if (!sameWindow(w, front) || front.modal) reject('target_changed')
          }
          return result
        } finally { clearTimeout(timer) }
      },
      catch: e => e instanceof DispatchFailure ? e.reason : 'provider_failed' as const
    }).pipe(Effect.catch(fail))
    if (uncertain) return yield* fail('repeat_blocked')
    let delivery = yield* read(false)
    const before = delivery.approval
    const deadline = now() + EXPIRES_MS
    if (before) {
      if (attempted.has(before.effect)) return yield* fail('repeat_blocked')
      if (!active()) return yield* fail('stopped')
      attempted.add(before.effect)
      const question = now()
      const ok = yield* approve(before.title, before.detail).pipe(Effect.timeout(EXPIRES_MS), Effect.orElseSucceed(() => false))
      waiting = now() - question
      if (!ok || now() >= deadline) return yield* fail('approval_denied')
      delivery = yield* read(true)
      if (before.exact !== delivery.approval?.exact) return yield* fail('target_changed')
      approved = true
    }
    if (!active() || now() >= deadline) return yield* fail('target_changed')
    if (uncertain) return yield* fail('repeat_blocked')
    const sent = yield* Effect.tryPromise({
      try: async () => {
        if (!active() || now() >= deadline) throw new DesktopInputError('target_changed')
        if (before) uncertain = true
        const result = await send(delivery)
        if (before) uncertain = false
        return result
      },
      catch: e => {
        if (e instanceof DesktopInputError && lookupReasons.includes(e.reason)) {
          if (before) uncertain = false
          return e.reason
        }
        uncertain = true
        return 'uncertain_delivery' as const
      }
    }).pipe(Effect.catch(fail))
    finish(approved ? 'approval_required' : 'routine', approved ? 'approved' : 'allowed')
    return sent
  })
}
