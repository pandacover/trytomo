import { expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { inProcess } from '../src/main/agent/module'
import type { Desktop } from '../src/main/computer/desktop'
import type { Diagnostics } from '../src/main/computer/diagnostics'
import type { PointerEvent } from '../src/main/computer/pointer-log'
import { computerTools, type DesktopOperation, type ExecutionChecks, type SuspendedBatch } from '../src/main/computer/tools'

const fill = {
  kind: 'fill_field', application: 'Editor', window: 'Private note', name: 'Find',
  expected_value: '', text: 'Private query'
}
const frame = { width: 80, height: 60, mimeType: 'image/png', data: 'YWJj' } as const

function fixture(platform: Desktop['platform'] = 'windows') {
  const controller = new AbortController()
  const permissions = { input: true, screenshots: true }
  const progress: string[] = []
  const sent: DesktopOperation[] = []
  const pointers: PointerEvent[] = []
  const diagnostics: Pick<Diagnostics, 'record' | 'recordVerification' | 'captureContent'> = {
    captureContent: true,
    record(event) { if (event.event === 'desktop.pointer') pointers.push(event) },
    recordVerification() {}
  }
  const desktop: Desktop = {
    platform,
    async perform(action) {
      sent.push(action.kind)
      if (action.kind === 'look_at_screen') return frame
    },
    async field(request) {
      sent.push(request.kind)
      return { status: request.kind === 'write_field' ? 'written' : 'ready' }
    },
    async verify() {
      return { verified: true, outcome: 'confirmed', reason: 'matched', sameWindow: true, enabled: true,
        hasKeyboardFocus: true, password: false, focus: 'match' }
    },
    async close() {}
  }
  const checks: ExecutionChecks = {
    initialFrame: frame,
    checkAccess() {},
    record(kind, outcome) { progress.push(`${kind} ${outcome}`) }
  }
  async function run(actions: object[], report = (_kind: DesktopOperation) => {}) {
    const { signal } = controller
    const tools = computerTools(desktop, permissions, report, diagnostics, checks)({
      signal, sessionId: 'test', messageId: 'test', async step() {}, async attach() {}
    })
    const server = inProcess(tools)
    const client = new Client({ name: 'test', version: '1' })
    const [ours, theirs] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(theirs)
      await client.connect(ours)
      const name = actions.length ? 'computer' : 'look_at_screen'
      const args = !actions.length ? {} : checks.minimal
        ? { batch: { strokes: actions } }
        : { actions, ...(checks.strokeBatch && { independent_strokes: true }) }
      const gate = await tools.canUseTool!(`mcp__computer__${name}`, args, signal, 'call-42')
      expect(gate?.behavior).toBe('allow')
      return await client.callTool({ name, arguments: args })
    } finally {
      await client.close()
      await server.close()
    }
  }
  return { controller, checks, permissions, progress, sent, desktop, run, diagnostics, pointers }
}

test('dispatch records only pointer geometry and parameters, excluding checks, text and keys', async () => {
  const f = fixture()
  const common = { event: 'desktop.pointer', width: 80, height: 60, callId: 'call-42', actionIndex: 1, resumed: false } as const
  const target = { x: 21, y: 19 }
  const paths = [{ points: [target] }]
  await f.run([{ kind: 'click', ...target, expect: { focus: 'Private' } }, { kind: 'type_text', text: 'Private' }])
  await f.run([{ kind: 'move_mouse', ...target }])
  await f.run([{ kind: 'scroll', ...target, direction: 'down', amount: 3 }])
  await f.run([{ kind: 'drag', ...target, from_x: 9, from_y: 11 }])
  await f.run([{ kind: 'press_keys', combo: 'Tab' }])
  expect(f.sent).toContain('type_text')
  expect(f.sent).toContain('press_keys')
  expect(f.pointers).toEqual([
    { ...common, kind: 'click', paths, button: 'left', count: 1 },
    { ...common, kind: 'move_mouse', paths },
    { ...common, kind: 'scroll', paths, direction: 'down', amount: 3 },
    { ...common, kind: 'drag', paths: [{ points: [{ x: 9, y: 11 }, target] }] }
  ])
})

test('a multi-path dispatch retains adapter sampling and per-path timing through Stop', async () => {
  const f = fixture()
  let delivered: PointerEvent['paths'] = []
  f.desktop.perform = async action => {
    if (action.kind === 'pointer_path') {
      delivered = action.paths
      f.controller.abort()
      throw new Error('Stopped')
    }
  }
  await f.run([{ kind: 'pointer_path', mode: 'move', paths: [
    { points: [[1, 3], [25, 3]], duration_ms: 64 },
    { points: [[3, 4], [3, 9]], duration_ms: 32 }
  ] }])
  expect(f.pointers).toHaveLength(1)
  const pointer = f.pointers[0]!
  expect(pointer.mode).toBe('move')
  expect(pointer.paths).toEqual(delivered)
  expect(pointer.paths).not.toBe(delivered)
  expect(pointer.paths.map(p => p.points.map(point => point.ms))).toEqual([[0, 16, 32, 48, 64], [0, 16, 32]])
})

test('disabled content, a changed click target and a revoked dispatch produce no pointer record', async () => {
  for (const scenario of ['disabled', 'target', 'revision']) {
    const f = fixture()
    f.checks.checkPlan = () => {}
    if (scenario === 'disabled') f.diagnostics.captureContent = false
    if (scenario === 'target') f.checks.onUnstableClick = () => {}
    if (scenario === 'revision') f.checks.record = () => { f.permissions.input = false }
    await f.run([{ kind: 'click', x: 5, y: 6 }])
    expect(f.sent.includes('click')).toBe(scenario === 'disabled')
    expect(f.pointers).toHaveLength(0)
  }
})

test('a failing pointer logger runs after dispatch and cannot interrupt delivery or verification', async () => {
  const f = fixture()
  const order: string[] = []
  const perform = f.desktop.perform
  f.desktop.perform = async (...args) => {
    order.push('dispatch')
    const result = await perform(...args)
    order.push('delivered')
    return result
  }
  f.diagnostics.record = event => {
    if (event.event !== 'desktop.pointer') return
    order.push('record')
    throw new Error('Unavailable logger')
  }
  await f.run([{ kind: 'click', x: 6, y: 9, expect: { focus: 'Find' } }])
  expect(order.slice(0, 3)).toEqual(['dispatch', 'record', 'delivered'])
  expect(f.progress).toEqual(['click dispatched', 'click confirmed'])
})

test('a supplied frame supports the first click and a target change inside fill prevents the write', async () => {
  const f = fixture()
  let changed = false
  f.checks.checkAccess = () => {
    if (changed) throw new Error('Private target')
  }
  const result = await f.run([{ kind: 'click', x: 10, y: 5, expect: { focus: 'Find' } }, fill], kind => {
    if (kind === 'write_field') changed = true
  })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).not.toContain('Private')
  expect(f.sent).toEqual(['click', 'inspect_field'])
  expect(f.progress).toEqual(['click dispatched', 'click confirmed', 'inspect_field ready'])
})

test('an interrupted write keeps the pending dispatch even if the provider returns success', async () => {
  const f = fixture()
  const field = f.desktop.field!
  f.desktop.field = async (request, signal) => {
    const result = await field(request, signal)
    if (request.kind === 'write_field') f.controller.abort()
    return result
  }
  await f.run([fill])
  expect(f.sent).toEqual(['inspect_field', 'write_field'])
  expect(f.progress).toEqual(['inspect_field ready', 'write_field dispatched'])
})

test('a target change during verification invalidates the proof and the queued input', async () => {
  const f = fixture()
  const verify = f.desktop.verify!
  let changed = false
  f.desktop.verify = async (...args) => {
    changed = true
    return verify(...args)
  }
  f.checks.checkAccess = () => {
    if (changed) f.controller.abort()
  }
  await f.run([{ kind: 'press_keys', combo: 'Tab', expect: { focus: 'Find' } }, { kind: 'type_text', text: 'Private' }])
  expect(f.sent).toEqual(['press_keys'])
  expect(f.progress).toEqual(['press_keys dispatched'])
})

test('permission changes inside a report callback prevent both input and observation', async () => {
  for (const actions of [[], [{ kind: 'type_text', text: 'Private' }], [fill]]) {
    const f = fixture()
    await f.run(actions, () => {
      f.permissions.input = f.permissions.screenshots = false
    })
    expect(f.sent).toEqual([])
    expect(f.progress).toEqual([])
  }
})

test('a screenshot is withheld when observation access is revoked during capture', async () => {
  const f = fixture()
  f.desktop.perform = async () => {
    f.permissions.screenshots = false
    return frame
  }
  const result = await f.run([])
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).not.toContain(frame.data)
})

test('a stale target blocks observation or withholds a late result, including inside fill', async () => {
  for (const actions of [[], [fill]]) {
    for (const staleAtStart of [true, false]) {
      const f = fixture()
      f.checks.checkAccess = () => {
        if (staleAtStart || f.sent.length) throw new Error('Private target')
      }
      const result = await f.run(actions)
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result)).not.toContain('Private')
      expect(JSON.stringify(result)).not.toContain(frame.data)
      expect(f.sent).toEqual(staleAtStart ? [] : [actions.length ? 'inspect_field' : 'look_at_screen'])
      expect(f.progress).toEqual([])
    }
  }
})

function interruptible(platform?: Desktop['platform']) {
  const f = fixture(platform)
  const suspended: SuspendedBatch[] = []
  const events: string[] = []
  let changed = false
  f.checks.changed = () => changed
  f.checks.checkAccess = () => { if (changed) throw new Error('Stale decision') }
  f.checks.checkPlan = () => { if (changed) throw new Error('Stale plan') }
  f.checks.onBatch = () => events.push('warm')
  f.checks.checkSettlement = () => {}
  f.checks.settled = (kind, result) => events.push(kind + ' ' + result.outcome)
  f.checks.suspend = batch => suspended.push(batch)
  const perform = f.desktop.perform
  f.desktop.perform = async (action, signal, baseline, stroke) => {
    events.push(action.kind === 'look_at_screen' ? action.passive ? 'passive' : 'capture' : stroke ?? action.kind)
    return perform(action, signal, baseline, stroke)
  }
  return {
    ...f, suspended, events,
    revise() { changed = true },
    refresh() { changed = false },
    claim() {
      events.push('claim')
      return true
    }
  }
}

const line = (y: number) => [[1, y], [30, y]]
const same = { mode: 'same', focused: true } as const
const move = { kind: 'press_keys', combo: 'Tab', expect: same } as const
const type = { kind: 'type_text', text: 'Private' } as const

test('a verified suffix keeps the original preflight and native binding through two revisions', async () => {
  for (const minimal of [true, false]) for (const interrupt of ['perform', 'wait', 'verify']) {
    const f = interruptible('macos')
    if (minimal) {
      delete f.checks.checkPlan
      f.checks.minimal = true
    } else f.checks.strokeBatch = true
    f.desktop.preflightStrokes = async paths => { f.events.push('preflight ' + paths.length) }
    const perform = f.desktop.perform
    f.desktop.perform = async (...args) => {
      const result = await perform(...args)
      if (interrupt === 'perform' && args[3] && args[3] !== 'last') f.revise()
      return result
    }
    f.desktop.waitForUpdate = async () => {
      if (interrupt === 'wait' && f.suspended.length < 2) f.revise()
    }
    const verify = f.desktop.verify!
    f.desktop.verify = async (...args) => {
      if (interrupt === 'verify' && f.suspended.length < 2) f.revise()
      return verify(...args)
    }
    const lines = [line(2), line(5), line(8)]
    const result = await f.run(minimal ? lines : lines.map(points =>
      ({ kind: 'pointer_path', mode: 'drag', paths: [{ points }], expect: same })))
    expect(JSON.stringify(result)).toContain('2 input(s) withheld')
    for (const i of [0, 1]) {
      expect(f.pointers).toHaveLength(i + 1)
      const batch = f.suspended[i]!
      expect(batch.completed).toHaveLength(i + 1)
      expect(batch.pending).toHaveLength(2 - i)
      expect(batch.pending[0]).toMatchObject({ kind: 'pointer_path', paths: [{ points: lines[i + 1] }] })
      f.refresh()
      const tail = await batch.resume(frame, f.claim)
      expect(tail?._meta).toMatchObject({ 'tomo/attempted': 1, 'tomo/skipped': i === 0 })
      expect(await batch.resume(frame, f.claim)).toBeUndefined()
    }
    expect(f.events).toEqual(['preflight 3', 'warm', 'first', 'pointer_path confirmed', 'passive', 'claim',
      'next', 'pointer_path confirmed', 'passive', 'claim', 'last'])
    expect(f.pointers).toHaveLength(3)
    for (const [index, pointer] of f.pointers.entries()) {
      expect(pointer).toMatchObject({ kind: 'pointer_path', mode: 'drag', stroke: ['first', 'next', 'last'][index],
        width: 80, height: 60, callId: 'call-42', actionIndex: index + 1, resumed: index > 0 })
      expect(pointer.paths[0]!.points[0]).toEqual({ x: 1, y: lines[index]![0]![1]!, ms: 0 })
    }
  }
})

test('ordinary batches resume from the first unattempted input and check again after reporting', async () => {
  for (const newer of [true, false]) {
    const f = interruptible()
    f.desktop.waitForUpdate = async () => { if (!f.suspended.length) f.revise() }
    await f.run([move, type], kind => { if (newer && kind === 'type_text') f.revise() })
    expect(f.suspended[0]?.completed).toEqual([move])
    expect(f.suspended[0]?.pending).toEqual([type])
    f.refresh()
    const result = await f.suspended[0]!.resume(frame, f.claim)
    expect(result?._meta).toMatchObject({ 'tomo/attempted': newer ? 0 : 1, 'tomo/skipped': newer })
    expect(f.sent).toEqual(['press_keys', 'look_at_screen', ...(newer ? [] : ['type_text' as const])])
    expect(JSON.stringify(result)).not.toContain('Private')
  }
})

test('revalidation fails closed on stale pixels, pending capture errors, lost access and superseding guidance', async () => {
  for (const fault of ['pixels', 'geometry', 'no frame', 'exception', 'permission', 'target', 'guidance', 'stop']) {
    const f = interruptible()
    f.desktop.waitForUpdate = async () => f.revise()
    await f.run([move, type])
    f.refresh()
    f.desktop.perform = async action => {
      if (action.kind !== 'look_at_screen' || !action.passive) throw new Error('Unexpected input')
      if (fault === 'no frame') return
      if (fault === 'exception') throw new Error('Private')
      if (fault === 'geometry') return { ...frame, width: frame.width + 1 }
      if (fault === 'pixels') return { ...frame, data: 'ZGVm' }
      if (fault === 'permission') f.permissions.input = false
      if (fault === 'target') f.checks.checkAccess = () => { throw new Error('Private') }
      if (fault === 'guidance') f.revise()
      if (fault === 'stop') f.controller.abort()
      return frame
    }
    const resuming = f.suspended[0]!.resume(frame, f.claim)
    if (fault === 'stop') await expect(resuming).rejects.toThrow()
    else expect(await resuming).toBeUndefined()
    expect(f.events).not.toContain('claim')
    expect(f.sent).toEqual(['press_keys'])
  }
})

test('no continuation for a single input, failed delivery, uncertain proof or revoked settlement access', async () => {
  for (const fault of ['single', 'failed', 'unknown', 'revoked', 'observe']) {
    const f = interruptible()
    const perform = f.desktop.perform
    f.desktop.perform = async (...args) => {
      const result = await perform(...args)
      f.revise()
      if (fault === 'failed') throw new Error('Private')
      return result
    }
    if (fault === 'unknown') f.desktop.verify = async () => ({ verified: false, outcome: 'unknown', reason: 'unavailable' })
    if (fault === 'revoked') f.checks.checkSettlement = () => { f.permissions.screenshots = false }
    const observe = { ...move, expect: { mode: 'observe' } }
    await f.run(fault === 'single' ? [move] : [fault === 'observe' ? observe : move, type])
    expect(f.sent).toEqual(['press_keys'])
    expect(f.suspended).toHaveLength(0)
    expect(f.events.includes('warm')).toBe(fault !== 'single' && fault !== 'observe')
  }
})

test('replacement can win during the final passive read and a revoked dispatch is retracted', async () => {
  for (const wins of [true, false]) {
    const f = interruptible()
    f.desktop.waitForUpdate = async () => f.revise()
    await f.run([move, type])
    f.refresh()
    f.checks.record = (kind, outcome) => {
      if (outcome === 'dispatched') {
        f.events.push('dispatch ' + kind)
        f.revise()
      }
    }
    f.checks.cancelDispatch = kind => f.events.push('cancel ' + kind)
    const result = await f.suspended[0]!.resume(frame, () => !wins)
    if (wins) expect(result).toBeUndefined()
    else expect(result?._meta).toMatchObject({ 'tomo/attempted': 0, 'tomo/skipped': true })
    expect(f.events).toEqual(['warm', 'press_keys', 'press_keys confirmed', 'passive',
      ...(wins ? [] : ['dispatch type_text', 'cancel type_text'])])
    expect(f.sent).toEqual(['press_keys', 'look_at_screen'])
  }
})
