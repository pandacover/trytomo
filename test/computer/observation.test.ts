import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { inProcess } from '../../src/main/agent/module'
import { afterEach, describe, expect, test } from 'bun:test'
import { decide, DEFAULT_ACCESS } from '../../src/main/agent/rules'
import { setSecretVault } from '../../src/main/agent/secrets'
import { DesktopInputError } from '../../src/main/computer/platform/types'
import { calls, fakeApi, opts, run, text, toolResults } from '../fakeResponses'
import { disposeAll, fakeShot, harness, textOf, until } from './fakes'

afterEach(disposeAll)
const ctx = () => ({ sessionId: 's', messageId: 'm', step: async () => {}, attach: async () => {}, signal: new AbortController().signal })
const images = (r: unknown) => (r as { content: { type: string; data?: string }[] }).content.filter(b => b.type === 'image').map(b => b.data)
const toggle = { id: 7, name: 'Grid', type: 'CheckBox', x: 10, y: 12, width: 20, height: 20 }
const select = { from_x: 220, from_y: 196, to_x: 380, to_y: 204 }
const modal = { id: 'dialog', title: 'Confirm', process: fakeShot.window.process }

describe('recovery after failed input', () => {
  test('returns a protected full frame after the helper settles, without clearing the uncertain repeat guard', async () => {
    const events: string[] = []
    const h = await harness({
      name: 'macos',
      screenshot: async (_, options) => {
        expect(h.overlay.protect.at(-1)).toBe(true)
        events.push(options?.region ? 'crop' : 'full')
        return { ...fakeShot, data: events.length === 1 ? 'YmVmb3Jl' : 'YWZ0ZXI=' }
      },
      click: async () => {
        events.push('press')
        if (events.length === 2) {
          await Promise.resolve()
          events.push('release')
          throw Error('private-native-message')
        }
      }
    })
    const r = await h.reply()
    const target = { x: 20, y: 20, double: true, screenshot: true }
    await r.tool('look_at_screen')
    const failure = await r.tool('click', target)
    expect(failure).toMatchObject({ isError: true, _meta: { 'tomo/replan': true,
      'tomo/decision': { reason: 'uncertain_delivery', inputSent: 'unknown' } } })
    expect(textOf(failure)).toContain('look_at_screen')
    expect(textOf(failure)).not.toContain('private')
    expect(images(failure)).toEqual(['YWZ0ZXI='])
    expect(events).toEqual(['full', 'press', 'release', 'full'])
    expect(textOf(await r.tool('click', target))).toContain('repeat_blocked')
    expect(events).toEqual(['full', 'press', 'release', 'full'])
    await r.tool('look_at_screen')
    expect(await r.tool('click', target)).not.toHaveProperty('isError', true)
    expect(events).toEqual(['full', 'press', 'release', 'full', 'full', 'press', 'full'])
  })

  test('a stale reference after a delivered toggle leaves the visible result for review', async () => {
    let clicks = 0
    const h = await harness({
      elementState: async () => clicks ? null : { ...toggle, checked: false },
      invoke: async () => { clicks++; return 'clicked' }
    })
    const r = await h.reply()
    const result = await r.tool('click', { element: toggle.id, expect: { element: toggle.id, checked: true } })
    expect(textOf(result)).toContain('clicked')
    expect(textOf(result)).toContain('Local check: unknown (stale_reference)')
    expect(result).toMatchObject({ _meta: { 'tomo/replan': true } })
    expect(images(result)).toHaveLength(1)
    expect(clicks).toBe(1)
  })

  test('a rejected press gives the worker a fresh frame but cannot authorize queued input', async () => {
    const h = await harness({
      keys: async () => { throw new DesktopInputError('target_changed') },
      screenshot: async () => ({ ...fakeShot, data: 'YWZ0ZXI=' })
    })
    const m = h.cu.module(ctx(), { mode: h.mode })
    const api = fakeApi(calls([
      { id: 'key', name: 'mcp__computer__press_keys', args: { combo: 'tab', expect: { focus: 'Search' } } },
      { id: 'type', name: 'mcp__computer__type_text', args: { text: 'draft' } }
    ]), text('Review'))
    const results = toolResults(await run('test', opts(api.fetch, {
      mcpServers: { computer: m.server }, canUseTool: async (n, i, o) => (await m.canUseTool!(n, i, o.signal))!
    })))
    expect(results[0]?.is_error).toBe(true)
    expect(textOf(results[0])).toContain('input sent=no')
    expect(textOf(results[0])).toContain('Local check: not run')
    expect(JSON.stringify(api.requests[1]?.body.input)).toContain('data:image/jpeg;base64,YWZ0ZXI=')
    expect(results[1]?.skipped).toBe(true)
    expect(h.calls).not.toContain('type draft')
    await m.end!()
  })

  test('a failed capture preserves the delivery result and invalidates the old frame', async () => {
    let shots = 0
    const h = await harness({
      screenshot: async () => { if (++shots > 1) throw Error('private capture error'); return fakeShot },
      click: async () => { throw Error('private input error') }
    })
    const r = await h.reply()
    await r.tool('look_at_screen')
    const result = await r.tool('click', { x: 1, y: 1 })
    expect(textOf(result)).toContain('uncertain_delivery')
    expect(textOf(result)).toContain('No fresh frame')
    expect(textOf(result)).not.toContain('private')
    expect(textOf(await r.tool('move_mouse', { x: 1, y: 1 }))).toContain('look_at_screen first')
  })

  test('Stop during protection cancels recovery before capture', async () => {
    let shots = 0
    const h = await harness({
      keys: async () => { throw new DesktopInputError('target_changed') },
      screenshot: async () => { shots++; return fakeShot }
    }, { protectMs: 100 })
    const r = await h.reply()
    const pending = r.tool('press_keys', { combo: 'tab' })
    await until(() => h.overlay.protect.at(-1) === true)
    await h.run(h.cu.stop)
    expect(textOf(await pending)).toContain('stopped')
    expect(shots).toBe(0)
    expect(h.overlay.protect.at(-1)).toBe(false)
  })

  test('screen access revoked during recovery discards the new frame', async () => {
    let allowed = true
    const h = await harness({
      keys: async () => { throw new DesktopInputError('target_changed') },
      screenshot: async () => { allowed = false; return { ...fakeShot, data: 'private' } }
    })
    const m = h.cu.module(ctx(), {
      mode: h.mode,
      decide: (n, i) => decide({ ...DEFAULT_ACCESS, rules: { 'computer.look': allowed ? 'allow' : 'block' } }, n, i)
    })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await inProcess(m).connect(a)
    const client = new Client({ name: 'test', version: '0' })
    await client.connect(b)
    try {
      const result = await client.callTool({ name: 'press_keys', arguments: { combo: 'tab' } })
      expect(allowed).toBe(false)
      expect(images(result)).toEqual([])
      expect(textOf(result)).toContain('target_changed')
      allowed = true
      const move = await client.callTool({ name: 'move_mouse', arguments: { x: 4, y: 4, screenshot: false } })
      expect(textOf(move)).toContain('look_at_screen first')
    } finally {
      await client.close()
      await m.end!()
    }
  })
})

describe('automatic desktop observations', () => {
  test('an exact outcome needs no screenshot by default and can still request a full frame', async () => {
    let shots = 0
    const h = await harness({
      focused: async () => ({ id: '1', type: 'Edit', name: 'City', value: 'Paris' }),
      screenshot: async () => { shots++; return fakeShot }
    })
    const r = await h.reply()
    const args = { combo: 'tab', expect: { focus: 'City', value: 'Paris' } }
    const local = await r.tool('press_keys', args)
    expect(local).toMatchObject({ _meta: { 'tomo/verified': true } })
    expect(textOf(local)).not.toContain('Paris')
    expect(shots).toBe(0)
    const full = await r.tool('press_keys', { ...args, screenshot: true })
    expect(images(full)).toHaveLength(1)
    expect(shots).toBe(1)
  })

  for (const verify of [false, true]) test('access revoked during the last focus read discards the captured frame, verify=' + verify, async () => {
    let captured = false, allowed = true
    const h = await harness({
      screenshot: async () => { captured = true; return { ...fakeShot, data: Buffer.from('private-pixels').toString('base64') } },
      focused: async () => {
        if (captured) allowed = false
        return { type: 'Edit', name: 'Private field' }
      }
    })
    const m = h.cu.module(ctx(), {
      mode: h.mode,
      decide: (n, i) => decide({ ...DEFAULT_ACCESS, rules: { 'computer.look': allowed ? 'allow' : 'block' } }, n, i)
    })
    const client = new Client({ name: 'test', version: '0' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await inProcess(m).connect(a)
    await client.connect(b)
    try {
      const result = await client.callTool({ name: 'press_keys', arguments: {
        combo: 'tab', screenshot: true, ...(verify && { expect: { focus: 'Private field' } })
      } })
      expect(allowed).toBe(false)
      expect(images(result)).toEqual([])
      expect(textOf(result)).not.toContain('Private field')
      expect(result).toMatchObject({ _meta: { 'tomo/replan': true } })
      allowed = true
      const move = await client.callTool({ name: 'move_mouse', arguments: { x: 4, y: 4, screenshot: false } })
      expect(textOf(move)).toContain('look_at_screen first')
      expect(h.calls).not.toContain('move 8,8')
    } finally {
      await client.close()
      await m.end!()
    }
  })

  test('a stable control change is reviewable evidence and skips queued input', async () => {
    let checked = false
    const h = await harness({
      elementState: async () => ({ ...toggle, checked, value: 'private' }),
      invoke: async () => { checked = true; return 'invoked' }
    })
    const m = h.cu.module(ctx(), { mode: h.mode })
    const api = fakeApi(calls([
      { id: 'click', name: 'mcp__computer__click', args: { element: 7 } },
      { id: 'next', name: 'mcp__computer__press_keys', args: { combo: 'enter' } }
    ], true), text('Review'))
    const results = toolResults(await run('test', opts(api.fetch, {
      mcpServers: { computer: m.server }, canUseTool: async (n, i, o) => (await m.canUseTool!(n, i, o.signal))!
    })))
    expect(textOf(results[0])).toContain('checked: false → true')
    expect(textOf(results[0])).not.toContain('private')
    expect(images(results[0])).toHaveLength(0)
    expect(results[1]?.skipped).toBe(true)
    expect(h.calls).not.toContain('keys enter')
    await m.end!()
  })

  test('focus and field changes omit values, including saved secrets', async () => {
    let city = false, value = ''
    const secret = 'synthetic-secret'
    setSecretVault({ get: () => secret, values: () => [secret], used: () => {} })
    try {
      const h = await harness({
        focused: async () => ({ id: city ? 'b' : 'a', type: 'Edit', name: city ? 'City' : 'Name', value }),
        keys: async () => { city = true },
        type: async t => { value += t }
      })
      const r = await h.reply()
      expect(textOf(await r.tool('press_keys', { combo: 'tab' }))).toContain('Focus moved to Edit "City"')
      const result = await r.tool('type_text', { text: '{{secret:test}}' })
      expect(textOf(result)).toContain('value changed')
      expect(JSON.stringify(result)).not.toContain(secret)
      expect(images(result)).toHaveLength(0)
      const fallback = await r.tool('type_text', { text: '{{secret:test}}', screenshot: true })
      expect(images(fallback)).toHaveLength(0)
      expect(JSON.stringify(fallback)).not.toContain(secret)
      expect(h.overlay.protect).toEqual([])
    } finally { setSecretVault(null) }
  })

  test('subsequent control reads and full or partial captures cannot echo a saved credential', async () => {
    const secret = 'long-synthetic-credential-'.repeat(4)
    setSecretVault({ get: () => secret, values: () => [secret], used: () => {} })
    try {
      let captures = 0
      const h = await harness({
        screenshot: async () => { captures++; return fakeShot },
        keys: async combo => { if (combo === 'enter') throw Error('lost acknowledgement') },
        uiTree: async () => ({ window: fakeShot.window, elements: [{ ...toggle, type: 'Edit', name: secret, value: secret }] })
      })
      const r = await h.reply()
      await r.tool('type_text', { text: '{{secret:test}}', screenshot: false })
      const fields = await r.tool('ui_elements')
      expect(textOf(fields)).toContain('Edit')
      expect(textOf(fields)).not.toContain('long-synthetic')
      const failed = await r.tool('press_keys', { combo: 'enter' })
      expect(textOf(failed)).toContain('uncertain_delivery')
      expect(images(failed)).toEqual([])
      for (const result of [
        await r.tool('press_keys', { combo: 'tab', screenshot: true }),
        await r.tool('look_at_screen'),
        await r.tool('look_at_screen', { region: { x: 0, y: 0, width: 100, height: 100 } })
      ]) {
        expect(images(result)).toEqual([])
        expect(textOf(result)).toContain('withheld')
      }
      expect(captures).toBe(0)
    } finally { setSecretVault(null) }
  })

  test('a same-process dialog after a window switch cannot authorize queued Enter', async () => {
    const h = await harness({
      foreground: async () => ({ title: 'Inbox', process: 'mail', id: 'mail' }),
      focusWindow: async () => ({ ...fakeShot.window, id: 'document' }),
      actualForeground: async () => modal,
      screenshot: async () => ({ ...fakeShot, window: modal })
    })
    const m = h.cu.module(ctx(), { mode: h.mode })
    const api = fakeApi(calls([
      { id: 'switch', name: 'mcp__computer__focus_window', args: { title: 'Notepad', expect: { window: 'notepad' } } },
      { id: 'next', name: 'mcp__computer__press_keys', args: { combo: 'enter' } }
    ], true), text('Review'))
    const results = toolResults(await run('test', opts(api.fetch, {
      mcpServers: { computer: m.server }, canUseTool: async (n, i, o) => (await m.canUseTool!(n, i, o.signal))!
    })))
    expect(textOf(results[0])).toContain('mismatch')
    expect(results[1]?.skipped).toBe(true)
    expect(h.calls).not.toContain('keys enter')
    await m.end!()
  })

  for (const drift of ['unstable', 'identity', 'modal']) test('expands ambiguous control feedback on ' + drift, async () => {
    let reads = 0, inputSent = false
    const h = await harness({
      invoke: async () => { inputSent = true; return 'invoked' },
      elementState: async () => ({ ...toggle, checked: ++reads > 1 && (drift !== 'unstable' || reads < 3),
        id: drift === 'identity' && reads === 3 ? 8 : 7 }),
      actualForeground: async () => drift === 'modal' && inputSent ? modal : fakeShot.window,
      screenshot: async () => ({ ...fakeShot, window: drift === 'modal' && inputSent ? modal : fakeShot.window })
    })
    const r = await h.reply()
    const result = await r.tool('click', { element: 7 })
    expect(images(result)).toHaveLength(1)
    expect(textOf(result)).toContain(drift === 'modal' ? 'Confirm' : 'Screenshot')
    expect(textOf(result)).not.toContain('checked:')
  })

  for (const when of ['during input', 'during check', 'during capture']) test('a same-app dialog invalidates verification ' + when, async () => {
    let front = fakeShot.window
    const h = await harness({
      actualForeground: async () => front,
      keys: async () => { if (when === 'during input') front = modal },
      focused: async () => {
        if (when === 'during check') front = modal
        return { type: 'Edit', name: 'City', value: 'unrequested value' }
      },
      screenshot: async () => { front = modal; return { ...fakeShot, window: modal } }
    })
    const r = await h.reply()
    const result = await r.tool('press_keys', { combo: 'tab', expect: { window: 'notepad', focus: 'City' },
      ...(when === 'during capture' ? { screenshot: true } : {}) })
    expect(result).toMatchObject({ _meta: { 'tomo/replan': true } })
    expect(textOf(result)).toContain('Confirm')
    expect(textOf(result)).not.toContain('verified')
    expect(textOf(result)).not.toContain('unrequested value')
  })

  for (const permission of ['ask', 'block'] as const) test('no implicit control probes or captures under ' + permission, async () => {
    let reads = 0
    const h = await harness({
      invoke: async () => { reads++; return 'invoked' },
      elementState: async () => { reads++; return toggle },
      focused: async () => { reads++; return null },
      screenshot: async () => { reads++; return fakeShot }
    })
    const m = h.cu.module(ctx(), { mode: h.mode, decide: (n, i) => decide({ ...DEFAULT_ACCESS, rules: { 'computer.look': permission } }, n, i) })
    const api = fakeApi(calls([{ id: 'a', name: 'mcp__computer__click', args: { element: 7 } }]),
      calls([{ id: 'b', name: 'mcp__computer__press_keys', args: { combo: 'tab', expect: { focus: 'City' } } }]), text('Review'))
    const result = toolResults(await run('test', opts(api.fetch, {
      mcpServers: { computer: m.server }, canUseTool: async (n, i, o) => (await m.canUseTool!(n, i, o.signal))!
    })))
    expect(reads).toBe(0)
    expect(result[0]?.is_error).toBe(true)
    expect(h.calls.some(c => c.startsWith('click') || c.startsWith('invoke'))).toBe(false)
    expect(textOf(result[1])).toContain('No input was sent')
    expect(h.calls).not.toContain('keys tab')
    await m.end!()
  })
})

describe('protected regions without a control tree', () => {
  const scene = async (fallback?: 'unchanged' | 'moving' | 'decode' | 'late modal') => {
    let crops = 0, reads = 0
    const screen = { ...fakeShot.screen, x: -2048 }
    let cursor = { x: 0, y: 0 }
    const front = () => fallback === 'late modal' && crops === 3 ? modal : fakeShot.window
    const h = await harness({
      name: 'linux', controls: false, actualForeground: async () => front(),
      drag: async (_, __, x, y) => { cursor = { x, y } }, cursor: async () => cursor,
      focused: async () => { reads++; return null },
      screenshot: async (_, opts) => {
        expect(h.overlay.protect.at(-1)).toBe(true)
        if (!opts?.region) return { ...fakeShot, screen, data: 'full', window: front() }
        expect(opts.cursor).toBe(false)
        const data = ++crops === 1 || fallback === 'unchanged' || (fallback === 'moving' && crops === 3) ? 'old' : 'new'
        return { ...fakeShot, data, screen: opts.region, imageWidth: opts.region.width, imageHeight: opts.region.height }
      }
    }, { decodeFrame: data => fallback === 'decode' ? null : { width: 8, height: 8, pixels: Buffer.alloc(256, data === 'new' ? 255 : 0) } })
    const r = await h.reply()
    await r.tool('look_at_screen')
    return { h, r, reads: () => reads }
  }
  for (const explicit of [false, true]) test('stable crops preserve the full coordinate frame, explicit=' + explicit, async () => {
    const { h, r, reads } = await scene()
    const result = await r.tool('drag', { ...select, ...(explicit ? { inspect: { x: 188, y: 164, width: 224, height: 72 } } : {}) })
    expect(images(result)).toEqual(explicit ? ['old', 'new'] : ['new'])
    expect(textOf(result)).toContain('at 2x (448x144px)')
    expect(textOf(result)).toContain('300,200')
    expect(result).toMatchObject({ _meta: { 'tomo/replan': true } })
    expect(h.overlay.protect).toEqual([true, false, true, false, true, false, true, false])
    await r.tool('move_mouse', { x: 400, y: 250, screenshot: false })
    expect(h.calls.at(-1)).toBe('move -1248,500')
    expect(reads()).toBe(0)
  })

  for (const issue of ['unchanged', 'moving', 'decode', 'late modal'] as const) test('full frame for ' + issue, async () => {
    const { r } = await scene(issue)
    const result = await r.tool('drag', { from_x: 300, from_y: 200, to_x: 345, to_y: 220 })
    expect(images(result)).toEqual(['full'])
    expect(result).toMatchObject({ _meta: { 'tomo/replan': true } })
    if (issue === 'late modal') expect(textOf(result)).toContain('Confirm')
  })
})
