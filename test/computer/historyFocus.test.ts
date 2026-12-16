import { expect, test } from 'bun:test'
import { Effect } from 'effect'
import { makeDispatch } from '../../src/main/computer/dispatch'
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
      if (check && (check.focusId !== live.id || check.scopeId !== live.scopeId))
        throw new DesktopInputError('target_changed')
      pressed.push(combo)
    }
  })
  const dispatch = makeDispatch(p)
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

  test(os + ' can use undo and redo without a readable editing scope', async () => {
    const { state, checks, run } = fixture(os)
    state.focus = null
    expect((await run(undo))._tag).toBe('Success')
    state.focus = { ...field, scopeId: undefined }
    expect((await run(redo))._tag).toBe('Success')
    expect(checks).toEqual([undefined, undefined])
  })

  test(os + ' a modal or changed foreground stops history before native delivery', async () => {
    const { state, checks, run } = fixture(os)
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

  test(os + ' leaves other supported chords to the native parser', async () => {
    const { checks, run } = fixture(os)
    for (const combo of ['enter', 'alt+s', 'ctrl+k', 'delete']) expect((await run(combo))._tag).toBe('Success')
    expect(checks).toEqual([undefined, undefined, undefined, undefined])
  })
}
