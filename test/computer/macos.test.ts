// The macOS tools are simulated. Process runner tests launch real child processes.
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { makeControl } from '../../src/main/computer/control'
import { type MacTool, makeMacPlatform, pngSize } from '../../src/main/computer/platform/macos'
import { DesktopInputError, type NativeStep } from '../../src/main/computer/platform/types'
import { runProcess } from '../../src/main/computer/platform/proc'

const OWN_PID = 4242

const pngHead = (width: number, height: number) => {
  const b = Buffer.alloc(24)
  b.writeUInt32BE(0x89504e47, 0)
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}
const jpeg = (width: number, height: number) => {
  const b = Buffer.alloc(24)
  b.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08])
  b.writeUInt16BE(height, 7)
  b.writeUInt16BE(width, 9)
  return b
}

type AXNode = Record<string, unknown>
const attributes = (values: AXNode) => ({ byName: (key: string) => ({ value: () => values[key] ?? null }) })
const children = (...nodes: AXNode[]) => ({count: nodes.length, objectAtIndex: (i: number) => nodes[i]})

// Execute the real JXA against a small System Events and Core Graphics model.
// The second monitor is one screen left and one screen above the primary.
const mac = (front: { name: string; pid: number; title: string }, scene?: (owner: AXNode) => AXNode) => {
  const runs: Array<{ cmd: string; args: string[]; script: string }> = []
  const state = {
    hitRole: 'AXSlider', hitName: 'Zoom', hitId: 'zoom-control', hitCost: 0, hitError: 0,
    axFault: '', windowReads: 0, windowCost: 0, tooltip: false, overlay: false, loseAfter: '',
    enumerated: 0, enumerationMs: 0, hitMs: 0, sheet: false, modal: false, toolRole: 'AXRadioButton', selectedTool: true, swapped: false, afterHover: () => {}, afterRelease: () => {},
    contents: undefined as undefined | ((owner: AXNode) => AXNode[]),
    front, ui: { count: 3, costMs: 1 }, x: 10, role: 'AXButton', secure: false, fieldValue: 'draft', closed: false,
    windowDocument: '', duplicateTitle: false, numbered: false, focusParent: (win: AXNode): AXNode | null => win,
    valueReads: 0, expanded: undefined as boolean | undefined,
    held: false, modifierFlags: 0, failRelease: false, events: [] as number[], flags: [] as number[], offset: 0, cursorX: 10,
    covered: false, secondary: false, refuse: false, raised: '', strokes: [] as string[], cancelAt: '', changed: false, focused: 0, focusIdentifier: '', enabled: true
  }

  const run: MacTool = async (cmd, args, input) => {
    const script = input ?? ''
    runs.push({ cmd, args, script })
    if (cmd === 'screencapture') {
      writeFileSync(args.at(-1)!, pngHead(2880, 1800))
      return ''
    }
    if (cmd === 'sips') {
      const at = args.indexOf('--resampleWidth')
      const width = at < 0 ? 2880 : Number(args[at + 1])
      writeFileSync(args.at(-1)!, jpeg(width, Math.round((1800 * width) / 2880)))
      return ''
    }
    if (cmd !== 'osascript') throw new Error(`unexpected tool ${cmd}`)
    let clock = Date.now()
    // Simulate a dead helper, including no more native calls from finally.
    let dead = false
    const button = (i: number, owner: AXNode) => ({
      uiElements: () => [],
      role: () => { clock += state.ui.costMs; return state.role },
      attributes: attributes({ AXSelected: state.selectedTool, AXExpanded: state.expanded, AXIdentifier: state.focusIdentifier,
        get AXParent() { return state.focusParent(owner) }, AXSubrole: state.secure ? 'AXSecureTextField' : '' }),
      name: () => state.changed ? 'different' : `Button ${i}`,
      position: () => [state.x, 30 * i],
      size: () => [80, 24],
      subrole: () => state.secure ? 'AXSecureTextField' : '',
      get value() { return () => { state.valueReads++; return state.fieldValue } },
      set value(next: string | (() => string)) { state.fieldValue = String(next) },
      actions: { byName: (name: string) => ({ perform: () => { state.strokes.push(name) } }) },
      enabled: () => state.enabled
    })
    const win = (title: string, index: number) => ({
      role: () => 'AXWindow',
      name: () => title,
      attributes: attributes({ AXDocument: state.windowDocument, AXWindowNumber: state.numbered ? 13 + index : null,
        get AXModal() { return state.modal } }),
      position: () => {
        state.windowReads++
        clock += state.windowCost
        return state.secondary ? [-1400, -800] : [state.offset, 0]
      },
      size: () => [1200, 700],
      sheets: () => state.sheet ? [{}] : [],
      uiElements() { return this.entireContents() },
      entireContents() {
        state.enumerated++
        clock += state.enumerationMs
        return state.contents?.(this).map(el => ({uiElements: () => [], ...el})) ??
          Array.from({ length: state.ui.count }, (_, i) => button(i, this))
      },
      actions: { byName: () => ({ perform: () => {
        if (state.refuse) return
        state.front = { ...notes, title }
        state.raised = title
      } }) }
    })
    const app = (pid: number, name: string, titles: string[]) => {
      const windows = titles.map(win)
      return {
        name: () => name, unixId: () => pid,
        windows: Object.assign(() => windows, windows),
        attributes: { byName: (key: string) => ({ value: () => key === 'AXFocusedUIElement' ? button(state.focused, windows[0]!) : null }) }
      }
    }
    const open = state.closed ? [] : ['Shopping', state.duplicateTitle ? 'Shopping' : 'Travel']
    const ext = app(77, 'Notes', state.front.title === 'Travel' ? open.reverse() : open)
    const own = app(OWN_PID, 'Tomo', ['Tomo'])
    const Application = () => ({
      processes: { whose: (query: { frontmost?: boolean; unixId?: number }) => () =>
        query.frontmost ? [state.front.pid === OWN_PID ? own : ext] :
          query.unixId ? [query.unixId === 77 ? ext : own] : [own, ext] },
      keystroke: (value: string, options?: object) => {
        state.strokes.push(options ? 'Cmd+A' : value)
        if (state.cancelAt === 'typing' && !options) void p.cancel!()
        if (state.cancelAt === 'selection' && options) void p.cancel!()
        if (state.cancelAt === 'focus') state.focused = 1
      }
    })
    const frame = (x: number, y: number) => ({ frame: { origin: { x, y }, size: { width: 1440, height: 900 } } })
    // Fake the native AX boundary, leaving the production lookup, ancestor
    // walk, budget, hover, cancellation marker and press logic intact.
    const axWindow = {AXPosition: {x: 0, y: 0}, AXSize: {width: 1200, height: 700}}
    const panel = {...axWindow, AXWindow: axWindow, AXRole: 'AXGroup', AXTitle: 'Inspector', AXParent: axWindow}
    const row = state.hitRole === 'AXButton'
      ? {...panel, AXRole: 'AXToolbar', AXTitle: 'Timeline tools', AXParent: panel}
      : {...panel, AXRole: 'AXRow', AXTitle: 'Transform', AXParent: panel}
    const hit = scene?.(axWindow) ?? {
      AXRole: state.hitRole, AXTitle: state.hitName, AXEnabled: true, AXWindow: axWindow, AXIdentifier: state.hitId,
      AXPosition: {x: 0, y: 0}, AXSize: {width: 100, height: 20}, AXParent: row
    }
    const tool = {
      AXRole: state.toolRole, AXTitle: 'Selection', AXEnabled: true, AXWindow: axWindow, AXIdentifier: 'tool',
      AXPosition: {x: 120, y: 0}, AXSize: {width: 20, height: 20}, AXParent: row,
      get AXValue() { return state.toolRole === 'AXButton' || state.selectedTool ? 1 : 0 },
      get AXSelected() { return state.selectedTool }
    }
    type Out = {0?: unknown}
    const $ = {
      AXUIElementCreateSystemWide: () => ({}),
      AXUIElementCreateApplication: () => ['focus','partial'].includes(state.axFault) ? {} :
        {get AXFocusedWindow() { return state.axFault === 'owner' ? {...axWindow} : axWindow }},
      AXUIElementCopyElementAtPosition: (_: unknown, _x: number, _y: number, out: Out) => {
        clock += state.hitCost
        state.hitMs += state.hitCost
        out[0] = _x === 130 ? tool : state.swapped ? {...hit} : hit
        return state.hitError
      },
      AXUIElementCopyAttributeValue: (el: Record<string, unknown>, key: string, out: Out) => {
        if (el === hit && key === 'AXWindow' && state.axFault === 'window') return -25212
        if (el === axWindow && key === 'AXSize' && state.axFault === 'bounds') return -25205
        if (el === axWindow && key === 'AXPosition' && state.axFault === 'partial') { out[0] = {x:42,y:0}; return 0 }
        if (!(key in el)) return -25205
        out[0] = el[key]
        return 0
      },
      AXUIElementIsAttributeSettable: (el: AXNode, key: string, out: Out) => {
        if (key !== 'AXFocused' || !('focusable' in el)) return -25205
        out[0] = el.focusable
        return 0
      },
      AXUIElementCopyActionNames: (el: AXNode, out: Out) => {
        if (typeof el.actionError === 'number') return el.actionError
        out[0] = el.actions ?? (el.AXRole === 'AXButton' ? ['AXPress'] : el.AXRole === 'AXSlider' ? ['AXIncrement','AXDecrement'] : [])
        return 0
      },
      AXUIElementGetPid: (el: AXNode, out: Out) => { out[0] = el.pid ?? 77; return 0 },
      NSMutableData: { dataWithLength: (length: number) => ({mutableBytes: new Uint8Array(length)}) },
      AXValueGetValue: (value: Record<string, number>, _type: number, out: Uint8Array) => {
        out.set(new Uint8Array(new Float64Array(Object.values(value)).buffer))
        return true
      },
      CFEqual: (a: unknown, b: unknown) => a === b,
      NSEvent: { doubleClickInterval: 0.5 },
      NSData: { data: new Uint8Array() },
      NSDictionary: { dictionary: {} },
      NSWorkspace: { sharedWorkspace: { frontmostApplication: { processIdentifier: state.front.pid } } },
      NSFileManager: { defaultManager: {
        fileExistsAtPath: existsSync,
        createFileAtPathContentsAttributes: (path: string, data: Uint8Array, attributes: object) => {
          if (!(data instanceof Uint8Array) || !attributes) throw Error('Invalid Foundation arguments')
          if (dead) throw Error('dead')
          writeFileSync(path, '')
          return true
        },
        removeItemAtPathError: (path: string) => { rmSync(path); return true }
      } },
      CGEventSourceButtonState: () => state.held,
      CGEventSourceFlagsState: (source: number) => source === 0 ? state.modifierFlags : NaN,
      CGEventGetLocation: () => ({ x: state.cursorX, y: 10 }),
      CGEventCreate: () => ({}),
      CGPointMake: (x: number, y: number) => ({ x, y }),
      CGEventCreateMouseEvent: (_: unknown, t: number) => t,
      CGEventSetIntegerValueField: () => {},
      CGEventSetFlags: (_: number, flags: number) => { state.flags.push(flags) },
      CGEventPost: (_: number, t: number) => {
        if (dead) throw Error('dead')
        if (t === 5 && state.loseAfter === 'request') { dead = true; throw Error('helper terminated') }
        state.events.push(t)
        if (t === 5) state.afterHover()
        if (t === 1) state.held = true
        if (t === 2 && state.failRelease) { state.failRelease = false; throw new Error('release failed') }
        if (t === 2) { state.held = false; state.afterRelease() }
        if (t === 1 && state.cancelAt === 'press') void p.cancel!()
        if (t === 5 && state.cancelAt === 'move') state.offset++
        if (t === 2 && state.cancelAt === 'click') void p.cancel!()
        if ((t === 5 && state.loseAfter === 'hover') || (t === 1 && state.loseAfter === 'down')) dead = true
      },
      NSScreen: { screens: { count: 2, objectAtIndex: (i: number) => i ? frame(-1440, 900) : frame(0, 0) } },
      CGWindowListCopyWindowInfo: () => [...(state.tooltip || state.overlay ? [{
        kCGWindowNumber: 22, kCGWindowOwnerPID: 77, kCGWindowLayer: 5,
        kCGWindowBounds: { X: 0, Y: state.tooltip ? 20 : 0, Width: 150, Height: 50 }
      }] : []), {
        kCGWindowNumber: 13, kCGWindowOwnerPID: state.covered ? 99 : 77, kCGWindowName: 'Shopping', kCGWindowLayer: 0,
        kCGWindowBounds: { X: 0, Y: 0, Width: 1200, Height: 700 }
      }]
    }
    const ObjC = { import: () => {}, bindFunction: () => {}, unwrap: (x: unknown) => x, castRefToObject: (x: unknown) => x, deepUnwrap: (x: unknown) => x }
    const out = new Function('Application', 'Date', 'ObjC', '$', 'delay', 'Ref', `${script}; return run()`)(Application, { now: () => clock }, ObjC, $, () => {}, () => ({}))
    if (dead) throw Error('helper terminated')
    if (state.loseAfter === 'ack' && out.includes('"complete":true')) return ''
    return out
  }
  const p = makeMacPlatform({ ownerPid: OWN_PID, run })
  return { p, runs, state }
}
const notes = { name: 'Notes', pid: 77, title: 'Shopping' }
const ownApp = { name: 'Tomo', pid: OWN_PID, title: 'Tomo' }

// The simulated AX provider can mutate a supporting node on hover while
// returning the very same topmost element and window.
type Mount = { doc: AXNode; wrapper: AXNode; editor: AXNode; panel: AXNode }
const drawing = (kind: 'palette' | 'canvas' | 'radio' | 'checkbox' | 'timeline' | 'undo', change = '',
  mount?: (root: Mount) => void) => {
  let mutate = (_: string) => {}
  const fixture = mac(notes, owner => {
    const node = (parent: AXNode, role: string, name: string, id: string, x = 0, width = 180): AXNode => ({
      AXParent: parent, AXWindow: owner, AXRole: role, AXTitle: name, AXIdentifier: id, AXEnabled: true,
      AXPosition: {x, y: 0}, AXSize: {width, height: 24}
    })
    const doc = node(owner, 'AXWebArea', '', 'doc')
    const panel = node(doc, 'AXGroup', 'Object properties', 'panel')
    if (kind === 'undo') {
      panel.AXRole = 'AXToolbar'
      panel.AXTitle = 'Drawing tools'
    }
    if (mount) {
      const wrapper = node(doc, 'AXGroup', '', 'wrapper')
      const editor = node(wrapper, 'AXGroup', 'Workspace', 'editor')
      for (const item of [doc,wrapper,editor]) item.AXSize = {width:900,height:600}
      wrapper.actions = ['AXPress']
      wrapper.AXFocused = false
      wrapper.focusable = false
      editor.focusable = true
      panel.AXParent = editor
      mount({doc,wrapper,editor,panel})
    }
    if (kind === 'undo') return node(panel, 'AXButton', 'Undo', 'undo', 0, 24)
    if (kind === 'timeline') {
      panel.AXRole = 'AXToolbar'
      panel.AXTitle = 'Timeline tools'
      panel.AXSelectedChildren = children({ AXRole: 'AXRadioButton', AXTitle: 'Selection' })
      const surface = node(panel, 'AXGroup', 'Timeline', 'timeline')
      if (change === 'leaf' || change === 'focusable-leaf') {
        surface.focusable = change === 'focusable-leaf'
        return surface
      }
      const clip = node(surface, 'AXImage', 'Clip', 'clip', 50, 40)
      surface.AXChildren = children(clip)
      if (change === 'action') clip.actions = ['AXPress']
      if (change === 'overlap') clip.AXPosition = {x: 0, y: 0}
      if (change === 'nested') clip.AXChildren = children(node(clip, 'AXButton', 'Send', 'send'))
      return surface
    }
    if (kind === 'palette') {
      const row = node(panel, 'AXGroup', '', 'row')
      row.AXModal = true
      const item = node(row, 'AXButton', '#a5d8ff', 'blue', 0, 24)
      const picker = node(row, 'AXButton', 'Fill color', 'fill', 90, 24)
      picker.AXExpanded = false
      row.AXChildren = children(picker, item)
      if (change.startsWith('grouped')) {
        const strip = node(row, 'AXGroup', '', 'strip', 0, 80)
        item.AXParent = strip
        strip.AXChildren = children(item, node(strip, 'AXButton', '#ffffff', 'white', 32, 24))
        row.AXChildren = children(strip, picker)
        if (change === 'grouped-action') strip.actions = ['AXPress']
        if (change === 'grouped-expanded') picker.AXExpanded = true
        if (change === 'grouped-modal') strip.AXModal = true
        if (change === 'grouped-missing') row.AXChildren = children(picker)
      }
      mutate = mode => {
        if (mode === 'sheet') row.AXRole = 'AXSheet'
        if (mode === 'dialog') row.AXSubrole = 'AXDialog'
        if (mode === 'changed-modal') row.AXModal = false
        if (mode === 'action') panel.actions = ['AXPress']
        if (mode === 'expanded') picker.AXExpanded = true
        if (mode === 'unknown') delete picker.AXExpanded
        if (mode === 'hidden') picker.AXHidden = true
        if (mode === 'foreign') picker.pid = 78
        if (mode === 'replaced') row.AXChildren = children({...picker},item)
        if (mode === 'overlap') picker.AXPosition = item.AXPosition
        if (mode === 'wrong-panel') panel.AXTitle = 'Account'
        if (mode === 'unrelated') picker.AXTitle = 'Pay'
        if (mode === 'other-row') picker.AXTitle = 'Stroke'
        if (mode === 'extra') row.AXChildren = children(item, picker, node(row,'AXButton','Send','send',60,24))
        if (mode === 'missing') row.AXChildren = children(picker)
        if (mode === 'no-picker' || mode === 'strip') {
          row.AXChildren = children(item)
          row.AXModal = mode !== 'strip'
          panel.AXRole = 'AXToolbar'
        }
      }
      mutate(change)
      return item
    }
    const surface = node(panel, kind === 'canvas' ? 'AXImage' : 'AXGroup', kind === 'canvas' ? '' : 'Rectangle — R', 'outer')
    const child = kind === 'canvas'
      ? node(surface, 'AXStaticText', 'Drawing canvas', 'fallback')
      : node(surface, kind === 'radio' ? 'AXRadioButton' : 'AXCheckBox', 'Rectangle', 'inner', 24, 12)
    if (kind !== 'canvas') child.actions = ['AXPress']
    surface.AXChildren = children(child)
    mutate = mode => {
      if (mode === 'action') {
        if (kind === 'canvas') child.actions = ['AXPress']
        else surface.actions = ['AXPress']
      }
      if (mode === 'pressable' || mode === 'no-document') surface.actions = ['AXPress']
      if (mode === 'no-document') panel.AXParent = owner
      if (mode === 'extra') surface.AXChildren = children(child, {...child, AXIdentifier:'other'})
      if (mode === 'changed') child.AXIdentifier = 'changed'
      if (mode === 'replaced') surface.AXChildren = children({...child})
      if (mode === 'wrong') child.AXTitle = 'Other'
      if (mode === 'hidden') child.AXHidden = true
      if (mode === 'disabled') child.AXEnabled = false
      if (mode === 'foreign') child.pid = 78
      if (mode === 'outside') child.AXPosition = {x: 190, y: 0}
      if (mode === 'modal') child.AXModal = true
      if (mode === 'nested') child.AXChildren = children(node(child, 'AXLink', 'Send', 'send'))
      if (mode === 'unsupported') child.actionError = -25206
      if (mode === 'fault') child.actionError = -25204
    }
    mutate(change)
    return surface
  })
  return {...fixture, hover: (mode: string) => { fixture.state.afterHover = () => mutate(mode) }}
}

describe('macOS editor structures', () => {
  for (const [kind,change,id] of [
    ['palette','grouped','blue'], ['canvas','pressable','outer'], ['radio','','inner'], ['undo','','undo']
  ] as const) {
    test(kind + ' accepts one nonfocusable document wrapper and retains its AX reference', async () => {
      let root: Mount
      const {p,state} = drawing(kind,change,nodes => { root = nodes })
      await Effect.runPromise(makeControl(p).click(10,10,'left',1))
      expect(state.events).toEqual([5,1,2])
      expect(state.enumerated).toBe(0)
      state.events.length = 0
      const hit = await p.pointAt!(10,10,500,'click')
      expect(hit?.control?.nativeId).toBe(id)
      state.afterHover = () => { root.editor.AXParent = {...root.wrapper} }
      await expect(p.click(10,10,'left',1,[],hit!.control!.hitId)).rejects.toThrow('target_changed')
      expect(state.events).toEqual([5])
    })
  }
  const unsafe: Record<string, (root: Mount) => void> = {
    named: ({wrapper}) => { wrapper.AXTitle = 'Apply' },
    focused: ({wrapper}) => { wrapper.AXFocused = true },
    focusable: ({wrapper}) => { wrapper.focusable = true },
    unknown: ({wrapper}) => { delete wrapper.focusable },
    modal: ({wrapper}) => { wrapper.AXModal = true },
    expandable: ({wrapper}) => { wrapper.AXExpanded = false },
    actions: ({wrapper}) => { wrapper.actions = ['AXPress','AXShowMenu'] },
    button: ({editor}) => { editor.AXRole = 'AXButton' },
    link: ({wrapper}) => { wrapper.AXRole = 'AXLink' },
    toolbar: ({panel}) => { panel.actions = ['AXPress'] },
    inner: ({editor}) => { editor.actions = ['AXPress'] },
    nested: ({wrapper,doc}) => { wrapper.AXParent = {...doc,AXRole:'AXGroup',AXParent:doc} },
    missing: ({wrapper,doc}) => { wrapper.AXParent = doc.AXParent },
    identity: ({doc}) => { delete doc.AXIdentifier },
    small: ({wrapper,editor}) => { wrapper.AXSize = editor.AXSize = {width:200,height:100} },
    offset: ({editor}) => { editor.AXPosition = {x:1,y:0} },
    foreign: ({wrapper}) => { wrapper.pid = 78 },
    process: ({doc}) => { doc.pid = 78 },
    window: ({editor}) => { editor.AXWindow = {} }
  }
  for (const [change,mutate] of Object.entries(unsafe)) {
    test('Undo rejects an unsafe document wrapper before input, ' + change, async () => {
      const {p,state} = drawing('undo','',mutate)
      const hit = await p.pointAt!(10,10,500,'click')
      expect(hit?.control).toBeNull()
      expect(hit?.reason).toBeTruthy()
      expect(state.events).toEqual([])
    })
  }
  test('hover changes to document evidence stop the click even if the target is unchanged', async () => {
    for (const mode of ['action','document','bounds','focusable']) {
      let root: Mount
      const {p,state} = drawing('canvas','pressable',nodes => { root = nodes })
      state.afterHover = () => {
        if (mode === 'action') root.wrapper.actions = []
        if (mode === 'document') root.doc.AXIdentifier = 'other'
        if (mode === 'bounds') root.doc.AXSize = root.wrapper.AXSize = root.editor.AXSize = {width:901,height:600}
        if (mode === 'focusable') root.wrapper.focusable = true
      }
      const hit = await p.pointAt!(10,10,500,'click')
      await expect(p.click(10,10,'left',1,[],hit!.control!.hitId)).rejects.toThrow()
      expect(state.events).toEqual([5])
    }
  })
  test('a verified wrapper admits an inert leaf only when it cannot focus', async () => {
    const {p,state} = drawing('timeline','leaf',() => {})
    await Effect.runPromise(makeControl(p).click(10,10,'left',1))
    expect(state.events).toEqual([5,1,2])
    const unsafe = drawing('timeline','focusable-leaf',() => {})
    expect(await unsafe.p.pointAt!(10,10,500,'click')).toMatchObject({control:null,reason:'unsafe_ancestor'})
  })
  test('a passive group cannot borrow the document wrapper press', async () => {
    const {p,state} = drawing('timeline','',() => {})
    expect(await p.pointAt!(10,10,500,'click')).toMatchObject({control:null,reason:'unsafe_ancestor'})
    expect(state.events).toEqual([])
  })
  test('a pressable canvas needs inert fallback text and a document', async () => {
    const {p, state} = drawing('canvas', 'pressable')
    const hit = await p.pointAt!(10,10,500,'click')
    expect(hit?.control).toMatchObject({type:'Canvas',name:'Drawing canvas',actions:['Press']})
    await p.click(10,10,'left',1,[],hit!.control!.hitId)
    expect(state.events).toEqual([5,1,2])
    const missing = drawing('canvas','no-document')
    expect(await missing.p.pointAt!(10,10,500,'click')).toMatchObject({reason:'unsafe_ancestor'})
    expect(missing.state.events).toEqual([])
  })
  test('ordinary buttons and unnamed passive leaves need no editor or toolbar role', async () => {
    for (const role of ['AXButton','AXGroup','AXImage','AXCustom']) {
      const {p,state} = mac(notes, owner => ({
        AXRole:role, AXTitle: role === 'AXButton' ? 'Rectangle' : '', AXIdentifier:'leaf',
        AXEnabled:true, AXPosition:{x:0,y:0}, AXSize:{width:180,height:24},
        AXWindow:owner, AXParent:{...owner,AXWindow:owner,AXParent:owner,AXRole:'AXGroup'},
        actionError: role === 'AXButton' ? undefined : -25206
      }))
      const hit = await p.pointAt!(10,10,500,'click')
      expect(hit?.control).toMatchObject({type:role.slice(2),actions:role === 'AXButton' ? ['Press'] : []})
      await p.click(10,10,'left',1,[],hit!.control!.hitId)
      expect(state.events).toEqual([5,1,2])
    }
  })
  test('a passive leaf cannot activate an enclosing group on hover', async () => {
    let group: AXNode
    const {p,state} = mac(notes, owner => {
      group = {...owner, AXWindow:owner, AXParent:owner, AXRole:'AXGroup'}
      return {AXRole:'AXImage', AXIdentifier:'leaf', AXEnabled:true, AXWindow:owner, AXParent:group,
        AXPosition:{x:0,y:0}, AXSize:{width:180,height:24}}
    })
    const hit = await p.pointAt!(10,10,500,'click')
    state.afterHover = () => { group.actions = ['AXPress'] }
    await expect(p.click(10,10,'left',1,[],hit!.control!.hitId)).rejects.toThrow('unsafe_ancestor')
    expect(state.events).toEqual([5])
  })
  for (const role of ['AXPopUpButton', 'AXMenuButton']) {
    test(role + ' accepts the model-selected click across native menu actions', async () => {
      for (const [name, actions] of [
        ['Sort by', ['AXShowMenu']], ['Sort order', ['AXShowMenu']],
        ['Sort order', ['AXPress']], ['Sort order', ['AXPress', 'AXShowMenu']]
      ] as const) {
        const {p, state} = mac(notes, owner => ({
          AXRole: role, AXTitle: name, AXIdentifier: 'menu', AXEnabled: true, actions,
          AXPosition: {x:0,y:0}, AXSize: {width:100,height:20}, AXWindow: owner, AXParent: owner
        }))
        await Effect.runPromise(makeControl(p).click(10,10,'left',1))
        expect(state.events).toEqual([5,1,2])
        expect(state.enumerated).toBe(0)
      }
    })
  }
  test('a passive swatch group beside a collapsed picker resolves as one inline palette', async () => {
    for (const change of ['grouped','grouped-action','grouped-expanded','grouped-modal','grouped-missing']) {
      const {p, state} = drawing('palette', change)
      const hit = await p.pointAt!(10,10,500,'click')
      expect(!!hit?.control).toBe(change === 'grouped')
      expect(state.events).toEqual([])
    }
  })
  test('a nonmodal swatch strip can use a verified toolbar without a picker', async () => {
    const {p, state} = drawing('palette','strip')
    await Effect.runPromise(makeControl(p).click(10,10,'left',1))
    expect(state.events).toEqual([5,1,2])
  })
  test('a named timeline can contain inert thumbnails outside the verified hit', async () => {
    for (const change of ['', 'action', 'overlap', 'nested']) {
      const {p, state} = drawing('timeline', change)
      const hit = await p.pointAt!(10,10,500,'click')
      expect(!!hit?.control).toBe(!change)
      expect(state.events).toEqual([])
    }
  })
  test('unsupported actions on passive fallback text do not hide the canvas', async () => {
    const {p, state} = drawing('canvas', 'unsupported')
    await Effect.runPromise(makeControl(p).click(10,10,'left',1))
    expect(state.events).toEqual([5,1,2])
  })
  for (const kind of ['palette','canvas','radio','checkbox'] as const) {
    test(kind + ' binds the supporting controls and delivers one verified press', async () => {
      const {p, state} = drawing(kind)
      const hit = await p.pointAt!(10,10,500,'click')
      const expected = {
        palette: {type:'Button', name:'#a5d8ff', nativeId:'blue', ancestors:[
          {type:'InlinePalette',name:'Fill color'}, {type:'Group',name:'Object properties'}, {type:'Document',name:''}
        ]},
        canvas: {type:'Canvas', name:'Drawing canvas', nativeId:'outer'},
        radio: {type:'RadioButton', name:'Rectangle — R', nativeId:'inner', width:180},
        checkbox: {type:'CheckBox', name:'Rectangle — R', nativeId:'inner', width:180}
      }
      expect(hit?.control).toMatchObject(expected[kind])
      await Effect.runPromise(makeControl(p).click(10,10,'left',1))
      expect(state.events).toEqual([5,1,2])
      expect(state.enumerated).toBe(0)
    })
    test(kind + ' yields no semantic hit for ambiguous structure', async () => {
      const cases = kind === 'palette' ? ['expanded','unknown','unrelated','dialog','sheet','overlap','missing','no-picker']
        : ['wrong','outside','disabled','modal','fault', kind === 'canvas' ? 'nested' : 'unsupported']
      for (const change of [...cases,'extra','hidden','foreign','action']) {
        const {p, state} = drawing(kind,change)
        const hit = await p.pointAt!(10,10,500,'click')
        expect(hit?.control, change).toBeNull()
        expect(state.events).toEqual([])
      }
    })
    test(kind + ' blocks a change to a supporting control during hover', async () => {
      for (const mode of kind === 'palette' ? ['expanded','other-row','replaced','changed-modal'] : ['changed','replaced']) {
        const {p, state, hover} = drawing(kind)
        hover(mode)
        const hit = await p.pointAt!(10,10,500,'click')
        await expect(p.click(10,10,'left',1,[],hit!.control!.hitId)).rejects.toThrow()
        expect(state.events).toEqual([5])
      }
    })
  }
})

describe('macOS native point lookup', () => {
  test('incomplete AX window evidence can use a separately checked pixel click, conflicting evidence cannot', async () => {
    for (const fault of ['window', 'focus', 'bounds', 'owner', 'partial']) {
      const { p, state } = mac(notes)
      state.axFault = fault
      const steps: NativeStep[] = []
      const hit = await p.pointAt!(10, 10, 500, 'click', step => steps.push(step))
      const conflict = fault === 'owner' || fault === 'partial'
      expect(hit?.reason).toBe(conflict ? 'target_changed' : 'missing_identity')
      expect(steps.at(-1)).toMatchObject({phase:'lookup', path:'ax', cause:fault === 'partial' ? 'geometry' : conflict ? 'owner' : 'missing_window'})
      const result = await Effect.runPromise(Effect.result(makeControl(p).click(10, 10, 'left', 1)))
      expect(result._tag).toBe(conflict ? 'Failure' : 'Success')
      expect(state.events).toEqual(conflict ? [] : [5, 1, 2])
    }
  })

  test('one fresh window description per click phase, a nearby tooltip and hover highlight leave the target intact', async () => {
    for (const path of ['ax', 'pixel']) {
      const { p, state } = mac(notes)
      const steps: NativeStep[] = []
      await p.restoreFocus()
      const hitId = path === 'ax' ? (await p.pointAt!(10, 10, 500, 'click'))!.control!.hitId : undefined
      state.windowCost = 20
      state.windowReads = 0
      state.afterHover = () => { state.tooltip = true; state.selectedTool = false }
      await p.click(10, 10, 'left', 2, [], hitId, undefined, undefined, step => steps.push(step))
      expect(state.windowReads).toBe(3)
      expect(state.events).toEqual([5, 1, 2, 1, 2])
      expect(steps.filter(s => s.phase === 'window').map(s => s.elapsedMs)).toEqual([20,20,20])
      expect(steps.filter(s => s.phase === 'down').map(s => s.ordinal)).toEqual([1,2])
      expect(steps.every(s => s.path === path && !s.cause)).toBe(true)
      expect(JSON.stringify(steps)).not.toMatch(/Shopping|Notes|zoom-control|pid|signature/)
    }
  })

  test('pixel delivery identifies an obscuring same-app overlay, pointer drift or held button before pressing', async () => {
    for (const cause of ['obscured','pointer','held','owner','geometry','modal']) {
      const { p, state } = mac(notes)
      const steps: NativeStep[] = []
      await p.restoreFocus()
      state.afterHover = () => {
        if (cause === 'obscured') state.overlay = true
        if (cause === 'pointer') state.cursorX++
        if (cause === 'held') state.held = true
        if (cause === 'owner') state.front = ownApp
        if (cause === 'geometry') state.offset++
        if (cause === 'modal') state.sheet = true
      }
      await expect(p.click(10, 10, 'left', 1, [], undefined, undefined, undefined, step => steps.push(step)))
        .rejects.toThrow('target_changed')
      expect(steps.at(-1)).toMatchObject({phase:'check', ordinal:1, path:'pixel', cause})
      expect(state.events).toEqual([5])
    }
  })

  test('helper death before down is distinguishable from losing the press or the acknowledgement after release', async () => {
    for (const loseAfter of ['hover', 'down', 'ack']) {
      const { p, state } = mac(notes)
      const steps: NativeStep[] = []
      state.loseAfter = loseAfter
      await p.restoreFocus()
      const error = await p.click(10, 10, 'left', 1, [], undefined, undefined, undefined, step => steps.push(step)).catch(e => e)
      if (loseAfter === 'hover') expect(error).toBeInstanceOf(DesktopInputError)
      else {
        expect(error).not.toBeInstanceOf(DesktopInputError)
        expect(error.message).toContain('may have been delivered')
      }
      expect(steps.at(-1)).toMatchObject({phase:loseAfter === 'ack' ? 'up' : loseAfter, path:'pixel', cause:'helper_failed'})
      expect(state.events).toEqual(loseAfter === 'hover' ? [5] : [5,1,2])
      expect(state.held).toBe(false)
    }
  })

  test('a physical row click without AX identity rechecks sheets after hover', async () => {
    for (const sheet of [false, true]) {
      const { p, state } = mac(notes)
      state.contents = () => [{
        role: () => 'AXRow', name: () => 'Clip', attributes: attributes({}),
        position: () => [40, 0], size: () => [80, 20], enabled: () => true
      }]
      state.hitRole = 'AXButton'
      state.hitId = ''
      state.afterHover = () => { state.cursorX = 80; state.sheet = sheet }
      const c = makeControl(p)
      const row = (await Effect.runPromise(c.uiTree(10))).elements[0]!
      expect(row.nativeId).toBeUndefined()
      const result = await Effect.runPromise(Effect.result(c.invoke(row.id)))
      if (sheet) expect(result).toMatchObject({ failure: { decision: { reason: 'target_changed' } } })
      else expect(result).toMatchObject({ _tag: 'Success', success: 'clicked' })
      expect(state.events).toEqual(sheet ? [5] : [5, 1, 2])
    }
  })

  for (const loss of ['interval', 'ack', 'down', 'hover', 'request'] as const) {
    test(`pointer tracking after ${loss} distinguishes Tomo movement from a takeover`, async () => {
      for (const userMoved of [false, true]) {
        const { p, state } = mac(notes)
        const c = makeControl(p)
        const click = (x: number, count = 1) => Effect.runPromise(Effect.result(c.click(x, 10, 'left', count)))
        expect((await click(10))._tag).toBe('Success')
        state.afterHover = () => { state.cursorX = 80 }
        if (loss === 'interval') state.afterRelease = () => { state.windowCost = 600 }
        else state.loseAfter = loss
        const uncertain = loss !== 'hover' && loss !== 'request'
        const count = loss === 'interval' ? 2 : 1
        expect(await click(80, count)).toMatchObject({ failure: {
          decision: { reason: uncertain ? 'uncertain_delivery' : 'provider_failed' }
        } })
        state.loseAfter = ''
        state.windowCost = 0
        state.afterRelease = () => {}
        if (uncertain) {
          await Effect.runPromise(c.screenshot())
          expect(await click(80, count)).toMatchObject({ failure: { decision: { reason: 'repeat_blocked' } } })
        }
        await Effect.runPromise(c.screenshot(true))
        // A move back to the previous point must also be detected.
        if (userMoved) state.cursorX = loss === 'request' ? 160 : 10
        const next = await click(80, count)
        if (userMoved) expect(next).toMatchObject({ failure: { _tag: 'UserTookOver' } })
        else expect(next._tag).toBe('Success')
        expect(c.paused()).toBe(userMoved)
      }
    })
  }

  test('repeat presses recheck a retained AX window even when System Events would miss the interval', async () => {
    for (const change of ['none', 'sheet', 'modal', 'geometry', 'owner', 'covered'] as const) {
      const { p, state } = mac(notes, owner => {
        Object.assign(owner, { AXTitle: notes.title, AXModal: false, AXSubrole: 'AXStandardWindow', AXChildren: children() })
        state.afterRelease = () => {
          state.windowCost = 600
          if (change === 'sheet') owner.AXChildren = children({ AXRole: 'AXSheet' })
          if (change === 'modal') owner.AXModal = true
          if (change === 'geometry') owner.AXPosition = { x: 12, y: 0 }
          if (change === 'owner') state.axFault = 'owner'
          if (change === 'covered') state.covered = true
        }
        return {}
      })
      await p.restoreFocus()
      const click = p.click(10, 10, 'left', 2)
      if (change === 'none') await click
      else await expect(click).rejects.toThrow('may have been delivered')
      expect(state.events).toEqual(change === 'none' ? [5,1,2,1,2] : [5,1,2])
    }
  })

  test('expired double-click interval reports a partial gesture without sending a detached second click', async () => {
    const { p, state } = mac(notes)
    const steps: NativeStep[] = []
    await p.restoreFocus()
    state.afterRelease = () => { state.windowCost = 600 }
    await expect(p.click(10, 10, 'left', 2, [], undefined, undefined, undefined, step => steps.push(step)))
      .rejects.toThrow('may have been delivered')
    expect(steps.at(-1)).toMatchObject({phase:'check', ordinal:2, cause:'interval'})
    expect(state.events).toEqual([5,1,2])
  })

  test('a timeout or cancellation in the final window check sends no down event', async () => {
    for (const cause of ['timeout','cancelled']) {
      const { p, state } = mac(notes)
      const steps: NativeStep[] = []
      await p.restoreFocus()
      state.afterHover = () => {
        if (cause === 'timeout') state.windowCost = 4000
        else void p.cancel!()
      }
      await expect(p.click(10, 10, 'left', 1, [], undefined, undefined, undefined, step => steps.push(step)))
        .rejects.toThrow(cause === 'timeout' ? 'budget_exhausted' : 'Cancelled')
      expect(steps.at(-1)).toMatchObject({phase:'check', ordinal:1, cause})
      expect(state.events).toEqual([5])
    }
  })

  for (const sheet of [false, true]) {
    test('points without AX identity accept a stable window or existing sheet, sheet=' + sheet, async () => {
      const { p, state } = mac(notes)
      state.hitRole = 'AXButton'
      state.hitId = ''
      state.sheet = sheet
      expect(await p.pointAt!(10, 10, 500, 'click')).toMatchObject({ control: null, reason: 'missing_identity' })
      await Effect.runPromise(makeControl(p).click(10, 10, 'left', 3))
      expect(state.events).toEqual([5, 1, 2, 1, 2, 1, 2])
    })
  }

  for (const change of ['covered', 'sheet', 'modal'] as const) {
    test('clicks without AX identity recheck ' + change + ' after hover and between presses', async () => {
      for (const timing of ['afterHover', 'afterRelease'] as const) {
        const { p, state } = mac(notes)
        state.hitRole = 'AXButton'
        state.hitId = ''
        await p.restoreFocus()
        state[timing] = () => { state[change] = true }
        await expect(p.click(10, 10, 'left', 2)).rejects.toThrow(timing === 'afterHover' ? 'target_changed' : 'may have been delivered')
        expect(state.events).toEqual(timing === 'afterHover' ? [5] : [5, 1, 2])
      }
    })
  }

  test('clicks without AX identity reject a covering window that belongs to another process', async () => {
    const { p, state } = mac(notes)
    state.hitRole = 'AXButton'
    state.hitId = ''
    await p.restoreFocus()
    state.covered = true
    await expect(p.click(10, 10, 'left', 1)).rejects.toThrow('target_changed')
    expect(state.events).toEqual([])
  })

  test('a stable screen point outside the foreground app remains usable', async () => {
    const { p, state } = mac(notes)
    await p.restoreFocus()
    state.cursorX = -20
    await p.click(-20, 10, 'left', 1)
    expect(state.events).toEqual([5, 1, 2])
  })

  test('inert AX leaves without an identifier support modified and secondary clicks', async () => {
    for (const role of ['AXCustom','AXUnknown','AXStaticText','AXImage','AXGroup']) {
      const {p,state} = mac(notes, owner => ({
        AXRole:role, AXWindow:owner, AXParent:owner, AXEnabled:true, actionError:-25206,
        AXPosition:{x:2,y:3}, AXSize:{width:100,height:40}
      }))
      const hit = await p.pointAt!(10,10,500,'click')
      expect(hit?.control).toMatchObject({type:role.slice(2), name:'', actions:[], enabled:true, modal:false, pointOnly:true})
      expect(hit?.control?.nativeId).toBeUndefined()
      expect(hit?.control?.hitId).toHaveLength(64)
      await Effect.runPromise(makeControl(p).click(10,10,'right',1,['shift']))
      expect(state.events).toEqual([5,3,4])
      expect(state.flags).toEqual([0x20000,0x20000,0x20000])
      expect(state.enumerated).toBe(0)
    }
  })
  test('a static label exposed only as AXValue identifies the native surface', async () => {
    const {p,state} = mac(notes, owner => ({
      AXRole:'AXStaticText', AXValue:'Send', AXWindow:owner, AXParent:owner, AXEnabled:true, actionError:-25206,
      AXPosition:{x:2,y:3}, AXSize:{width:100,height:40}
    }))
    expect((await p.pointAt!(10,10,500,'click'))?.control?.name).toBe('Send')
    await Effect.runPromise(makeControl(p).click(10,10,'left',1))
    expect(state.events).toEqual([5,1,2])
  })
  test('missing identity never turns an action, provider failure or labelled choice into a gap', async () => {
    for (const attrs of [{actions:['AXPress']}, {actionError:-25204}, {AXRole:'AXButton', actions:[]},
      {AXRole:'AXStaticText', AXServesAsTitleForUIElements:children({AXRole:'AXButton'})},
      {AXExpanded:false}, {AXSelected:false}, {AXEnabled:false}, {AXRole:'AXGroup', AXTitle:'Send'}]) {
      const {p,state} = mac(notes, owner => {
        const item: AXNode = {...owner, AXRole:'AXCustom', AXWindow:owner, AXParent:owner, AXEnabled:true, ...attrs}
        if (item.AXRole === 'AXGroup') item.AXChildren = children({
          AXRole:'AXCheckBox', AXTitle:'Send', AXIdentifier:'send', actions:['AXPress'], AXEnabled:true,
          AXParent:item, AXWindow:owner, AXPosition:{x:30,y:0}, AXSize:{width:20,height:20}
        })
        return item
      })
      expect((await p.pointAt!(10,10,500,'click'))?.control).toBeNull()
      expect(state.events).toEqual([])
    }
  })
  test('a point token cannot be omitted as an empty string or moved within the same surface', async () => {
    const {p,state} = mac(notes)
    state.hitRole = 'AXCustom'
    state.hitId = ''
    const hit = await p.pointAt!(10,10,500,'click')
    await expect(p.click(10,10,'left',1,[],'')).rejects.toThrow('stale_hit')
    await expect(p.click(11,10,'left',1,[],hit!.control!.hitId)).rejects.toThrow('target_changed')
    expect(state.events).toEqual([])
  })
  test('only the verified gap between controls accepts multiple presses', async () => {
    for (const role of ['AXGroup','AXCustom','AXWebArea','AXScrollArea','AXToolbar']) {
      const {p,state} = mac(notes, owner => {
        const gap: AXNode = {...owner, AXRole:role, AXWindow:owner, AXParent:owner, AXEnabled:true}
        const button = {AXRole:'AXButton', AXWindow:owner, AXParent:gap, AXEnabled:true, AXSize:{width:8,height:20}}
        gap.AXChildren = children({...button, AXPosition:{x:0,y:0}}, {...button, AXPosition:{x:12,y:0}})
        return gap
      })
      expect((await p.pointAt!(5,10,500,'click'))?.control).toBeNull()
      await Effect.runPromise(makeControl(p).click(10,10,'left',2))
      expect(state.events).toEqual([5,1,2,1,2])
      expect(state.enumerated).toBe(0)
    }
  })
  test('a passive gap stays bound to native geometry, actions, parent and child references after hover', async () => {
    for (const change of ['move','press','child','foreign','parent','provider','cover','swap','focusable','sheet']) {
      let gap: AXNode, child: AXNode, parent: AXNode
      const {p,state} = mac(notes, owner => {
        parent = {...owner, AXRole:'AXGroup', AXWindow:owner, AXParent:owner}
        gap = {...owner, AXRole:'AXCustom', AXWindow:owner, AXParent:parent, AXEnabled:true}
        child = {AXRole:'AXButton', AXWindow:owner, AXParent:gap, AXEnabled:true, AXPosition:{x:20,y:0}, AXSize:{width:20,height:20}}
        gap.AXChildren = children(child)
        return gap
      })
      const hit = await p.pointAt!(10,10,500,'click')
      expect(hit?.control?.pointOnly).toBe(true)
      state.afterHover = () => {
        if (change === 'move') gap.AXPosition = {x:1,y:0}
        if (change === 'press') gap.actions = ['AXPress']
        if (change === 'child') gap.AXChildren = children({...child})
        if (change === 'foreign') parent.pid = 88
        if (change === 'parent') parent.AXSize = {width:100,height:100}
        if (change === 'provider') child.actionError = -25204
        if (change === 'cover') state.covered = true
        if (change === 'swap') state.swapped = true
        if (change === 'focusable') gap.focusable = true
        if (change === 'sheet') state.sheet = true
      }
      await expect(p.click(10,10,'left',2,[],hit!.control!.hitId)).rejects.toThrow()
      expect(state.events).toEqual([5])
    }
  })
  test('a changed point after the first press stops a double-click with uncertain delivery', async () => {
    const {p,state} = mac(notes)
    state.hitRole = 'AXCustom'
    state.hitId = ''
    const hit = await p.pointAt!(10,10,500,'click')
    state.afterRelease = () => { state.covered = true }
    await expect(p.click(10,10,'left',2,[],hit!.control!.hitId)).rejects.toThrow('may have been delivered')
    expect(state.events).toEqual([5,1,2])
  })
  test('a slider inside a row among 650 controls is selected by AX without a tree walk', async () => {
    const {p, state} = mac(notes)
    state.ui.count = 650
    state.hitCost = 4
    expect(await p.pointAt!(10,10)).toBeNull()
    const hit = await p.pointAt!(10,10,200,'click')
    expect(hit?.control).toMatchObject({
      type: 'Slider', name: 'Zoom', nativeId: 'zoom-control', enabled: true, actions: ['Decrement','Increment'],
      ancestors: [{type: 'Row', name: 'Transform'}, {type: 'Group', name: 'Inspector'}], panel: 'Inspector'
    })
    expect(state.hitMs).toBe(8)
    expect(state.enumerated).toBe(0)
    expect(hit?.control?.hitId).toHaveLength(64)
    await p.click(10,10,'left',1,[],hit!.control!.hitId)
    expect(state.events).toEqual([5,1,2])
    expect(state.enumerated).toBe(0)
    await expect(p.click(10,10,'left',1,[],hit!.control!.hitId)).rejects.toThrow('stale_hit')
  })
  test('a slider row must stay passive through hover and before the press', async () => {
    let pressable = false
    const {p, state} = mac(notes, owner => ({
      AXRole:'AXSlider', AXTitle:'Zoom', AXIdentifier:'zoom-control', AXEnabled:true, AXWindow:owner,
      AXPosition:{x:0,y:0}, AXSize:{width:100,height:20},
      AXParent:{
        AXRole:'AXRow', AXTitle:'Transform', AXParent:owner,
        get actionError() { return pressable ? undefined : -25206 },
        get actions() { return pressable ? ['AXPress'] : [] }
      }
    }))
    const hit = await p.pointAt!(10,10,500,'click')
    expect(hit?.control?.type).toBe('Slider')
    state.afterHover = () => { pressable = true }
    await expect(p.click(10,10,'left',1,[],hit!.control!.hitId)).rejects.toThrow('unsafe_ancestor')
    expect(state.events).toEqual([5])
    expect(await p.pointAt!(10,10,500,'click')).toMatchObject({control:null, reason:'unsafe_ancestor'})
  })
  test('button tools preserve explicit AX selection and expansion in the tree and on recheck', async () => {
    const {p, state} = mac(notes)
    for (const role of ['AXButton', 'AXToggleButton']) {
      state.role = role
      state.selectedTool = true
      state.expanded = false
      const tool = (await p.uiTree(1)).elements[0]!
      expect(tool).toMatchObject({ selected: true, expanded: false })
      state.selectedTool = false
      state.expanded = true
      expect(await p.elementState!(tool.id)).toMatchObject({ selected: false, expanded: true })
      state.expanded = undefined
      expect((await p.elementState!(tool.id))?.expanded).toBeUndefined()
    }
  })
  test('custom surfaces and groups retain their AX roles in point and tree results', async () => {
    const {p, state} = mac(notes)
    for (const role of ['AXGroup','AXImage']) {
      state.hitRole = state.role = role
      state.hitName = 'Timeline'
      expect((await p.pointAt!(10,10,500,'click'))?.control).toMatchObject({type: role.slice(2), name: 'Timeline'})
      expect((await p.uiTree(1)).elements[0]?.type).toBe(role.slice(2))
    }
    state.hitId = ''
    expect(await p.pointAt!(10,10,500,'click')).toMatchObject({control:{pointOnly:true,actions:[]}})
    state.hitRole = 'AXButton'
    expect(await p.pointAt!(10,10,500,'click')).toMatchObject({control:null, reason:'missing_identity'})
  })
  for (const sheet of [false, true]) {
    test('Inspector in a busy window only stops for a sheet, sheet=' + sheet, async () => {
      const {p, state} = mac(notes)
      state.ui.count = 650
      state.hitRole = 'AXButton'
      state.hitName = 'Inspector'
      state.afterHover = () => {
        state.fieldValue = 'Updated status'
        state.sheet = sheet
      }
      const c = makeControl(p)
      const result = await Effect.runPromise(Effect.result(c.click(10, 10, 'left', 1)))
      expect(result._tag).toBe(sheet ? 'Failure' : 'Success')
      expect(state.events).toEqual(sheet ? [5] : [5,1,2])
      expect(state.enumerated).toBe(0)
    })
  }
  test('hover rechecks the selected tool by AX identity without scanning the window', async () => {
    for (const role of ['AXRadioButton', 'AXButton']) for (const selected of [true, false]) {
      const {p, state} = mac(notes)
      state.toolRole = role
      state.hitRole = 'AXGroup'
      state.hitName = 'Timeline'
      const hit = await p.pointAt!(10,10,500,'click')
      state.afterHover = () => { state.selectedTool = selected }
      const evidence = [{id: 7, type: role.slice(2), name: 'Selection', nativeId: 'tool',
        selected: true, x: 120, y: 0, width: 20, height: 20}]
      const send = p.click(10,10,'left',1,[],hit!.control!.hitId,undefined,evidence)
      if (selected) await send
      else await expect(send).rejects.toThrow('target_changed')
      expect(state.events).toEqual(selected ? [5,1,2] : [5])
      expect(state.enumerated).toBe(0)
    }
  })
  for (const change of ['sheet','foreground','covered','swapped','stop']) {
    test('blocks Undo when hover changes ' + change, async () => {
      const {p, state} = mac(notes)
      state.hitRole = 'AXButton'
      state.hitName = 'Undo'
      const hit = await p.pointAt!(10,10,500,'click')
      state.afterHover = () => {
        if (change === 'foreground') state.front = ownApp
        else if (change === 'stop') void p.cancel!()
        else state[change as 'covered' | 'sheet' | 'swapped'] = true
      }
      await expect(p.click(10,10,'left',1,[],hit!.control!.hitId)).rejects.toThrow()
      expect(state.events).toEqual([5])
    })
  }
  test('history requires a native ID, a matching scope and an enabled, nonmodal focus', async () => {
    const { p, state } = mac(notes)
    await p.restoreFocus()
    state.role = 'AXTextField'
    const fallback = await p.focused!()
    expect(fallback?.value).toBe('draft')
    expect(await p.focused!('history')).toBeNull()
    await expect(p.keys('cmd+z', { focusId: fallback!.id! })).rejects.toThrow('target_changed')
    state.focusIdentifier = 'field-1'
    const focus = await p.focused!('history')
    const check = { focusId: focus!.id!, scopeId: focus!.scopeId }
    await expect(p.keys('cmd+z', { focusId: check.focusId })).rejects.toThrow('target_changed')
    await p.keys('cmd+z', check)
    state.enabled = false
    await expect(p.keys('cmd+z', check)).rejects.toThrow('target_changed')
    state.enabled = true
    state.sheet = true
    await expect(p.keys('cmd+z', check)).rejects.toThrow('unsafe_ancestor')
    state.sheet = false
    state.focusIdentifier = 'field-2'
    await expect(p.keys('cmd+z', check)).rejects.toThrow('target_changed')
    expect(state.strokes).toHaveLength(1)
  })

  test('history rechecks the document and role even with a reused focus ID, without reading field values', async () => {
    const { p, state } = mac(notes)
    await p.restoreFocus()
    state.role = 'AXTextArea'
    state.focusIdentifier = 'editor'
    state.windowDocument = 'file:///first'
    const doc = { AXIdentifier: 'tab-one', AXModal: false }
    state.focusParent = win => ({ role: () => 'AXWebArea', attributes: attributes({ ...doc, AXParent: win }) })
    const focus = await p.focused!('history')
    expect(focus).toEqual({ id: 'editor', type: 'TextArea', name: '', scopeId: expect.stringMatching(/^[a-f0-9]{64}$/) })
    const check = { focusId: focus!.id!, scopeId: focus!.scopeId }
    state.fieldValue = 'edited'
    await p.keys('cmd+shift+z', check)
    state.windowDocument = 'file:///second'
    await expect(p.keys('cmd+z', check)).rejects.toThrow('target_changed')
    state.windowDocument = 'file:///first'
    doc.AXIdentifier = 'tab-two'
    await expect(p.keys('cmd+shift+z', check)).rejects.toThrow('target_changed')
    doc.AXIdentifier = 'tab-one'
    doc.AXModal = true
    await expect(p.keys('cmd+z', check)).rejects.toThrow('target_changed')
    doc.AXModal = false
    state.role = 'AXGroup'
    await expect(p.keys('cmd+z', check)).rejects.toThrow('target_changed')
    expect(state.strokes).toHaveLength(1)
    expect(state.valueReads).toBe(0)
    expect(state.enumerated).toBe(0)
  })

  test('history refuses held shortcut modifiers immediately before delivery', async () => {
    const { p, state } = mac(notes)
    await p.restoreFocus()
    state.role = 'AXTextArea'
    state.focusIdentifier = 'editor'
    const focus = await p.focused!('history')
    const check = { focusId: focus!.id!, scopeId: focus!.scopeId }
    for (const flags of [0x20000, 0x40000, 0x80000, 0x100000, 0x800000]) {
      state.modifierFlags = flags
      await expect(p.keys('cmd+z', check)).rejects.toThrow('target_changed')
      await expect(p.keys('cmd+shift+z', check)).rejects.toThrow('target_changed')
    }
    state.modifierFlags = NaN
    await expect(p.keys('cmd+z', check)).rejects.toThrow('provider_failed')
    expect(state.strokes).toEqual([])
    state.modifierFlags = 0x10000 // Caps Lock alone is not a held shortcut modifier.
    await p.keys('cmd+z', check)
    expect(state.strokes).toHaveLength(1)
  })

  test('held Shift also blocks Undo with point verification on a focused button', async () => {
    const { p, state } = drawing('undo')
    await p.restoreFocus()
    state.focusIdentifier = 'undo'
    const focus = await p.focused!('history')
    const hit = await p.pointAt!(10, 10, 500, 'click')
    const check = { focusId: focus!.id!, point: { x: 10, y: 10 }, hitId: hit!.control!.hitId }
    state.modifierFlags = 0x20000
    await expect(p.keys('cmd+z', check)).rejects.toThrow('target_changed')
    expect(state.strokes).toEqual([])
  })

  test('history requires a complete, identifiable path to the foreground window before and at delivery', async () => {
    const { p, state } = mac(notes)
    await p.restoreFocus()
    state.role = 'AXTextArea'
    state.focusIdentifier = 'editor'
    const focus = await p.focused!('history')
    const check = { focusId: focus!.id!, scopeId: focus!.scopeId }
    const invalid: Array<typeof state.focusParent> = [
      () => null,
      () => { throw new Error('AXParent lookup failed') },
      () => ({ role: () => 'AXGroup', attributes: attributes({ AXIdentifier: 'tab' }) }),
      win => ({ ...win, name: () => 'Travel' }),
      win => ({ role: () => 'AXWebArea', attributes: attributes({ AXParent: win }) }),
      win => ({ role: () => 'AXGroup', attributes: attributes({ AXParent: win, AXIdentifier: ' ', AXDocument: '' }) })
    ]
    for (const parent of invalid) {
      state.focusParent = parent
      expect(await p.focused!('history')).toBeNull()
      await expect(p.keys('cmd+z', check)).rejects.toThrow('target_changed')
    }
    expect(state.strokes).toEqual([])
    expect(state.valueReads).toBe(0)
    expect(state.enumerated).toBe(0)
  })

  test('history needs a window number to distinguish windows with identical titles', async () => {
    const { p, state } = mac(notes)
    state.role = 'AXTextArea'
    state.focusIdentifier = 'editor'
    state.duplicateTitle = true
    expect(await p.focused!('history')).toBeNull()
    state.numbered = true
    await p.restoreFocus()
    const focus = await p.focused!('history')
    const check = { focusId: focus!.id!, scopeId: focus!.scopeId }
    await p.keys('cmd+z', check)
    state.focusParent = win => ({ ...win, attributes: attributes({ AXDocument: '', AXWindowNumber: 14 }) })
    expect(await p.focused!('history')).toBeNull()
    await expect(p.keys('cmd+shift+z', check)).rejects.toThrow('target_changed')
    expect(state.strokes).toHaveLength(1)
  })

  test('history can bind a document-bearing container without an AXIdentifier', async () => {
    const { p, state } = mac(notes)
    await p.restoreFocus()
    state.role = 'AXTextArea'
    state.focusIdentifier = 'editor'
    let document = 'file:///one'
    state.focusParent = win => ({ role: () => 'AXWebArea', attributes: attributes({ AXParent: win, AXDocument: document }) })
    const focus = await p.focused!('history')
    const check = { focusId: focus!.id!, scopeId: focus!.scopeId }
    await p.keys('cmd+z', check)
    document = 'file:///two'
    await expect(p.keys('cmd+shift+z', check)).rejects.toThrow('target_changed')
    expect(state.strokes).toHaveLength(1)
  })

  test('history preserves button geometry for point verification and bounds the focus walk', async () => {
    const { p, state } = mac(notes)
    state.focusIdentifier = 'undo'
    expect(await p.focused!('history')).toEqual(await p.focused!())
    const cyclic: AXNode = { role: () => 'AXGroup' }
    cyclic.attributes = attributes({ AXIdentifier: 'cycle', AXParent: cyclic })
    state.focusParent = () => cyclic
    state.role = 'AXGroup'
    expect(await p.focused!('history')).toBeNull()
  })

  test('history dispatch binds a passive workspace and blocks a tab switch just before delivery', async () => {
    const { p, state } = mac(notes)
    state.role = 'AXGroup'
    state.focusIdentifier = 'workspace'
    state.windowDocument = 'file:///first'
    const control = makeControl(p)
    await Effect.runPromise(control.keys('cmd+z'))
    const keys = p.keys
    p.keys = (combo, check) => {
      state.windowDocument = 'file:///second'
      return keys(combo, check)
    }
    await expect(Effect.runPromise(control.keys('cmd+shift+z'))).rejects.toThrow()
    expect(state.strokes).toHaveLength(1)
    expect(state.enumerated).toBe(0)
  })

  test('a guarded shortcut checks live focus, the hit and the approved form before pressing', async () => {
    const { p, state } = mac(notes)
    await p.restoreFocus()
    state.role = 'AXTextField'
    const form = await p.uiTree(400)
    const focus = await p.focused!()
    const hit = await p.pointAt!(10, 10, 500, 'click')
    const check = { focusId: focus!.id!, expectedForm: form.elements, point: { x: 10, y: 10 }, hitId: hit!.control!.hitId }
    await p.keys('cmd+z', check)
    expect(state.strokes).toHaveLength(1)
    state.fieldValue = 'changed'
    await expect(p.keys('cmd+a', { focusId: check.focusId, expectedForm: form.elements })).rejects.toThrow('target_changed')
    state.focused = 1
    await expect(p.keys('cmd+z', { focusId: check.focusId })).rejects.toThrow('target_changed')
    expect(state.strokes).toHaveLength(1)
  })
  test('AX playback rechecks the same panel after hover and includes an enclosing form', async () => {
    for (const change of ['timecode', 'sheet', 'replacement', 'new-field', 'form']) {
      const {p, state} = mac(notes)
      state.hitRole = 'AXButton'
      state.hitName = 'Play'
      state.hitId = 'play'
      let hovered = false
      state.contents = owner => {
        const node = (role: string, name: string, id: string, parent: AXNode) => ({
          role: () => role, name: () => name, position: () => [0, 0], size: () => [100, 20],
          enabled: () => true, subrole: () => '', value: () => 'draft',
          attributes: attributes({ AXIdentifier: id, AXParent: parent })
        })
        const form = node('AXForm', 'Compose', 'form', owner)
        const bar = node('AXToolbar', 'Timeline tools', 'bar', change === 'form' ? form : owner)
        const play = node('AXButton', 'Play', hovered && change === 'replacement' ? 'new' : 'play', bar)
        const inspector = node('AXGroup', 'Inspector', 'inspector', owner)
        const clock = node('AXStaticText', hovered ? '00:02' : '00:01', 'clock', inspector)
        const field = node('AXTextField', 'Email address', 'field', change === 'form' ? form :
          hovered && change === 'new-field' ? bar : inspector)
        return [form, bar, play, inspector, clock, field]
      }
      const panel = await p.uiTree(400, {panelFor: 'play'})
      if (change === 'form') {
        expect(panel.elements.map(e => e.name)).toEqual(['Timeline tools', 'Play', 'Email address'])
        continue
      }
      expect(panel.elements.map(e => e.panelId)).toEqual(['bar'])
      const hit = await p.pointAt!(10,10,500,'click')
      state.afterHover = () => { hovered = true; state.sheet = change === 'sheet' }
      const click = p.click(10,10,'left',1,[],hit!.control!.hitId,panel.elements)
      if (change === 'timecode') {
        await click
        expect(state.events).toEqual([5,1,2])
      } else {
        await expect(click).rejects.toThrow()
        expect(state.events).toEqual([5])
      }
    }
  })
  test('a changed form after hover prevents submission', async () => {
    const {p, state} = mac(notes)
    state.role = 'AXTextField'
    const form = await p.uiTree(400)
    const hit = await p.pointAt!(10,10,500,'click')
    state.afterHover = () => { state.fieldValue = 'changed' }
    await expect(p.click(10,10,'left',1,[],hit!.control!.hitId,form.elements)).rejects.toThrow('target_changed')
    expect(state.events).toEqual([5])
  })
  test('budget starts before AX or enumeration and no failed hit falls back to rectangles', async () => {
    const {p, state} = mac(notes)
    state.hitCost = 60
    expect(await p.pointAt!(10,10,50,'click')).toMatchObject({reason:'budget_exhausted', control:null})
    expect(state.hitMs).toBe(60)
    state.hitCost = 0
    state.hitError = -25204
    expect(await p.pointAt!(10,10,500,'click')).toMatchObject({reason:'provider_failed', control:null})
    state.hitError = -25202
    expect(await p.pointAt!(10,10,500,'click')).toMatchObject({reason:'stale_hit', control:null})
    expect(state.enumerated).toBe(0)
    state.enumerationMs = 3000
    expect(await p.uiTree(400)).toMatchObject({elements:[], truncated:true})
    expect(state.events).toEqual([])
  })
})

describe('macOS stroke ownership', () => {
  const points = [{ x: 10, y: 10, ms: 0 }, { x: 30, y: 30, ms: 80 }]
  test('a user drag blocks even the initial move', async () => {
    const { p, state } = mac(notes)
    state.held = true
    await expect(p.pointerPath!(points, await p.restoreFocus(), new AbortController().signal)).rejects.toThrow('Pointer takeover')
    expect(state.events).toEqual([])
    expect(state.held).toBe(true)
  })
  test('cancel just after press releases without further motion', async () => {
    const { p, state } = mac(notes)
    state.cancelAt = 'press'
    await expect(p.pointerPath!(points, await p.restoreFocus(), new AbortController().signal)).rejects.toThrow('Cancelled')
    expect(state.events).toEqual([5, 1, 2])
    expect(state.held).toBe(false)
  })
  test('a failed native release launches an independent release helper', async () => {
    const { p, state, runs } = mac(notes)
    state.failRelease = true
    await expect(p.pointerPath!(points, await p.restoreFocus(), new AbortController().signal)).rejects.toThrow('release failed')
    expect(runs.length).toBe(3)
    expect(state.events).toEqual([5, 1, 6, 2, 2])
    expect(state.held).toBe(false)
  })
})

describe('macOS screenshots', () => {
  test('a PNG header gives the size; anything else is refused', () => {
    expect(pngSize(pngHead(2880, 1800))).toEqual({ width: 2880, height: 1800 })
    expect(() => pngSize(jpeg(10, 10))).toThrow('not a PNG')
    expect(() => pngSize(Buffer.alloc(8))).toThrow('not a PNG')
  })

  test('the whole display: captured as PNG, made a JPEG once at its final size, in three runs', async () => {
    const { p, runs } = mac(notes)
    const shot = await p.screenshot(1024)
    expect(shot).toMatchObject({ mime: 'image/jpeg', imageWidth: 1024, imageHeight: 640, screen: { x: 0, y: 0, width: 1440, height: 900 }, window: { title: 'Shopping', process: 'Notes' } })
    expect(Buffer.from(shot.data, 'base64').equals(jpeg(1024, 640))).toBe(true)
    expect(runs.map((r) => r.cmd).sort()).toEqual(['osascript', 'screencapture', 'sips'])
    const capture = runs.find((r) => r.cmd === 'screencapture')!.args
    expect(capture.slice(0, 5)).toEqual(['-x', '-C', '-m', '-t', 'png'])
    const sips = runs.find((r) => r.cmd === 'sips')!.args
    expect(sips.slice(0, 5)).toEqual(['-s', 'format', 'jpeg', '--resampleWidth', '1024'])
    expect(sips.at(-2)).toBe('--out')
    expect(sips.at(-1)!.endsWith('shot.jpg')).toBe(true)
    // The first display is used to translate Cocoa coordinates to screen points.
    const display = runs.find((r) => r.script.includes('NSScreen'))!.script
    expect(display).toContain('screens.objectAtIndex(0)')
    expect(display).not.toContain('mainScreen')
  })

  test('a region, and an image that already fits, are converted without resizing', async () => {
    const { p, runs } = mac(notes)
    const shot = await p.screenshot(4000, { region: { x: 10.4, y: 20, width: 300, height: 200 } })
    expect(shot.screen).toEqual({ x: 10.4, y: 20, width: 300, height: 200 })
    expect(shot.imageWidth).toBe(2880)
    expect(runs.map((r) => r.cmd).sort()).toEqual(['osascript', 'screencapture', 'sips'])
    expect(runs.find((r) => r.cmd === 'screencapture')!.args).toContain('-R10,20,300,200')
    expect(runs.find((r) => r.cmd === 'sips')!.args).not.toContain('--resampleWidth')
  })

  test('maxHeight shrinks it further', async () => {
    const { p } = mac(notes)
    const shot = await p.screenshot(2000, { maxHeight: 450 })
    expect(shot).toMatchObject({ imageWidth: 720, imageHeight: 450 })
  })
})

describe('macOS focus', () => {
  test('with another app in front already, giving focus back asks once', async () => {
    const { p, runs } = mac(notes)
    expect(await p.restoreFocus()).toMatchObject({ title: 'Shopping', process: 'Notes' })
    expect(runs).toHaveLength(1)
  })

  test('with the app itself in front, the remembered app is activated and read again', async () => {
    const { p, runs, state } = mac(ownApp)
    // No external destination is available yet. Never type into Tomo.
    await expect(p.restoreFocus()).rejects.toThrow('No app remembered')
    expect(runs).toHaveLength(1)
    expect((await p.remember()).process).toBe('Notes')
    runs.length = 0
    expect(await p.restoreFocus()).toMatchObject({ title: 'Shopping', process: 'Notes' })
    expect(runs.map((r) => (r.script.includes('AXRaise') ? 'activate' : 'front'))).toEqual(['front', 'activate', 'front'])
    expect(state.front.name).toBe('Notes')
  })
})

describe('macOS control lists', () => {
  test('a quick window is listed whole, up to the number asked for', async () => {
    const { p, state } = mac(notes)
    state.ui = { count: 10, costMs: 1 }
    const all = await p.uiTree(50)
    expect(all.elements).toHaveLength(10)
    expect(all.truncated).toBeUndefined()
    expect(all.elements[1]).toMatchObject({ type: 'Button', name: 'Button 1', x: 10, y: 30, width: 80, height: 24 })
    const some = await p.uiTree(4)
    expect(some.elements).toHaveLength(4)
    expect(some.truncated).toBe(true)
    expect(some.elements[0]!.id).toBe(all.elements.at(-1)!.id + 1)
  })

  test('a slow window gives the controls read within the time budget, marked as cut short', async () => {
    const { p, state } = mac(notes)
    // A second an element: it used to read all 400 and run into the 20 s kill, an error with no list.
    state.ui = { count: 400, costMs: 1000 }
    const r = await p.uiTree(200)
    expect(r.elements.map((e) => e.name)).toEqual(['Button 0', 'Button 1', 'Button 2'])
    expect(r.truncated).toBe(true)
  })
})

describe('macOS live state and targeting', () => {
  test('reads the external app while Tomo is frontmost, refuses a failed activation', async () => {
    const { p, state } = mac(ownApp)
    expect((await p.remember()).process).toBe('Notes')
    expect((await p.uiTree(10)).window.process).toBe('Notes')
    expect((await p.actualForeground!()).process).toBe('Tomo')
    expect(await p.focused!()).toBeNull()
    state.refuse = true
    await expect(p.restoreFocus()).rejects.toThrow("Couldn't bring")
    state.closed = true
    await expect(p.restoreFocus()).rejects.toThrow('closed')
  })

  test('lists, selects and verifies individual document windows', async () => {
    const { p, state } = mac(notes)
    expect((await p.windows()).map((w) => w.title)).toEqual(['Shopping', 'Travel'])
    await expect(p.focusWindow('  ')).rejects.toThrow('Give the window')
    await expect(p.focusWindow('Notes')).rejects.toThrow('unique title')
    expect((await p.focusWindow('ravel')).title).toBe('Travel')
    expect(state.raised).toBe('Travel')
    state.refuse = true
    await expect(p.focusWindow('Shopping')).rejects.toThrow("Couldn't bring")
  })

  test('a secondary screen left and above the main screen maps to negative Quartz coordinates', async () => {
    const { p, state, runs } = mac(notes)
    state.secondary = true
    const shot = await p.screenshot(1024, { cursor: false })
    expect(shot.screen).toEqual({ x: -1440, y: -900, width: 1440, height: 900 })
    expect(shot.window.screen).toEqual(shot.screen)
    expect((await p.restoreFocus()).screen).toEqual(shot.screen)
    const capture = runs.find((r) => r.cmd === 'screencapture')!
    expect(capture.args).toContain('-R-1440,-900,1440,900')
    expect(capture.args).not.toContain('-C')
  })

  test('a name filter finds a control after 400 other controls even with a small result limit', async () => {
    const { p, state } = mac(notes)
    state.ui = { count: 401, costMs: 1 }
    const r = await p.uiTree(10, { name: '400 button' })
    expect(r.elements.map((el) => el.name)).toEqual(['Button 400'])
    expect(r.truncated).toBeUndefined()
  })

  test('re-reads a moved control, blocks covered and replaced targets', async () => {
    const { p, state, runs } = mac(notes)
    const { id } = (await p.uiTree(10)).elements[0]!
    state.x = 550
    expect((await p.elementRect(id)).x).toBe(550)
    await p.invoke(id)
    expect(runs.find((r) => r.script.includes('CGEventCreateMouseEvent'))!.script).toContain('[5,590,12]')
    state.covered = true
    await expect(p.elementState!(id)).rejects.toThrow('covered')
    await expect(p.invoke(id)).rejects.toThrow('covered')
    state.covered = false
    state.changed = true
    await expect(p.setValue(id, 'other')).rejects.toThrow('stale')
    expect(runs.filter((r) => r.script.includes('CGEventCreateMouseEvent'))).toHaveLength(1)
    expect(state.strokes).toEqual([])
  })

  test('named actions recheck the live object inside JXA and never fall back to mouse or keyboard', async () => {
    const { p, state } = mac(notes)
    const button = (await p.uiTree(10)).elements[0]!
    state.x++
    await expect(p.invoke(button.id, button)).rejects.toThrow('stale')
    state.x--
    expect(await p.invoke(button.id, button)).toBe('invoked')
    state.role = 'AXTextField'
    state.fieldValue = ''
    const field = (await p.uiTree(10)).elements[0]!
    state.fieldValue = 'edited'
    await expect(p.setValue(field.id, 'draft', field)).rejects.toThrow('stale')
    expect(state.fieldValue).toBe('edited')
    state.fieldValue = ''
    expect(await p.setValue(field.id, 'draft', field)).toBe('set')
    expect(state.fieldValue).toBe('draft')
    expect(state.events).toEqual([])
    expect(state.strokes).toEqual(['AXPress'])
  })

  test('live values flag clipping and exclude secure fields', async () => {
    const { p, state } = mac(notes)
    state.role = 'AXTextField'
    const { id } = (await p.uiTree(10)).elements[0]!
    state.fieldValue = 'a'.repeat(100)
    expect(await p.elementState!(id)).toMatchObject({ value: 'a'.repeat(80), valueTruncated: true })
    state.secure = true
    expect((await p.uiTree(10)).elements[0]?.sensitive).toBeTrue()
    expect((await p.focused!())?.value).toBeUndefined()
    expect((await p.elementState!(id))?.value).toBeUndefined()
  })

  test('rechecks the active window after preflight and after hover before sending a click', async () => {
    const { p, state } = mac(notes)
    await p.restoreFocus()
    state.front = ownApp
    await expect(p.click(80, 80, 'left', 1)).rejects.toThrow('target_changed')
    expect(state.events).toEqual([])
    state.front = notes
    state.cancelAt = 'move'
    await expect(p.click(80, 80, 'left', 1)).rejects.toThrow('target_changed')
    expect(state.events).toEqual([5])
  })

  test('rejects a different field before typing the first character of a new chunk', async () => {
    const { p, state } = mac(notes)
    const expected = { window: await p.restoreFocus(), field: await p.focused!() }
    state.focused = 1
    await expect(p.type('next', expected)).rejects.toThrow('Focus changed')
    expect(state.strokes).toEqual([])
  })

  test('long typing keeps the cost of focus and takeover checks bounded', async () => {
    const { p, state, runs } = mac(notes)
    const input = 'x'.repeat(1024)
    await Effect.runPromise(makeControl(p).type(input))
    expect(runs.filter((r) => r.script.includes('/* text entry */'))).toHaveLength(8)
    expect(runs.length).toBeLessThanOrEqual(18)
    expect(state.strokes.join('')).toBe(input)
  })

  test('long Unicode input uses bounded scripts and preserves whitespace', async () => {
    const { p, state, runs } = mac(notes)
    const input = 'ab  😀cde'.repeat(128)
    await p.type(input)
    expect(runs.filter((r) => r.script.includes('/* text entry */'))).toHaveLength(8)
    expect(state.strokes.join('')).toBe(input)
    expect(state.strokes.every((s) => Buffer.from(s).toString() === s)).toBe(true)
    state.cancelAt = 'focus'
    await expect(p.type('x'.repeat(100))).rejects.toThrow('Focus changed')
    expect(state.strokes.at(-1)).toBe('x'.repeat(16))
  })

  for (const stage of ['click', 'selection', 'typing']) {
    test(`Stop at ${stage} interrupts a field replacement`, async () => {
      const { p, state } = mac(notes)
      state.role = 'AXTextField'
      const { id } = (await p.uiTree(10)).elements[0]!
      state.cancelAt = stage
      await expect(p.setValue(id, 'x'.repeat(512))).rejects.toThrow('Cancelled')
      expect(state.strokes.join('')).toBe(stage === 'click' ? '' : stage === 'selection' ? 'Cmd+A' : 'Cmd+A' + 'x'.repeat(128))
      state.cancelAt = ''
      state.strokes = []
      await p.setValue(id, 'next')
      expect(state.strokes).toEqual(['Cmd+A', 'next'])
    })
  }

  test('Spotlight errors propagate and recency sorting precedes the result limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tomo-spotlight-'))
    try {
      const old = join(dir, 'old')
      const recent = join(dir, 'recent')
      writeFileSync(old, '')
      writeFileSync(recent, '')
      utimesSync(old, 1, 1)
      let results = [old, recent]
      const p = makeMacPlatform({ ownerPid: OWN_PID, run: async () => {
        if (!results.length) throw new Error('Spotlight timed out')
        return results.join('\n')
      } })
      expect((await p.search({ limit: 1 }))[0]!.path).toBe(recent)
      results.push(join(dir, 'missing'))
      expect((await p.search({})).partial).toContain('inaccessible')
      results = []
      await expect(p.search({})).rejects.toThrow('Spotlight timed out')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the tool runner (macOS and Linux)', () => {
  const me = process.execPath
  const opts = { timeoutMs: 5000, kill: ['SIGKILL'] as const, graceMs: 200 }

  test('what a tool printed, its exit code, and its stderr', async () => {
    const ok = await runProcess(me, ['-e', "console.log('hello'); console.error('careful')"], opts)
    expect({ out: ok.out.toString().trim(), err: ok.err.trim(), code: ok.code, timedOut: ok.timedOut }).toEqual({ out: 'hello', err: 'careful', code: 0, timedOut: false })
    const bad = await runProcess(me, ['-e', 'process.exit(3)'], opts)
    expect(bad).toMatchObject({ code: 3, timedOut: false })
  })

  test('its input, and the processes it tells of', async () => {
    const seen: string[] = []
    const r = await runProcess(me, ['-e', "process.stdin.on('data', (d) => process.stdout.write(String(d).toUpperCase()))"], {
      ...opts,
      input: 'typed in',
      started: (p) => void seen.push(`started ${typeof p.pid}`),
      ended: () => void seen.push('ended')
    })
    expect(r.out.toString()).toBe('TYPED IN')
    expect(seen).toEqual(['started number', 'ended'])
  })

  test('a tool that never finishes is signalled and the call ends, with what it printed so far', async () => {
    const signals: string[] = []
    const t0 = Date.now()
    const r = await runProcess(me, ['-e', "console.log('partial'); setInterval(() => {}, 1000)"], {
      timeoutMs: 400,
      kill: ['SIGTERM', 'SIGKILL'],
      graceMs: 300,
      started: (p) => {
        const kill = p.kill.bind(p)
        p.kill = (s) => (signals.push(String(s)), kill(s))
      }
    })
    expect(r.timedOut).toBe(true)
    expect(r.out.toString().trim()).toBe('partial')
    expect(signals[0]).toBe('SIGTERM')
    expect(Date.now() - t0).toBeLessThan(3000)
  })

  test('a killed tool whose child still holds its output does not hold the call', async () => {
    // The child inherits the pipes and lives 3 s; 'close' waits for it, the call doesn't.
    const script = "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: 'inherit' }); setInterval(() => {}, 1000)"
    const t0 = Date.now()
    const r = await runProcess(me, ['-e', script], { timeoutMs: 400, kill: ['SIGKILL'], graceMs: 300 })
    expect(r).toMatchObject({ timedOut: true, code: null })
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  test('a tool that is not there fails to start', async () => {
    const e = await runProcess('no-such-tool-anywhere', [], opts).then(
      () => null,
      (e: NodeJS.ErrnoException) => e
    )
    expect(e?.code).toBe('ENOENT')
  })
})
