import { expect, test } from 'bun:test'
import { toolLogInput } from '../src/main/agent/runtime/toolLog'
import { parseShortcut } from '../src/main/computer/keys'

test('normalizes keyboard shortcuts before Windows input', () => {
  expect(parseShortcut('  ConTRol + ShiFt + KeyL ')).toEqual(['ctrl', 'shift', 'l'])
  expect(parseShortcut('L')).toEqual(['l'])
  expect(parseShortcut(' ')).toEqual(['space'])
  expect(parseShortcut('Shift+Spacebar')).toEqual(['shift', 'space'])
  expect(parseShortcut('Super')).toEqual(['win'])
  expect(parseShortcut('Windows+Option+PrtSc')).toEqual(['win', 'alt', 'printscreen'])
  expect(parseShortcut('Meta + Context Menu')).toEqual(['win', 'menu'])
  for (let i = 0; i <= 9; i++) {
    expect(parseShortcut(String(i))).toEqual([String(i)])
    expect(parseShortcut('Ctrl+Digit' + i)).toEqual(['ctrl', String(i)])
    expect(parseShortcut('Numpad' + i)).toEqual(['numpad' + i])
  }
  for (let i = 1; i <= 24; i++) expect(parseShortcut('F' + i)).toEqual(['f' + i])
})

test('navigation and named keys accept common aliases', () => {
  const examples = {
    ArrowLeft: 'left', 'Arrow Down': 'down', 'Page Up': 'pageup', PgDn: 'pagedown', Page_Down: 'pagedown',
    'Page-Up': 'pageup', Esc: 'escape', Return: 'enter', Del: 'delete', Ins: 'insert', Bksp: 'backspace',
    CapsLock: 'capslock', ScrollLock: 'scroll', NumLock: 'numlock', Pause: 'pause'
  }
  for (const [alias, key] of Object.entries(examples)) expect(parseShortcut(alias)).toEqual([key])
})

test('punctuation uses the underlying US key and applies Shift at most once', () => {
  expect(parseShortcut('+')).toEqual(['shift', '='])
  for (const shortcut of ['Ctrl++', 'Ctrl + +', 'Ctrl+Plus', 'Ctrl+Shift++'])
    expect(parseShortcut(shortcut)).toEqual(['ctrl', 'shift', '='])
  expect(parseShortcut('Ctrl+=')).toEqual(['ctrl', '='])
  expect(parseShortcut('Ctrl+-')).toEqual(['ctrl', '-'])
  expect(parseShortcut('Backquote')).toEqual(['`'])
  expect(parseShortcut('BracketLeft')).toEqual(['['])
  const normal = "`1234567890-=[]\\;',./"
  const shifted = '~!@#$%^&*()_+{}|:"<>?'
  for (const [i, key] of [...normal].entries()) {
    expect(parseShortcut(key)).toEqual([key])
    expect(parseShortcut(shifted[i]!)).toEqual(['shift', key])
  }
})

test('rejects malformed or ambiguous shortcuts and suggests a correction without echoing input', () => {
  for (const combo of ['', '  ', 'Ctrl+', 'Ctrl+++', 'Ctrl++L', 'Ctrl+  '])
    expect(() => parseShortcut(combo)).toThrow('Incomplete shortcut')
  for (const combo of ['Ctrl-L', 'F25', 'F0', 'Numpad10', 'constructor', '🐈', '42', 'Space-'])
    expect(() => parseShortcut(combo)).toThrow('type_text')
  expect(() => parseShortcut('Ctrl+Control+K')).toThrow('only once')
  expect(() => parseShortcut('Ctrl+Ctrl')).toThrow('only once')
  expect(() => parseShortcut('A+B')).toThrow('separate press_keys')
  expect(() => parseShortcut('Ctrl+K Ctrl+S')).toThrow('separate press_keys')
  expect(() => parseShortcut('Command+V')).toThrow('Ctrl')
  expect(() => parseShortcut('[key hidden]')).toThrow('placeholder')
  for (const combo of ['myPrivateValue', 'myPrivateValue+L', 'Ctrl+myPrivateValue', 'myPrivateValue+']) {
    expect(() => parseShortcut(combo)).toThrow()
    expect(() => parseShortcut(combo)).not.toThrow(/myPrivateValue/i)
  }
})

test('journal and replay inputs keep individual printable keys and aliases hidden', () => {
  for (const combo of ['K', 'Shift+L', 'KeyL', 'Digit3', 'Numpad5', 'Shift+1', '#', 'Plus', 'myPrivateValue']) {
    const action = { kind: 'press_keys', combo }
    expect(toolLogInput('mcp__computer__computer', { actions: [action] })).toEqual({
      actions: [{ kind: 'press_keys', combo: '[key hidden]' }]
    })
    expect(toolLogInput('mcp__computer__press_keys', { combo })).toEqual({ combo: '[key hidden]' })
    expect(action.combo).toBe(combo)
  }
})

test('Mac shortcuts keep Command, Control and Option distinct', () => {
  const mac = (combo: string) => parseShortcut(combo, 'macos')
  expect(mac('Command+Space')).toEqual(['cmd', 'space'])
  expect(mac('Meta+Tab')).toEqual(['cmd', 'tab'])
  expect(mac('Control+Option+Shift+Left')).toEqual(['ctrl', 'alt', 'shift', 'left'])
  expect(mac('Cmd++')).toEqual(['cmd', 'shift', '='])
  expect(mac('Cmd+Backquote')).toEqual(['cmd', '`'])
  expect(() => mac('Win+S')).toThrow('Cmd')
  expect(() => mac('Cmd+Meta+K')).toThrow('once')
  expect(() => mac('F21')).toThrow('unavailable')
})
