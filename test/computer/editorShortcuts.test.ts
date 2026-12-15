import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { makeControl } from '../../src/main/computer/control'
import { DesktopInputError, type DesktopTarget } from '../../src/main/computer/platform/types'
import { fakePlatform } from './fakes'

const centre = { x: 105, y: 110 }
const fixture = (os: 'windows' | 'macos', patch: Partial<DesktopTarget> = {}) => {
  const window = { process: 'chrome', title: 'Workspace', id: 'w1' }
  const hit: DesktopTarget = {
    type: 'Button', name: 'Redo', x: 95, y: 100, width: 20, height: 20,
    nativeId: 'control-1', hitId: 'bound', enabled: true, panel: 'Whiteboard',
    ancestors: [{ type: 'Toolbar', name: 'Tools' }], actions: [os === 'windows' ? 'invoke' : 'Press'], ...patch
  }
  const element = { id: 1, type: hit.type, name: hit.name, nativeId: 'control-1', x: 95, y: 100, width: 20, height: 20 }
  const state = { modal: '', focus: 'control-1', hoverId: 'bound', pressed: [] as string[] }
  const { p } = fakePlatform({
    name: os,
    restoreFocus: async () => window,
    foreground: async () => ({ ...window, modal: state.modal === 'foreground' }),
    elementState: async () => element,
    elementRect: async () => element,
    focused: async () => ({ type: element.type, name: element.name, id: state.focus }),
    uiTree: async () => ({ window: { ...window, modal: state.modal === 'tree' }, elements: [element] }),
    pointAt: async () => ({ window: { ...window, modal: state.modal === 'hit' }, control: hit }),
    click: async (x, y, button, count, modifiers, hitId) => {
      if (state.modal === 'hover' || hitId !== state.hoverId) throw new DesktopInputError('target_changed', { x, y })
      state.pressed.push([x, y, button, count, ...modifiers ?? []].join(' '))
    },
    invoke: async () => { state.pressed.push('unguarded invoke'); return 'invoked' },
    keys: async (combo, check) => {
      if (check?.focusId !== state.focus || check.hitId !== state.hoverId) throw new DesktopInputError('target_changed')
      state.pressed.push(combo)
    }
  })
  const control = makeControl(p)
  const click = () => control.click(centre.x, centre.y, 'left', 1)
  return { control, state, click }
}

const result = <A,E>(effect: Effect.Effect<A,E>) => Effect.runPromise(Effect.result(effect))
const single = ['105 110 left 1']
test('a verified inline Background swatch works without a tree scan that sees the row as modal', async () => {
  const row = { type: 'Palette', name: 'Background' }
  const patch = { name: '#a5d8ff', modal: false, panel: 'Selected shape actions', ancestors: [row] }
  const { state, click, control } = fixture('windows', patch)
  state.modal = 'tree'
  await Effect.runPromise(click())
  expect((await result(control.click(105, 110, 'left', 1, ['shift'])))._tag).toBe('Failure')
  expect(state.pressed).toEqual(single)
  for (const change of [
    { panel: 'Account' }, { type: 'SplitButton' }, { actions: ['toggle'] }, { name: 'Undo' },
    { modal: true }, { ancestors: [{ ...row, type: 'Dialog' }] }, { ancestors: [row, { type: 'Link', name: '' }] }
  ]) {
    const other = fixture('windows', { ...patch, ...change })
    expect((await result(other.click()))._tag).toBe('Failure')
    expect(other.state.pressed).toEqual([])
  }
})

for (const os of ['windows', 'macos'] as const) {
  test(os + ' requires both editor and toolbar evidence for each role, including palette swatches', async () => {
    for (const type of ['Button', 'SplitButton', 'MenuItem', 'Link', 'Hyperlink']) {
      for (const name of ['Redo', '#1971c2', 'Blade', 'Trim']) {
        const ancestors = name.startsWith('#') ? [{ type: 'Palette', name: 'Stroke' }] : [{ type: 'Toolbar', name: 'Tools' }]
        const supported = !/link/i.test(type)
        const editor = fixture(os, { type, name, ancestors })
        expect((await result(editor.click()))._tag).toBe(supported ? 'Success' : 'Failure')
        expect(editor.state.pressed).toEqual(supported ? single : [])
        for (const missing of [{ panel: 'Account' }, { ancestors: [] }, { actions: [] }]) {
          const unrelated = fixture(os, { type, name, ancestors, ...missing })
          expect((await result(unrelated.click()))._tag).toBe('Failure')
          expect(unrelated.state.pressed).toEqual([])
        }
      }
    }
  })

  test(os + ' only a single unmodified primary click can redo one edit', async () => {
    const { control, state, click } = fixture(os)
    for (const attempt of [
      control.click(105,110,'left',2), control.click(105,110,'left',3),
      control.click(105,110,'right',1), control.click(105,110,'middle',1), control.click(105,110,'left',1,['shift'])
    ]) expect((await result(attempt))._tag).toBe('Failure')
    expect(state.pressed).toEqual([])
    await Effect.runPromise(click())
    expect(state.pressed).toEqual(single)
  })

  test(os + ' a modal reported only by the tree, hit, foreground or hover blocks Undo', async () => {
    for (const stage of ['tree', 'hit', 'foreground', 'hover']) {
      const { click, state } = fixture(os, { name: 'Undo' })
      state.modal = stage
      expect((await result(click()))._tag).toBe('Failure')
      expect(state.pressed).toEqual([])
    }
  })

  test(os + ' retained IDs and keyboard activation verify the same editor and native identity', async () => {
    const shortcut = os === 'windows' ? 'ctrl+y' : 'cmd+shift+z'
    for (const gesture of ['id', 'space', 'enter', shortcut]) {
      for (const change of ['none', 'outside', 'hover', 'identity', 'link', 'tree']) {
        const { control, state } = fixture(os, {
          ...(change === 'outside' && { panel: 'Account' }),
          ...(change === 'identity' && { nativeId: 'other' }),
          ...(change === 'link' && { type: 'Link' })
        })
        if (change === 'hover') state.hoverId = 'replacement'
        if (change === 'tree') state.modal = 'tree'
        const action = gesture === 'id' ? Effect.asVoid(control.invoke(1)) : control.keys(gesture)
        expect((await result(action))._tag).toBe(change === 'none' ? 'Success' : 'Failure')
        expect(state.pressed).toEqual(change !== 'none' ? [] : gesture === 'id' ? single : [gesture])
      }
    }
  })
}

test('alternate modifier order, aliases and whitespace cannot bypass editor checks', async () => {
  const {control, state} = fixture('macos', { panel: 'Account' })
  for (const combo of ['cmd++z', 'z+cmd', 'super+z', 'win+shift+z', 'c m d+z', 'ctrl++y', 'alt++s', 's+option', 'shift++d', 'd+shift'])
    expect((await result(control.keys(combo)))._tag).toBe('Failure')
  expect(state.pressed).toEqual([])
})

test('an enclosing link blocks even a routine slider or text field', async () => {
  for (const type of ['Slider', 'TextField', 'RadioButton']) {
    const {click, state} = fixture('macos', {type, name: 'Zoom', ancestors: [{ type: 'Link', name: 'Open' }]})
    expect((await result(click()))._tag).toBe('Failure')
    expect(state.pressed).toEqual([])
  }
})

test('Blade is a selectable tool, including when the radio is inside its label', async () => {
  for (const [type, action] of [['RadioButton', 'select'], ['CheckBox', 'toggle']] as const) {
    for (const change of ['none', 'disabled', 'modal', 'hover', 'modified', 'unknown action']) {
      const {control, state} = fixture('windows', {
        type, name: 'Blade', panel: 'Timeline tools', enabled: change !== 'disabled',
        actions: [change === 'unknown action' ? 'invoke' : action],
        ancestors: [{ type: 'ToolBar', name: 'Timeline tools' }]
      })
      if (change === 'modal') state.modal = 'hit'
      if (change === 'hover') state.hoverId = 'other'
      const r = await result(control.click(105, 110, 'left', 1, change === 'modified' ? ['ctrl'] : []))
      expect(r._tag).toBe(change === 'none' ? 'Success' : 'Failure')
      expect(state.pressed).toEqual(change === 'none' ? single : [])
    }
  }
})
