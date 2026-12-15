import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { activationKey, makeDispatch } from '../../src/main/computer/dispatch'
import { DesktopInputError, type FocusedControl, type KeyCheck, type Platform, type WindowInfo } from '../../src/main/computer/platform/types'
import { fakePlatform } from './fakes'

const workspace = { process: 'editor', title: 'Workspace', id: 'window-1' }
const field = { type: 'TextArea', name: 'Draft', id: 'field-1', scopeId: 'document-1' }
const canvas = { type: 'Canvas', name: '', id: 'surface-1', scopeId: 'document-2' }
const timeline = { type: 'Group', name: 'Timeline', id: 'group-1', scopeId: 'sequence-1' }

function fixture(os: Platform['name']) {
  const state = {
    window: { ...workspace } as WindowInfo,
    focus: { ...canvas } as FocusedControl | null,
    foreground: {} as Partial<WindowInfo>,
    atPress: {} as Partial<FocusedControl>
  }
  const checks: (KeyCheck | undefined)[] = []
  const pressed: string[] = []
  const { p } = fakePlatform({
    name: os,
    focused: async purpose => purpose === 'history' ? state.focus : null,
    foreground: async () => state.window,
    actualForeground: async () => ({ ...state.window, ...state.foreground }),
    keys: async (combo, check) => {
      checks.push(check)
      const live = { ...state.focus, ...state.atPress }
      if (!check || check.focusId !== live.id || check.scopeId !== live.scopeId)
        throw new DesktopInputError('target_changed')
      pressed.push(combo)
    }
  })
  const dispatch = makeDispatch(p, () => Effect.die('Unexpected approval for a history shortcut'))
  const run = (combo: string) => Effect.runPromise(Effect.result(dispatch(
    state.window, { kind: 'keys', combo }, () => true, ({ keyCheck }) => p.keys(combo, keyCheck)
  )))
  return { state, checks, pressed, run }
}

for (const os of ['windows', 'linux', 'macos'] as const) {
  const undo = os === 'macos' ? 'cmd+z' : 'ctrl+z'
  const redo = os === 'macos' ? 'cmd+shift+z' : 'ctrl+y'
  const combos = os === 'macos'
    ? ['cmd+z', 'cmd+shift+z', 'Command+Z', 'meta+shift+z']
    : ['ctrl+z', 'ctrl+y', 'ctrl+shift+z', 'Control+Y', ...(os === 'windows' ? ['cmd+z', 'command+shift+z'] : [])]
  test(os + ' undo and redo bind each press to the focused control and its editing scope', async () => {
    for (const focus of [field, canvas, timeline]) {
      const { state, checks, pressed, run } = fixture(os)
      state.focus = focus
      for (const combo of combos) expect((await run(combo))._tag).toBe('Success')
      expect(checks).toEqual(combos.map(() => ({ focusId: focus.id, scopeId: focus.scopeId })))
      expect(pressed).toEqual(combos)
    }
  })

  test(os + ' history requires a nonempty editing scope before native delivery', async () => {
    const { state, checks, run } = fixture(os)
    for (const focus of [field, canvas, timeline]) {
      state.focus = { ...focus }
      delete state.focus.scopeId
      expect(await run(undo)).toMatchObject({ _tag: 'Failure', failure: { reason: 'missing_identity' } })
      state.focus.scopeId = ''
      expect(await run(redo)).toMatchObject({ _tag: 'Failure', failure: { reason: 'missing_identity' } })
    }
    expect(checks).toEqual([])
  })

  test(os + ' a modal or changed foreground stops history before native delivery', async () => {
    const { state, checks, run } = fixture(os)
    state.window.modal = true
    expect(await run(undo)).toMatchObject({ _tag: 'Failure', failure: { reason: 'unsafe_ancestor' } })
    state.window.modal = false
    for (const change of [{ modal: true }, { id: 'other' }, { blocked: true }]) {
      state.foreground = change
      expect(await run(redo)).toMatchObject({ _tag: 'Failure', failure: { reason: 'target_changed' } })
    }
    expect(checks).toEqual([])
  })

  test(os + ' a changed focus or document reusing the same control ID blocks history without retry', async () => {
    for (const focus of [field, canvas, timeline]) {
      for (const change of [{ id: 'replacement' }, { scopeId: 'other-document' }, { scopeId: undefined }]) {
        const { state, checks, pressed, run } = fixture(os)
        state.focus = focus
        state.atPress = change
        for (const combo of [undo, redo]) {
          expect(await run(combo)).toMatchObject({ _tag: 'Failure', failure: { reason: 'target_changed' } })
        }
        expect(checks).toEqual([undo, redo].map(() => ({ focusId: focus.id, scopeId: focus.scopeId })))
        expect(pressed).toEqual([])
      }
    }
  })

  test(os + ' rejects non-history shortcuts even with a verified focus', async () => {
    const { checks, run } = fixture(os)
    const unsupported = {
      windows: ['meta+z', 'meta+shift+z', 'meta+y'],
      linux: ['cmd+z', 'command+shift+z', 'meta+z', 'cmd+y'],
      macos: ['ctrl+z', 'control+shift+z', 'ctrl+y', 'cmd+y', 'command+y', 'meta+y']
    }
    for (const combo of unsupported[os]) {
      expect(activationKey(combo)).toBeTruthy()
      expect(await run(combo)).toMatchObject({ _tag: 'Failure', failure: { reason: 'ambiguous' } })
    }
    expect(checks).toEqual([])
  })
}

test('malformed history chords cannot bypass dispatch or use a verified surface', async () => {
  const { checks, run } = fixture('windows')
  for (const combo of [
    'ctrl++z', 'cmd+shift++z', 'ctrl+ctrl+y', 'z+ctrl', 'shift+cmd+z', 'ctrl+alt+z',
    'Control_L+z', 'Control_R+y', 'Super_L+z', 'ctrl+U007A', 'ctrl+0x7a',
    'ctrl+U7a', 'ctrl+U07a', 'ctrl+U00000007a', 'ctrl+U79', 'Undo', 'Redo', 'tab ctrl+U7a',
    'ctrl+shift+y', 'cmd+shift+y', 'c t r l+z', 'ctrl+z tab', 'tab cmd+shift+z'
  ]) {
    expect(activationKey(combo)).toBe('ambiguous')
    expect((await run(combo))._tag).toBe('Failure')
  }
  expect(checks).toEqual([])
})

test('history shortcuts require stable focus and window IDs and reject unrelated controls', async () => {
  const { state, checks, run } = fixture('linux')
  for (const focus of [
    null, { ...field, id: undefined }, { ...canvas, id: '' },
    { type: 'Button', name: 'Send', id: 'submit', scopeId: field.scopeId },
    { type: 'Link', name: 'Workspace', id: 'link', scopeId: field.scopeId }
  ]) {
    state.focus = focus
    expect((await run('ctrl+z'))._tag).toBe('Failure')
  }
  state.focus = canvas
  delete state.window.id
  expect((await run('ctrl+y'))._tag).toBe('Failure')
  expect(checks).toEqual([])
})
