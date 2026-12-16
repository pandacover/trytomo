import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { Effect } from 'effect'
import { makeControl } from '../../src/main/computer/control'
import { makeLinuxPlatform } from '../../src/main/computer/platform/linux'

// Exercise the real adapter and dispatcher. Only the process boundary is fake.
// The fake X server and the AT-SPI helper agree on the foreground client.
function fixture(fault?: 'missing' | 'hover' | 'lost' | 'replacement' | 'document', edit = false) {
  const element = { type: 'Button', name: 'Undo', nativeId: ':1.7/control/3', x: 25, y: 35, width: 30, height: 30, disabled: false }
  const hit = {
    ...element, hitId: 'native-proof', enabled: true, modal: false, actions: ['invoke'],
    ancestors: [{ type: 'ToolBar', name: 'Drawing tools' }]
  }
  const requests: { op: string; marker: string; expected?: unknown }[] = []
  const raw: string[][] = []
  const presses: string[] = []
  const output = (value: string) => ({ out: Buffer.from(value), err: '', code: 0, timedOut: false })
  const platform = makeLinuxPlatform({
    ownerPid: 7,
    run: async (command, args, options) => {
      if (command === 'xprop') return output(args[0] === '-root' ? '_NET_ACTIVE_WINDOW(WINDOW): window id # 0x15' :
        '_NET_WM_NAME(UTF8_STRING) = "Workspace"\nWM_CLASS(STRING) = "editor", "Editor"\n_NET_WM_PID(CARDINAL) = 5000000')
      if (command === 'xwininfo') return output('Absolute upper-left X: 10\nAbsolute upper-left Y: 20\nWidth: 800\nHeight: 500')
      if (command === 'xdotool') {
        if (args[0] === 'getmouselocation') return output('X=40\nY=50')
        raw.push(args)
        return output('')
      }
      if (command !== 'python3') throw Error('Unexpected tool ' + command)
      const request = JSON.parse(String(options.input))
      requests.push(request)
      const reply = (result: unknown) => output(JSON.stringify({ result }))
      if (fault === 'missing' && !request.raw) throw Error('No module named gi')
      switch (request.op) {
        case 'tree': return reply({ elements: [element], truncated: false })
        case 'state': return reply(element)
        case 'focused':
          if (!edit) return reply(element)
          return reply({ ...element, type: 'Edit', name: 'Draft',
            ...(request.purpose === 'history' ? { scopeId: 'document-1' } : { value: 'text' }) })
        case 'point': return reply(fault === 'replacement' ? { ...hit, nativeId: 'other' } : hit)
        case 'keys':
        case 'click':
          if (fault === 'document') return output(JSON.stringify({ reason: 'target_changed' }))
          if (fault === 'hover') return output(JSON.stringify({ reason: 'target_changed', moved: true }))
          presses.push(request.op)
          if (fault === 'lost') {
            writeFileSync(request.marker, JSON.stringify({ button: 1, keys: [] }))
            throw Error('Lost helper response')
          }
          return reply(null)
        default: throw Error('Unexpected request')
      }
    }
  })
  const control = makeControl(platform)
  const click = () => control.click(40, 50, 'left', 1)
  return { requests, raw, presses, platform, control, click }
}

test('Linux binds the active X11 client and AT-SPI hit to the press', async () => {
  const f = fixture()
  await Effect.runPromise(f.click())
  expect(f.requests.map(r => r.op)).toEqual(['point', 'click'])
  expect(f.requests[1]).toMatchObject({
    ownerPid: 7, pid: 5000000, x: 40, y: 50, button: 'left', count: 1, hitId: 'native-proof',
    window: { id: '0x15', title: 'Workspace', bounds: { x: 10, y: 20, width: 800, height: 500 } }
  })
  expect(f.presses).toEqual(['click'])
  expect(f.raw).toEqual([])
})

test('Linux clicks through X11 when AT-SPI is missing', async () => {
  const f = fixture('missing')
  await Effect.runPromise(f.click())
  expect(f.requests[1]).toMatchObject({ op: 'click', raw: true, x: 40, y: 50 })
  expect(f.requests[1]).not.toHaveProperty('hitId')
  expect(f.presses).toEqual(['click'])
})

test('Linux raw clicks round coordinates and clamp both axes to the X11 root', async () => {
  const f = fixture('missing')
  await f.platform.click(-5.7, 12.8, 'left', 1)
  await f.platform.click(14.7, -3.6, 'left', 1)
  expect(f.requests[0]).toMatchObject({ op: 'click', raw: true, x: 0, y: 13 })
  expect(f.requests[1]).toMatchObject({ op: 'click', raw: true, x: 15, y: 0 })
  expect(f.presses).toEqual(['click', 'click'])
})

test('Linux does not fall back after a verified hover hit changes', async () => {
  const f = fixture('hover')
  const result = await Effect.runPromise(Effect.result(f.click()))
  expect(result).toMatchObject({ _tag: 'Failure', failure: { decision: { reason: 'target_changed' } } })
  expect(f.presses).toEqual([])
  expect(f.raw).toEqual([])
})

test('Linux releases an outstanding press after a lost helper response without replaying the call', async () => {
  const f = fixture('lost')
  const result = await Effect.runPromise(Effect.result(f.click()))
  expect(result).toMatchObject({ _tag: 'Failure', failure: { decision: { reason: 'uncertain_delivery' } } })
  expect(f.presses).toEqual(['click'])
  expect(f.raw).toEqual([['mouseup', '1']])
})

test('Linux retained IDs preserve native identity across enumerations and reject a replacement', async () => {
  for (const changed of [false, true]) {
    const f = fixture(changed ? 'replacement' : undefined)
    const item = (await Effect.runPromise(f.control.uiTree(10))).elements[0]!
    const next = (await Effect.runPromise(f.control.uiTree(10))).elements[0]!
    expect(next.id).not.toBe(item.id)
    expect(await Effect.runPromise(f.control.elementRect(item.id))).toEqual({ x: 25, y: 35, width: 30, height: 30 })
    const result = await Effect.runPromise(Effect.result(f.control.invoke(item.id)))
    expect(result._tag).toBe(changed ? 'Failure' : 'Success')
    expect(f.requests.find(r => r.op === 'state')?.expected).toMatchObject({ nativeId: item.nativeId })
    expect(f.presses).toEqual(changed ? [] : ['click'])
    expect(f.raw).toEqual([])
  }
})

test('Linux editor keys work without document-scope evidence', async () => {
  const f = fixture()
  await Effect.runPromise(f.control.keys('ctrl+z'))
  expect(f.requests.at(-1)).toMatchObject({ op: 'focused', purpose: 'history' })
  expect(f.presses).toEqual([])
  expect(f.raw).toEqual([['key', '--clearmodifiers', 'ctrl+z']])
})

test('Linux checks history against the same document without changing ordinary focus reads', async () => {
  for (const changed of [false, true]) {
    const f = fixture(changed ? 'document' : undefined, true)
    expect(await f.platform.focused!()).toMatchObject({ type: 'Edit', value: 'text' })
    expect(f.requests[0]).not.toHaveProperty('purpose')
    const result = await Effect.runPromise(Effect.result(f.control.keys('ctrl+shift+z')))
    expect(f.requests[1]).toMatchObject({ op: 'focused', purpose: 'history' })
    expect(f.requests.at(-1)).toMatchObject({
      op: 'keys', focusId: ':1.7/control/3', scopeId: 'document-1', chord: 'ctrl+shift+z'
    })
    if (changed) expect(result).toMatchObject({ _tag: 'Failure', failure: { decision: { reason: 'target_changed' } } })
    else expect(result._tag).toBe('Success')
    expect(f.presses).toEqual(changed ? [] : ['keys'])
    expect(f.raw).toEqual([])
  }
})

test('Linux refuses a guarded history shortcut without a scope or point check', async () => {
  const f = fixture()
  await expect(f.platform.keys('ctrl+y', { focusId: 'field' })).rejects.toMatchObject({ reason: 'missing_identity' })
  expect(f.requests).toEqual([])
  expect(f.raw).toEqual([])
})

test('Stop during Linux ownership lookup cannot start a new input helper', async () => {
  const { makeLinuxAccess } = await import('../../src/main/computer/platform/linuxAccess')
  let runs = 0
  const access = makeLinuxAccess(1, async () => ({ pid: 42, window: { title: 'Editor', process: 'editor' } }),
    async () => { runs++; return '{"result":null}' })
  const click = access.click(1, 2, 'left', 1, [], 'hit')
  const keys = access.keys('ctrl+z', { focusId: 'field', scopeId: 'document-1' })
  access.cancel()
  for (const result of await Promise.allSettled([click, keys]))
    expect(result).toMatchObject({ status: 'rejected', reason: { reason: 'target_changed' } })
  expect(runs).toBe(0)
})
