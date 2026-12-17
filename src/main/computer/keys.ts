import type { DesktopPlatform } from './desktop'

export const macShortcutDescription = 'One key, optionally with Cmd, Option, Ctrl or Shift joined by + (Cmd+Space, Cmd+Tab, Cmd+L). ' +
  'Use A–Z, 0–9, US punctuation, Numpad0–Numpad9, F1–F20, Space, Enter, Tab, Escape, Backspace, Delete, Insert, ' +
  'arrows, Home, End, PageUp or PageDown. Use Shift for uppercase. Send sequences as separate actions and text via type_text.'

export const shortcutDescription = 'One key, optionally with Ctrl, Alt, Shift or Win joined by + (Ctrl+Shift+Left, Ctrl+Plus). ' +
  'Use A–Z, 0–9, US punctuation, Numpad0–Numpad9, F1–F24, Space, Enter, Tab, Escape, Backspace, Delete, Insert, ' +
  'arrows (ArrowLeft etc.), Home, End, PageUp, PageDown, Menu, PrintScreen, Pause, CapsLock, NumLock or ScrollLock. ' +
  'Letters are case-insensitive. Use Shift for uppercase. Send sequences as separate actions and text via type_text.'

const modifiers = new Map(Object.entries({
  ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', opt: 'alt', shift: 'shift',
  win: 'win', windows: 'win', super: 'win', meta: 'win'
}))

const macModifiers = new Map(Object.entries({
  ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', opt: 'alt', shift: 'shift',
  cmd: 'cmd', command: 'cmd', super: 'cmd', meta: 'cmd'
}))

const names = new Map(Object.entries({
  enter: 'enter', return: 'enter', tab: 'tab', space: 'space', spacebar: 'space',
  escape: 'escape', esc: 'escape', backspace: 'backspace', bksp: 'backspace',
  delete: 'delete', del: 'delete', insert: 'insert', ins: 'insert', home: 'home', end: 'end',
  pageup: 'pageup', pgup: 'pageup', prior: 'pageup',
  pagedown: 'pagedown', pgdown: 'pagedown', pgdn: 'pagedown', next: 'pagedown',
  left: 'left', right: 'right', up: 'up', down: 'down',
  arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down',
  menu: 'menu', contextmenu: 'menu', apps: 'menu', printscreen: 'printscreen', prtsc: 'printscreen',
  capslock: 'capslock', numlock: 'numlock', scrolllock: 'scroll', pause: 'pause', break: 'pause',
  plus: '+', minus: '-', comma: ',', period: '.', dot: '.', slash: '/', backslash: '\\',
  semicolon: ';', equal: '=', equals: '=', quote: "'", apostrophe: "'", backtick: '`',
  backquote: '`', grave: '`', bracketleft: '[', bracketright: ']'
}))

// Send physical US punctuation keys. Do not infer Shift from the case of a letter.
const shifted = new Map(Object.entries({
  '~': '`', '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9',
  ')': '0', '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/'
}))

function singleKey(key: string, modifiers: Map<string, string>): string {
  if (/^(?:[a-z0-9]|numpad[0-9]|f(?:[1-9]|1[0-9]|2[0-4]))$/.test(key)) return key
  if (/^(?:key[a-z]|(?:digit|d)[0-9])$/.test(key)) return key.slice(-1)
  if (key.length === 1 && ("-=[]\\;',./`".includes(key) || shifted.has(key))) return key

  // Normalize separators only in known multiword key names, never arbitrary input.
  const name = key.replace(/^(arrow|page|pg|space|back|scroll|caps|num|print|context|bracket)[ _-](?=[a-z])/, '$1')
  const resolved = modifiers.get(key) ?? names.get(name)
  if (resolved) return resolved
  throw new Error('Unsupported shortcut key. Use one key name such as Enter, ArrowLeft or F1, with + between keys (Ctrl+L). Use type_text for text.')
}

/** Errors reach the model and diagnostic logs. Never include the submitted keys. */
export function parseShortcut(combo: string, platform: DesktopPlatform = 'windows'): string[] {
  const mac = platform === 'macos'
  const aliases = mac ? macModifiers : modifiers
  if (combo === ' ') return ['space']
  const parts = combo.trim().toLowerCase().split('+').map(s => s.trim())
  if (parts.includes('[key hidden]'))
    throw new Error('A hidden key in history is a placeholder. Choose a fresh shortcut from the current screen or click the control.')
  if (!mac && (parts.includes('cmd') || parts.includes('command')))
    throw new Error('Command is ambiguous on this desktop. Specify Ctrl for a control shortcut or Win for the system key.')

  if (mac && (parts.includes('win') || parts.includes('windows')))
    throw new Error('Use Cmd for the Command key on macOS.')

  // A final literal "+" has two empty parts, both alone and after a separator (Ctrl++).
  if (parts.at(-1) === '' && parts.at(-2) === '') parts.splice(-2, 2, '+')
  if (parts.includes(''))
    throw new Error('Incomplete shortcut. Use Ctrl+A for a chord, Space for a space and Plus for a plus sign.')

  const key = parts.pop()!
  const keys: string[] = []
  for (const part of parts) {
    const modifier = aliases.get(part)
    if (!modifier) throw new Error(`Only ${mac ? 'Cmd, Option, Ctrl or Shift' : 'Ctrl, Alt, Shift or Win'} may precede a key. Send successive keys as separate press_keys actions.`)
    if (keys.includes(modifier)) throw new Error('Use each shortcut modifier only once.')
    keys.push(modifier)
  }

  const resolved = singleKey(key, aliases)
  if (mac && /^(?:f2[1-4]|menu|printscreen|capslock|numlock|scroll|pause)$/.test(resolved))
    throw new Error('This key is unavailable on macOS. Use a supported shortcut.')
  if (keys.includes(resolved)) throw new Error('Use each shortcut modifier only once.')
  const base = shifted.get(resolved)
  if (base && !keys.includes('shift')) keys.push('shift')
  return [...keys, base ?? resolved]
}
