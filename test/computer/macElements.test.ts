import { describe, expect, test } from 'bun:test'
import { Effect } from 'effect'
import { makeControl } from '../../src/main/computer/control'
import { MAC_CONTROLS, MAC_TREE, MAC_WINDOWS } from '../../src/main/computer/platform/macScripts'
import { makeMacPlatform, type MacTool } from '../../src/main/computer/platform/macos'
import { ElementLookupError, type Platform } from '../../src/main/computer/platform/types'
import { verifyDetailed } from '../../src/main/computer/verification'
import { fakePlatform, fakeShot, sleep } from './fakes'

// Execute the adapter's JXA against nested System Events collections. Indexing
// a retained child does not enumerate siblings. No native calls are made.
const fixture = () => {
  const state = {
    checked: false, supported: true, pressed: 0, enumerations: 0, offset: 0,
    duplicate: false, changedId: false, malformed: false, lostReply: false, sheet: false
  }
  const run: MacTool = async (_cmd, _args, input) => {
    const attributes = (values: Record<string, unknown>) => ({ byName: (key: string) => ({ value: () => values[key] ?? null }) })
    const collection = <T>(items: T[]) => Object.assign(() => { state.enumerations++; return items }, items)
    const check = (name: string, x: number, id: string) => ({
      role: () => 'AXCheckBox', name: () => name, enabled: () => true, subrole: () => '',
      value: () => state.checked, position: () => [x, 12], size: () => [48, 20],
      attributes: attributes({ AXIdentifier: id }), uiElements: collection([]),
      actions: { byName: (action: string) => ({
        exists: () => action === 'AXPress' && state.supported,
        perform: () => {
          state.pressed++
          state.checked = !state.checked
          if (state.lostReply) throw new Error('helper disconnected')
        }
      }) }
    })
    const index = check('Index', 10 + state.offset, state.changedId ? 'another' : 'index')
    const other = check('Panels', 210, 'panels')
    const controls = state.offset ? [other, index] : [index, other]
    if (state.duplicate) controls.push(check('Index', 310, 'index'))
    const panel = {
      role: (): string => 'AXGroup', name: () => 'Toolbar', enabled: () => true,
      position: () => [0, 0], size: () => [400, 40],
      attributes: attributes({}), uiElements: collection(controls)
    }
    const win = {
      name: () => 'Project', position: () => [0, 0], size: () => [800, 600],
      attributes: attributes({ AXWindowNumber: 7 }), sheets: () => state.sheet ? [{}] : [],
      entireContents: () => { throw Error('unexpected whole window scan') },
      uiElements: collection(state.malformed ? [panel, { role: (): string => 'AXUnknown' }] : [panel])
    }
    const app = { unixId: () => 70, name: () => 'Editor', windows: collection([win]) }
    const Application = () => ({ processes: { whose: () => () => [app] } })
    const ObjC = { import() {}, deepUnwrap: (x: unknown) => x, castRefToObject: (x: unknown) => x }
    const $ = {
      NSScreen: { screens: { count: 1, objectAtIndex: () => ({ frame: { origin: {x:0,y:0}, size:{width:800,height:600} } }) } },
      CGWindowListCopyWindowInfo: () => [{
        kCGWindowNumber: 7, kCGWindowOwnerPID: 70, kCGWindowLayer: 0, kCGWindowAlpha: 1,
        kCGWindowBounds: { X: 0, Y: 0, Width: 800, Height: 600 }
      }]
    }
    return new Function('Application', 'ObjC', '$', input + '; return run()')(Application, ObjC, $)
  }
  const p = makeMacPlatform({ ownerPid: 42, run })
  return { p, state, c: makeControl(p) }
}

describe('native macOS name search', () => {
  // JXA bridges some NSUInteger counts as decimal strings. This shape
  // previously tripped the 20,000-node limit at the second level.
  const scan = (fault?: 'missing' | 'reordered' | 'Other' | 'Index panel') => {
    const list = (items: unknown[]) => ({
      count: String(items.length), objectAtIndex: (i: number) => items[i],
      isKindOfClass: (kind: string) => kind === 'array'
    })
    const str = (text: string) => ({ text, isKindOfClass: (kind: string) => kind === 'string' })
    const item = (role: string, label = '', children: unknown[] = []) =>
      list([str(role), str(''), str(label), list(children)])
    const swap = fault === 'Other' || fault === 'Index panel'
    const names = Array.from({ length: 243 }, (_, i): string => i === 242 ? 'Index' : 'Other')
    if (swap) {
      names[240] = 'Index'
      names[241] = fault
    }
    const controls = names.map(name => item('AXCheckBox', name))
    const groups = Array.from({ length: 100 }, (_, i) => item('AXGroup', '', i === 99 ? controls : []))
    const win = item('AXWindow', '', groups)
    const $ = Object.assign((keys: string[]) => keys, {
      NSString: { class: 'string' }, NSArray: { class: 'array' },
      AXUIElementCreateApplication: () => ({}),
      AXUIElementCopyAttributeValue: (_node: unknown, key: string, out: unknown[]) => {
        out[0] = key === 'AXWindows' ? list([win]) : str('Project')
        return 0
      },
      AXUIElementCopyMultipleAttributeValues: (node: unknown, _keys: string[], _flags: number, out: unknown[]) => {
        out[0] = node
        return fault === 'missing' && node === controls[4] ? -25202 : 0
      }
    })
    const ObjC = { import() {}, bindFunction() {}, unwrap: (v: {text: string}) => v.text }
    // The native scan and System Events resolve the children at different times.
    if (swap) names.splice(240, 2, fault, 'Index')
    const elements = names.map((name, i) => ({
      role: () => fault === 'reordered' ? 'AXButton' : 'AXCheckBox',
      name: () => name, position: () => [i * 50, 0], size: () => [40, 20]
    }))
    const root = { uiElements: { 99: { uiElements: elements } } }
    return new Function('Application', 'ObjC', '$', 'Ref', 'root', `
      ${MAC_WINDOWS} ${MAC_CONTROLS} ${MAC_TREE}
      const result = enumerate(root,{pid:70,title:'Project'},['index'],10,Date.now()+1000,'');
      return {paths:result.elements.map(e => e.ref.path), truncated:result.truncated,
        unique:result.elements.map(e => e.ref.unique)};
    `)(() => ({}), ObjC, $, () => [], root)
  }

  test('materializes just the matching path among hundreds of controls', () => {
    expect(scan()).toEqual({ paths: [[99, 242]], truncated: false, unique: [true] })
  })
  test('an unreadable sibling or changed role cannot establish uniqueness', () => {
    expect(scan('missing')).toEqual({ paths: [[99, 242]], truncated: true, unique: [false] })
    expect(scan('reordered')).toEqual({ paths: [], truncated: true, unique: [] })
  })
  test('a same-role reorder cannot hide a duplicate, even when both labels match the query', () => {
    for (const replacement of ['Other', 'Index panel'] as const) {
      expect(scan(replacement)).toEqual({ paths: [[99, 242]], truncated: true, unique: [false] })
    }
  })
})

describe('retained macOS controls', () => {
  test('a stable native checkbox toggles once and stays open on retry', async () => {
    const { p, state, c } = fixture()
    const list = await p.uiTree(20, { name: 'index' })
    expect(list.truncated).toBeUndefined()
    const { id } = list.elements[0]!
    const before = state.enumerations
    const goal = { element: id, checked: true }
    expect(await Effect.runPromise(c.invoke(id, goal))).toBe('invoked')
    expect(await Effect.runPromise(verifyDetailed(c, goal, list.window))).toEqual({ verdict: 'verified' })
    expect(await Effect.runPromise(c.invoke(id, goal))).toBe('already set')
    expect(state.pressed).toBe(1)
    // Only window identity checks, no reads of the full UI collection.
    expect(state.enumerations - before).toBeLessThanOrEqual(6)
  })

  test('a lost AXPress reply never results in a fallback click or second press', async () => {
    const { p, state, c } = fixture()
    const { id } = (await p.uiTree(10, { name: 'index' })).elements[0]!
    state.lostReply = true
    await expect(Effect.runPromise(c.invoke(id))).rejects.toThrow('might have been delivered')
    await expect(Effect.runPromise(c.invoke(id))).rejects.toThrow('may already have been delivered')
    expect(state.pressed).toBe(1)
  })

  test('reacquires a unique identity after reflow and retains the new path', async () => {
    const { p, state } = fixture()
    const { id } = (await p.uiTree(10, { name: 'index' })).elements[0]!
    state.offset = 50
    expect(await p.elementState!(id)).toMatchObject({ x: 60, canPress: true })
    const before = state.enumerations
    state.supported = false
    expect((await p.elementState!(id))?.canPress).toBeUndefined()
    expect(state.enumerations - before).toBe(1)
  })

  for (const change of ['duplicate', 'changedId', 'malformed', 'sheet'] as const) {
    test('reflow rejects ' + change, async () => {
      const { p, state } = fixture()
      const { id } = (await p.uiTree(10, { name: 'index' })).elements[0]!
      state.offset = 50
      state[change] = true
      await expect(p.elementState!(id)).rejects.toThrow(change === 'malformed' ? 'incomplete' : 'stale')
      expect(state.pressed).toBe(0)
    })
  }

  test('incomplete scans cannot authorize a press or a guessed replacement', async () => {
    const { p, state } = fixture()
    state.malformed = true
    const list = await p.uiTree(10, { name: 'index' })
    expect(list.truncated).toBeTrue()
    const { id } = list.elements[0]!
    expect((await p.elementState!(id))?.canPress).toBeUndefined()
    state.offset = 50
    state.malformed = false
    await expect(p.elementState!(id)).rejects.toThrow('stale')
  })

  test('support disappearing between discovery and action cannot switch to mouse', async () => {
    const { p, state } = fixture()
    const { id } = (await p.uiTree(10, { name: 'index' })).elements[0]!
    const expected = await p.elementState!(id)
    state.supported = false
    await expect(p.invoke(id, expected!)).rejects.toThrow('stale')
    expect(state.pressed).toBe(0)
  })
})

describe('element verification evidence', () => {
  const expected = { element: 42, checked: true }
  const element = { id: 42, type: 'CheckBox', name: 'Index', x: 40, y: 20, width: 20, height: 20 }
  test('macOS allows a slow successful targeted read beyond 750 ms', async () => {
    const c = makeControl(fakePlatform({ name: 'macos', elementState: async () => {
      await sleep(810)
      return { ...element, checked: true }
    } }).p)
    expect(await Effect.runPromise(verifyDetailed(c, expected, fakeShot.window))).toEqual({ verdict: 'verified' })
  })
  test('distinguishes a timeout, missing reference, unavailable state, and observed mismatch', async () => {
    const result = async (elementState: Platform['elementState']) => {
      const c = makeControl(fakePlatform({ elementState }).p)
      return Effect.runPromise(verifyDetailed(c, expected, fakeShot.window, 20))
    }
    expect(await result(async () => { await sleep(40); return element })).toEqual({ verdict: 'unknown', reason: 'timeout' })
    expect(await result(async () => { throw new ElementLookupError('stale_reference', 'stale') })).toEqual({ verdict: 'unknown', reason: 'stale_reference' })
    expect(await result(async () => { throw Error('provider issue') })).toEqual({ verdict: 'unknown', reason: 'state_unavailable' })
    expect(await result(async () => element)).toEqual({ verdict: 'unknown', reason: 'state_unavailable' })
    expect(await result(async () => ({ ...element, checked: false }))).toEqual({ verdict: 'mismatch', reason: 'observed_mismatch' })
  })
})
