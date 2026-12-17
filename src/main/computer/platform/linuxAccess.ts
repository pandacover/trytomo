import { readFile } from 'node:fs/promises'
import { ATSPI } from './atspi'
import { pickerPattern, swatchPattern } from './editorPatterns'
import { makeElementIds } from './elementIds'
import { withStroke } from './stroke'
import { DesktopInputError, lookupReasons, type DesktopTarget, type KeyCheck, type LookupReason, type Platform, type UiElement, type WindowInfo } from './types'
import { X11_DELIVERY } from './x11Delivery'

// A fresh process reads the live tree for each request. Delivery stays in the
// same process as the final hit, ownership check and release. Neither labels
// nor field values are passed as command-line arguments or provider errors.
const linuxAccess = (withControls: boolean) => String.raw`
import hashlib, json, os, re, sys, time
req = json.load(sys.stdin)
swatch_pattern = r'${swatchPattern.source}'
picker_pattern = r'${pickerPattern.source}'
class Refusal(Exception): pass
def fail(reason): raise Refusal(reason)
def check():
    if time.time() * 1000 >= req['deadline']: fail('budget_exhausted')
    if req.get('cancelled') and os.path.exists(req['cancelled']): fail('target_changed')

${withControls ? ATSPI : ''}
${X11_DELIVERY}

def live(win, expected):
    node = find(win, expected['nativeId'])
    item = project(node)
    if not item or any(item[k] != expected[k] for k in ('nativeId','type','name')):
        fail('stale_hit')
    return node, item

def check_hit(win, expected, x, y):
    node = leaf_at(win, x, y)
    for i in range(32):
        check()
        if not node: break
        if native(node) == expected['nativeId']: return
        if native(node) == native(win): break
        node = node.get_parent()
    fail('target_changed')

def verify():
    # Re-resolve the window and all contributing evidence after every hover.
    win = window_node()
    if 'expectedForm' in req:
        panel_for = next((e['nativeId'] for e in req['expectedForm'] if e.get('panelId')), None)
        snapshot = tree(win, 400, panel_for=panel_for)
        if snapshot['truncated'] or snapshot['elements'] != req['expectedForm']: fail('target_changed')
    for expected in req.get('editorEvidence', []):
        if live(win, expected)[1] != expected: fail('target_changed')
    if 'expected' in req:
        if live(win, req['expected'])[1] != req['expected']: fail('target_changed')
        check_hit(win, req['expected'], req['x'], req['y'])
    if 'focusId' in req: verify_focus(win, req['focusId'], req.get('scopeId'))
    if 'hitId' in req:
        point = req['x'], req['y']
        xcheck(point)
        hit = resolve(win, *point)
        if hit['hitId'] != req['hitId']: fail('target_changed')
        xcheck(point)
    check()

def perform():
    global pressed
    op = req['op']
    if op == 'click': return click((lambda: None) if req.get('raw') else verify)
    if op == 'keys': return keys(req['chord'], verify)
    point = (req['x'],req['y']) if op == 'point' else None
    xcheck(point)
    win = window_node()
    if op == 'point': result = resolve(win, *point)
    elif op == 'tree': result = tree(win, req['limit'], req['query'], req.get('panelFor'))
    elif op == 'focused': result = focused(win, req.get('purpose') == 'history')
    elif op == 'state': result = live(win, req['expected'])[1]
    elif op == 'set':
        node, item = live(win, req['expected'])
        if (item != req['expected'] or item['disabled'] or item['type'] != 'Edit' or
            item.get('valueTruncated', True) or not node.get_editable_text_iface()): fail('target_changed')
        point = item['x'] + item['width']//2, item['y'] + item['height']//2
        check_hit(win, item, *point)
        if project(node) != item: fail('target_changed')
        xcheck(point)
        pressed = True
        if not A.EditableText.set_text_contents(node, req['text']): fail('provider_failed')
        return 'set'
    else: fail('ambiguous')
    xcheck(point)
    return result

try:
    print(json.dumps(dict(result=perform()), allow_nan=False))
except Exception as error:
    reason = str(error) if isinstance(error, Refusal) else 'provider_failed'
    print(json.dumps(dict(reason=reason, uncertain=pressed, moved=moved)))
`

export const LINUX_ACCESS = linuxAccess(true)
const LINUX_POINTER = linuxAccess(false)

export class LinuxPointerUnavailable extends Error {}

type Owner = { window: WindowInfo; pid?: number }
type Item = Omit<UiElement, 'id'>
type Run = (cmd: string, args: string[], options: { input?: string; timeoutMs: number; killable?: boolean }) => Promise<string>
type Request = { op: string; x?: number; y?: number; [key: string]: unknown }
type Response<T> = { result?: T; reason?: LookupReason; uncertain?: boolean; moved?: boolean }
const withoutId = ({ id: _, ...item }: UiElement) => item
const checks = (form?: readonly UiElement[], evidence?: readonly UiElement[]) => ({
  expectedForm: form?.map(withoutId), editorEvidence: evidence?.map(withoutId)
})

export function makeLinuxAccess(ownerPid: number, owner: (raw?: boolean) => Promise<Owner>, run: Run) {
  const ids = makeElementIds<UiElement & { owner: Owner }>()
  const pending = new Set<AbortController>()
  let generation = 0
  const cancel = () => {
    generation++
    for (const stop of pending) stop.abort()
  }

  const release = async (marker: string) => {
    const held: { button: number | null; keys: string[] } = JSON.parse(await readFile(marker, 'utf8'))
    const args = held.button ? ['mouseup', String(held.button)] : []
    if (held.keys.length) args.push('keyup', ...held.keys)
    if (args.length) await run('xdotool', args, { timeoutMs: 600 })
  }

  async function request<T>(target: Owner, data: Request, ms = 2500, start?: number): Promise<T> {
    // Stop may arrive between the X11 owner lookup and helper startup.
    const input = ['click', 'keys', 'set'].includes(data.op)
    if (input && start !== generation) throw new DesktopInputError('target_changed')
    const deadline = Date.now() + ms
    const call = async (marker?: string, cancelled?: string) => {
      let reply: Response<T>
      try {
        const raw = await run('python3', ['-I', '-c', data.raw ? LINUX_POINTER : LINUX_ACCESS], {
          input: JSON.stringify({ ownerPid, ...target, ...data, deadline, marker, cancelled }),
          timeoutMs: ms + 250, killable: !input
        })
        reply = JSON.parse(raw)
      } catch (error) {
        if (data.raw && error instanceof Error && error.message.startsWith('python3 is not installed'))
          throw new LinuxPointerUnavailable()
        // A lost response after requesting input can never prove non-delivery.
        if (input) throw new Error('Uncertain desktop input delivery.')
        throw new Error('Cannot read Linux controls. Check AT-SPI, Python 3, PyGObject and the Atspi typelib.')
      }
      if (reply.uncertain) throw new Error('Uncertain desktop input delivery.')
      if (reply.reason && lookupReasons.includes(reply.reason))
        throw new DesktopInputError(reply.reason, reply.moved && data.x != null && data.y != null ? { x: data.x, y: data.y } : undefined)
      if (!('result' in reply)) throw new Error('Invalid desktop provider response.')
      return reply.result as T
    }
    if (!input) return call()
    const stop = new AbortController()
    pending.add(stop)
    let result!: T
    try {
      await withStroke(stop.signal, async (marker, cancelled) => { result = await call(marker, cancelled) }, release)
      return result
    } finally { pending.delete(stop) }
  }

  const pointAt: NonNullable<Platform['pointAt']> = async (x, y, budget = 1500, purpose) => {
    if (purpose !== 'click') return null
    let window: WindowInfo = { title: '', process: '' }
    const deadline = Date.now() + Math.min(1500, budget)
    try {
      const current = await owner()
      window = current.window
      if (!Number.isFinite(x + y)) throw new DesktopInputError('ambiguous')
      const left = deadline - Date.now()
      if (left <= 0) throw new DesktopInputError('budget_exhausted')
      const control = await request<DesktopTarget>(current, { op: 'point', x: Math.round(x), y: Math.round(y) }, left)
      if (!control?.hitId || !control.nativeId) throw new DesktopInputError('missing_identity')
      return { window, control }
    } catch (e) {
      const reason = e instanceof DesktopInputError ? e.reason : Date.now() >= deadline ? 'budget_exhausted' : 'provider_failed'
      return { window, control: null, reason }
    }
  }
  const uiTree: Platform['uiTree'] = async (limit, options) => {
    if (options?.window) throw new Error('Focus the window before reading its controls.')
    const current = await owner()
    const tree = await request<{ elements: Item[]; truncated: boolean }>(current, { op: 'tree', limit, query: options?.name ?? '', panelFor: options?.panelFor })
    const elements = ids.add(tree.elements.map(e => ({ ...e, owner: current }))).map(({ owner: _, ...e }) => e)
    return { window: current.window, elements, truncated: tree.truncated }
  }
  const elementState = async (id: number) => {
    const { owner, id: _, ...expected } = ids.get(id)
    return { ...await request<Item>(owner, { op: 'state', expected }), id }
  }
  const focused: NonNullable<Platform['focused']> = async purpose => {
    const field = await request<(Item & { scopeId?: string }) | null>(await owner(), { op: 'focused', purpose })
    return field && { ...field, id: field.nativeId }
  }
  const click: Platform['click'] = async (x, y, button, count, modifiers, hitId, form, evidence) => {
    const start = generation
    if (!hitId) throw new DesktopInputError('missing_identity')
    await request(await owner(), { op: 'click', x: Math.round(x), y: Math.round(y), button, count, modifiers, hitId,
      ...checks(form, evidence) }, form ? 5500 : 3000, start)
  }
  const clickPoint: Platform['click'] = async (x, y, button, count, modifiers) => {
    const start = generation
    const point = { x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)) }
    await request(await owner(true), { op: 'click', raw: true, ...point, button, count, modifiers }, 2500, start)
  }
  const keys = async (chord: string, check: KeyCheck) => {
    const start = generation
    if (!check.focusId || (!!check.point !== !!check.hitId) || (/\+[zy]$/.test(chord) && !check.hitId && !check.scopeId))
      throw new DesktopInputError('missing_identity')
    await request(await owner(), { op: 'keys', chord, focusId: check.focusId, scopeId: check.scopeId, ...check.point, hitId: check.hitId,
      ...checks(check.expectedForm, check.editorEvidence) }, check.expectedForm ? 5500 : 3000, start)
  }
  const invoke: Platform['invoke'] = async (id, expected) => {
    const start = generation
    const item = expected ?? await elementState(id)
    const x = Math.round(item.x + item.width / 2), y = Math.round(item.y + item.height / 2)
    if (item.id !== id || item.disabled) throw new DesktopInputError('target_changed')
    await request(ids.get(id).owner, { op: 'click', x, y, button: 'left', count: 1, expected: withoutId(item) }, 3000, start)
    return 'clicked'
  }
  const setValue: Platform['setValue'] = async (id, text, expected) => {
    // Keep the field as observed. A later read must not authorize replacing
    // a draft the user entered after that observation.
    const { owner, ...saved } = ids.get(id)
    if (expected && (expected.id !== id || expected.sensitive || expected.valueTruncated ||
      expected.value == null || expected.nativeId !== saved.nativeId))
      throw new DesktopInputError('target_changed')
    return request<string>(owner, { op: 'set', expected: withoutId(expected ?? saved), text }, 2500, generation)
  }
  return { pointAt, uiTree, elementState, focused, click, clickPoint, keys, invoke, setValue, cancel }
}
