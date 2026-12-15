import { createHash } from 'node:crypto'
import { Effect } from 'effect'
import { sameControl } from './paths'
import { scrubSecrets } from '../agent/secrets'
import type { FocusedControl, Platform, PointHit, ScreenRect, UiElement, WindowInfo } from './platform/types'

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
const action = /\b(send|submit|post|publish|share|pay|transfer|buy|purchase|checkout|place order|donate|subscribe|invite|schedule|upload|order|book|delete|remove|erase|empty|trash|overwrite|replace|install|uninstall|reset|grant|allow|confirm|approve|accept|apply|save changes|sign|authorize|proceed|continue|finish|complete|agree|log in|enable|disable|destroy|discard|unsubscribe|yes|ok)\b/i
const button = (e: { type: string }) => /^(button|splitbutton|menuitem|link|hyperlink)$/i.test(e.type)
// An unfamiliar label (including a localized submission verb) is not proof
// of a harmless click. Recognize navigation and editing explicitly.
const navigation = /^(back|forward|home|refresh|reload|search|find|find next|find previous|filter|compose|new (draft|message|email|tab|window)|zoom (in|out)|show more|show less|expand|collapse|help|settings|preferences|menu|cancel)$/i
const editing = /^(undo|redo|stroke|background|transparent|#[\da-f]{6}|more tools)$/i
const clean = (name: string) => name.normalize('NFKC').replace(/[&\u200b-\u200f]/g, '').trim()
const complete = (s: string) => s.trim() && !/(?:…|\.\.\.)$/.test(s) && !/[\u202a-\u202e\u2066-\u2069]/.test(s) && scrubSecrets(s) === s

// A key sequence must not prepare one target and then activate a different one.
export const activationKey = (combo: string) => {
  const raw = combo.toLowerCase().trim().replace(/\s*\+\s*/g, '+')
  const compact = raw.replace(/\s/g, '')
  if (!/(^|[+\s])(enter|return|kp_enter|space(bar)?|del(ete)?|backspace|bksp)(?=$|[+\s])/.test(raw) &&
      !/(^|\+)(enter|return|kp_enter|space(bar)?|del(ete)?|backspace|bksp)(?=$|\+)/.test(compact) &&
      !/(alt|option)\+s|shift\+d/.test(compact)) return null
  if (/\s/.test(raw) || !/^(?:(?:ctrl|control|cmd|command|meta|shift|alt|option|super|win)\+)*(?:enter|return|kp_enter|space(bar)?|del(ete)?|backspace|bksp|s|d)$/.test(raw))
    return 'ambiguous'
  return compact
}

const labels = {
  account: /^(from|sender|account|from account|sending account|pay from|signed in as)$/i,
  destination: /^(to|recipient(s)?|send to|payee|pay to|to account|destination|merchant|audience|channel)$/i,
  amount: /^(amount|total|payment amount|transfer amount|order total)$/i,
  body: /^(message|body|message body|email body|content|post|comment|compose message)$/i,
  extra: /^(subject|cc|bcc|attachments?|currency|fee|memo|note|reference|description|date|time|item|quantity)$/i
}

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
  if (!values.has('account') || !values.has('destination')) throw Error()
  if (/\b(pay|transfer|buy|purchase|checkout|order|donate)\b/i.test(verb)) {
    if (!values.has('amount')) throw Error()
  } else if (/\b(send|post|publish|share|submit)\b/i.test(verb)) {
    if (!values.has('body') && !values.has('amount')) throw Error()
  } else throw Error()
  return { fields, effect: digest([verb, [...values].sort()]) }
}

const proposal = async (p: Platform, w: WindowInfo, op: Input, recheck: boolean) => {
  let tree: Awaited<ReturnType<Platform['uiTree']>> | undefined
  const controls = async () => {
    tree ??= await p.uiTree(400)
    if (tree.truncated || !sameWindow(w, tree.window)) throw Error()
    return tree.elements
  }
  const byId = async (id: number) => {
    const el = await p.elementState?.(id)
    if (!el || el.id !== id || el.disabled) throw Error()
    if ((op.kind === 'entry' || op.kind === 'invoke') && op.expected) {
      if (!sameControl(op.expected, el) || (op.kind === 'entry' && (el.value !== '' || el.valueTruncated))) throw Error()
    }
    return el
  }
  if (op.kind === 'entry') {
    // setValue can click its target or fall back to native keystrokes. A
    // newline can itself become Enter, independently of the submit flag.
    const target = op.id != null ? await byId(op.id) : await p.focused?.()
    if (!target || !field(target)) throw Error()
    if (/[\r\n]/.test(op.text) && (!localEntry(target, w) || op.text.includes('\t'))) throw Error()
    return null
  }

  // Read the whole form first on the final pass. A slow accessibility scan
  // must not leave us acting on the focus or hit test from before the scan.
  if (recheck) await controls()
  let target: FocusedControl | UiElement | PointHit['control']
  let gesture: string
  let chord: string | null = null
  if (op.kind === 'keys') {
    chord = activationKey(op.combo)
    if (!chord || chord === 'ambiguous') throw Error()
    target = await p.focused?.() ?? null
    if (!target) throw Error()
    if (field(target) && (/space|del|backspace|bksp/.test(chord) || (localEntry(target, w) && /^(enter|return)$/.test(chord)))) return null
    if (/del|backspace|bksp/.test(chord)) throw Error()
    gesture = 'Press ' + chord
  } else if (op.kind === 'invoke') {
    target = await byId(op.id)
    gesture = 'Click element ' + op.id
  } else {
    if (p.pointAt) {
      const hit = await p.pointAt(op.x, op.y, undefined, 'click')
      if (!hit || !sameWindow(w, hit.window)) throw Error()
      target = hit.control
    } else {
      const hits = (await controls()).filter(e => contains(e, op.x, op.y) && !/^(statictext|text)$/i.test(e.type))
      target = hits.length === 1 ? hits[0]! : null
    }
    if (!target || !('x' in target) || !contains(target, op.x, op.y)) throw Error()
    gesture = 'Left click at screen point (' + op.x + ', ' + op.y + ')'
  }

  const name = clean(target.name)
  if ('disabled' in target && target.disabled) throw Error()
  // A label or drawing surface is a larger hit area than the small controls
  // used for pointing. Bind this one click to the native hit, even after hover.
  if ('hitId' in target && target.hitId) {
    if (op.kind !== 'click' || op.count !== 1 || op.button !== 'left' || op.modifiers.length || w.modal || !w.id) throw Error()
    const canvas = target.type === 'Canvas' && /^drawing canvas$/i.test(name)
    const choice = /^(RadioButton|CheckBox)$/.test(target.type) && complete(name) && !action.test(name)
    if (!canvas && !choice) throw Error()
    return { hitId: target.hitId }
  }
  if (field(target) && op.kind !== 'keys') return null
  if (!field(target) && !action.test(name)) {
    if (!name || (chord && !/^(enter|return|space)$/.test(chord))) throw Error()
    if (button(target)) {
      if (!navigation.test(name) && !(target.type === 'Button' && editing.test(name))) throw Error()
    } else if (!/^(checkbox|radiobutton|slider|spinner|listitem|treeitem|dataitem|tabitem|tab|row|cell|popupbutton|menubutton)$/i.test(target.type)) throw Error()
    return null
  }
  if (op.kind === 'click' && (!p.pointAt || op.count !== 1 || op.button !== 'left' || op.modifiers.length)) throw Error()
  if (!complete(name) || name.length >= 120 || !w.id || !w.process || !w.title) throw Error()

  const elements = await controls()
  const candidates = elements.filter(e => button(e) && !e.disabled && action.test(clean(e.name)))
  const matches = candidates.filter(e => field(target) || (e.name === target.name && e.type === target.type &&
    (!('x' in target) || rect(e).every((v, i) => v === rect(target)[i]))))
  const submit = matches[0]
  if (!submit || matches.length !== 1 || !complete(submit.name) || submit.name.length >= 120) throw Error()
  if (field(target)) {
    const fields = elements.filter(e => e.name === target.name && e.type === target.type)
    if (!labels.body.test(name.replace(/:$/, '')) && !labels.amount.test(name.replace(/:$/, ''))) throw Error()
    if (fields.length !== 1 || !('value' in target) || target.valueTruncated || target.value == null || fields[0]!.value !== target.value) throw Error()
  }
  const { fields, effect } = form(elements, submit)
  const detail = [w.process + ' · ' + JSON.stringify(w.title), gesture + ' · ' + JSON.stringify(target.name), ...fields].join('\n')
  if (scrubSecrets(detail) !== detail) throw Error()
  return {
    title: 'Approve “' + submit.name + '”?', detail, effect,
    exact: digest([windowKey(w), op, target, elements.map(({ id: _, ...e }) => e)])
  }
}

// A decision exists only inside this invocation. Consume before starting native
// I/O, including when it times out or the caller is interrupted. Equivalent
// gestures share a replay key, but never share the right to dispatch.
export const makeDispatch = (p: Platform, approve: Approval, now = Date.now) => {
  const attempted = new Set<string>()
  let uncertain = false
  return <A>(w: WindowInfo, op: Input, active: () => boolean, send: (hitId?: string) => Promise<A>) => Effect.gen(function* () {
    const read = (restore: boolean) => Effect.tryPromise({
      try: async () => {
        if (!active() || p.controls === false) throw Error()
        if (restore && !sameWindow(w, await p.restoreFocus())) throw Error()
        const result = await proposal(p, w, op, restore)
        if (result || ('expected' in op && op.expected)) {
          const front = await (p.actualForeground?.() ?? p.foreground())
          if (!sameWindow(w, front) || front.modal) throw Error()
        }
        return result
      },
      catch: () => restore ? CHANGED : UNVERIFIED
    })
    const result = yield* read(false)
    const before = result?.hitId != null ? null : result
    const deadline = now() + EXPIRES_MS
    if (before) {
      if (uncertain || attempted.has(before.effect)) return yield* Effect.fail(REPEAT)
      if (!active()) return yield* Effect.fail(CHANGED)
      // Reserve before showing a card so racing requests cannot replace it.
      attempted.add(before.effect)
      const ok = yield* approve(before.title, before.detail).pipe(Effect.timeout(EXPIRES_MS), Effect.orElseSucceed(() => false))
      if (!ok) return yield* Effect.fail('Approval denied or expired. Do not retry. Pause for the user.')
      if (now() >= deadline) return yield* Effect.fail(CHANGED)
      const after = yield* read(true)
      if (before.exact !== after?.exact) return yield* Effect.fail(CHANGED)
    }
    return yield* Effect.tryPromise({
      try: async () => {
        if (!active() || now() >= deadline) throw Error(CHANGED)
        if (before) {
          if (uncertain) throw Error(REPEAT)
          uncertain = true
        }
        const sent = await send(result?.hitId)
        if (before) uncertain = false
        return sent
      },
      catch: (e) => before ? REPEAT : e instanceof Error ? e.message : UNVERIFIED
    })
  })
}
