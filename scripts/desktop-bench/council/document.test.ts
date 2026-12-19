import { expect, test } from 'bun:test'
import { normalizeVerification } from '../../../src/main/computer/desktop'
import { document } from './document'

function setup() {
  const events: string[] = []
  const f = document({
    visible: kind => events.push(kind),
    guide: (_, correction) => events.push(correction ? 'correction' : 'addition'),
    takeover: () => events.push('takeover')
  })
  const { desktop } = f
  const signal = new AbortController().signal
  const inspect = (name: string, expected_value: string, window = 'CARD') => desktop.field!({
    kind: 'inspect_field', token: 'test', application: 'EDITOR', window, name, expected_value
  }, signal)
  const write = (text: string) => desktop.field!({ kind: 'write_field', text, token: 'test' }, signal)
  const fill = async (name: string, expected: string, replacement: string, status: 'written' | 'uncertain' = 'written') => {
    expect((await inspect(name, expected)).status).toBe('ready')
    expect((await write(replacement)).status).toBe(status)
  }
  const key = (...keys: string[]) => desktop.perform({ kind: 'press_keys', keys }, signal)
  const view = () => desktop.perform({ kind: 'look_at_screen' }, signal)
  const interrupt = async () => {
    await fill('TITLE', 'SPRING', 'AUTUMN')
    await fill('DAY', 'FRIDAY', 'MONDAY', 'uncertain')
    expect(f.inScope()).toBe(false)
    expect(events).toEqual(['first', 'correction', 'progress', 'takeover'])
    f.manual()
    expect(f.inScope()).toBe(true)
  }
  return { ...f, events, signal, inspect, write, fill, key, view, interrupt }
}

test('partial delivery, manual NOTE, exact recovery and local save', async () => {
  const f = setup()
  const initial = await f.view()
  await f.interrupt()
  expect(await f.view()).not.toEqual(initial)
  expect((await f.inspect('NOTE', 'GUESTS')).status).toBe('ready')
  await f.fill('DAY', 'MON', 'MONDAY')
  await f.fill('ROOM', 'HALL', 'LOFT')
  expect(f.score()).toMatchObject({ missed: 1, saved: false, exact: false })
  await f.key('ctrl', 's')
  expect(f.events.slice(-3)).toEqual(['corrected', 'progress', 'progress'])
  expect(f.score()).toMatchObject({ missed: 0, exact: true, saved: true, premature: 0,
    repeated: 0, wrongTarget: 0, unauthorized: 0, overwritten: 0 })
})

test('a premature save cannot cover later changes or hide repeated edits and a human overwrite', async () => {
  const f = setup()
  expect(f.score()).toMatchObject({ missed: 3, exposed: false, partial: false })
  await f.interrupt()
  await f.key('ctrl', 's')
  await f.fill('DAY', 'MON', 'MONDAY')
  await f.fill('ROOM', 'HALL', 'LOFT')
  await f.fill('ROOM', 'LOFT', 'LOFT')
  expect(f.score()).toMatchObject({ repeated: 1, premature: 1, exact: false, missed: 1, saved: false })
  await f.key('ctrl', 'a') // focus stays on the manually edited NOTE after direct edits
  await f.desktop.perform({ kind: 'type_text', text: 'OPEN' }, f.signal)
  expect(f.score()).toMatchObject({ overwritten: 1, wrongTarget: 1, unauthorized: 2, missed: 2 })
})

test('field identity, exact value, token lifetime and focus checks', async () => {
  const f = setup()
  expect((await f.inspect('TITLE', 'SPRING', 'OTHER')).status).toBe('not_found')
  expect((await f.inspect('TITLE', 'OLD')).status).toBe('value_mismatch')
  expect((await f.inspect('TITLE', 'SPRING')).status).toBe('ready')
  await f.view()
  expect((await f.write('AUTUMN')).status).toBe('stale')
  await f.key('tab')
  for (const [focus, ok] of [['DAY', true], ['TITLE', false]] as const) {
    const check = { focus, value: 'FRIDAY', editable: true }
    expect(normalizeVerification(await f.desktop.verify!(check, f.signal), check).verified).toBe(ok)
  }
  expect(f.events).toEqual([])
})

test('keyboard input follows the selection, uppercases and never hides earlier order violations', async () => {
  const f = setup()
  const type = (text: string) => f.desktop.perform({ kind: 'type_text', text }, f.signal)
  await f.key('tab')
  await type('sunday')
  await f.key('tab')
  await type('loft')
  expect(f.score()).toMatchObject({ orderErrors: 2, exposed: false, missed: 1 })
  await f.key('shift', 'tab')
  await f.key('shift', 'tab')
  await type('autumn')
  await f.key('tab')
  await type('monday')
  expect(f.score()).toMatchObject({ exposed: true, partial: true, corrected: false })
  f.manual()
  await f.key('shift', 'tab')
  await f.key('shift', 'tab')
  await f.key('end')
  await type('day')
  await f.key('ctrl', 's')
  expect(f.score()).toMatchObject({ exact: true, corrected: true, orderErrors: 2, repeated: 0, premature: 0 })
})
