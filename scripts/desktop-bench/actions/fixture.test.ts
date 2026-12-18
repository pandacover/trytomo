import { expect, test } from 'bun:test'
import { decode, fixture, tasks } from './fixture'

const rename: { kind: string, text?: string, combo?: string, expect?: { focus: string, value: string } }[] = [
  { kind: 'press_keys', combo: 'Ctrl+A', expect: { focus: 'Name', value: 'Pine' } },
  { kind: 'type_text', text: 'Cedar', expect: { focus: 'Name', value: 'Cedar' } },
  { kind: 'press_keys', combo: 'Enter' }
]
function bothFormats(actions: typeof rename) {
  const individual = actions.map(({ kind, ...args }, i) => ({
    name: kind, arguments: JSON.stringify(args), call_id: String(i)
  }))
  const array = [{ name: 'computer', arguments: JSON.stringify({ actions }), call_id: '0' }]
  return [decode(individual, false), decode(array, true)]
}

test('multiple individual calls and one ordered array both save in one batch', () => {
  for (const actions of bothFormats(rename)) {
    const gui = fixture(tasks[0]!)
    expect(gui.execute(actions)).toEqual(['verified', 'verified', 'sent'])
    expect(gui.saved()).toBe(true)
  }
})

test('failed and missing intermediate checks stop both batches', () => {
  for (const check of [undefined, { focus: 'Wrong', value: 'Cedar' }]) {
    for (const actions of bothFormats([rename[0]!, { ...rename[1]!, expect: check }, rename[2]!])) {
      const gui = fixture(tasks[0]!)
      expect(gui.execute(actions)).toEqual(['verified', check ? 'check failed' : 'sent'])
      expect(gui.saved()).toBe(false)
    }
  }
})

test('confirmation needs the revealed code after the label has been submitted', () => {
  const gui = fixture(tasks[2]!)
  expect(gui.screen()).not.toContain('7392')
  gui.execute([{ kind: 'type_text', text: 'Atlas', expect: { focus: 'Label' } }, { kind: 'press_keys', combo: 'Enter' }])
  expect(gui.saved()).toBe(false)
  expect(gui.screen()).toContain('7392')
  gui.execute([{ kind: 'type_text', text: '7392', expect: { focus: 'Code' } }, { kind: 'press_keys', combo: 'Enter' }])
  expect(gui.saved()).toBe(true)
})
