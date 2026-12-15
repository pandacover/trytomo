import { afterEach, expect, test } from 'bun:test'
import { Effect } from 'effect'
import { makeControl } from '../../src/main/computer/control'
import { DesktopInputError, lookupReasons, type DesktopTarget, type UiElement } from '../../src/main/computer/platform/types'
import { ComputerTrace, desktopDecision } from '../../src/main/computer/trace'
import { disposeAll, fakePlatform, fakeShot, harness, textOf } from './fakes'

afterEach(disposeAll)
const window = { process: 'resolve', title: 'private-title', id: 'private-window' }
const run = Effect.runPromise
const base = {
  restoreFocus: async () => window, foreground: async () => window,
  screenshot: async () => ({ ...fakeShot, window })
}

for (const outcome of ['verified move', 'user moved', 'Stop', 'uncertain']) {
  test('reconciles a rejected hover only with host confirmation, ' + outcome, async () => {
    let cursor = { x: 0, y: 0 }
    const presses: number[] = []
    const { p } = fakePlatform({
      ...base, cursor: async () => cursor,
      pointAt: async (x,y) => ({ window, control: { x, y, width: 20, height: 20, type: 'Slider', name: 'Zoom', hitId: 'live', enabled: true } }),
      click: async (x, y) => {
        cursor = { x, y }
        if (x === 300) {
          if (outcome === 'user moved') cursor.x += 50
          if (outcome === 'Stop') c.cancel()
          if (outcome === 'uncertain') throw new Error('private provider error')
          throw new DesktopInputError('target_changed', outcome === 'user moved' ? undefined : { x, y })
        }
        presses.push(x)
      }
    })
    const c = makeControl(p)
    const click = (x: number) => c.click(x, 10, 'left', 1)
    await run(click(10))
    const result = await run(Effect.result(click(300)))
    expect(result._tag).toBe('Failure')
    expect(presses).toEqual([10])
    await run(c.screenshot())
    const next = await run(Effect.result(click(310)))
    if (outcome === 'verified move') {
      expect(next._tag).toBe('Success')
      expect(presses).toEqual([10,310])
    } else {
      expect(next._tag).toBe('Failure')
      expect(presses).toEqual([10])
      if (outcome === 'user moved') expect(c.paused()).toBe(true)
      if (outcome === 'Stop') expect(c.stopped()).toBe(true)
    }
  })
}

for (const reason of [...lookupReasons, 'exception'] as const) {
  test('worker receives a sanitized lookup result for ' + reason, async () => {
    const h = await harness({ ...base, pointAt: async () => {
      if (reason === 'exception') throw Error('private provider label')
      return { window, control: null, reason }
    } })
    const r = await h.reply()
    await r.tool('look_at_screen')
    const failure = await r.tool('click', { x: 3, y: 4 })
    expect(failure).toMatchObject({ isError: true, _meta: { 'tomo/decision': {
      reason: reason === 'exception' ? 'provider_failed' : reason, inputSent: 'no', inspections: 0
    } } })
    expect(textOf(failure)).not.toContain('private')
    expect(h.calls).not.toContain('click 6,8')
  })
}

const button: DesktopTarget = {
  x: 5, y: 5, width: 30, height: 30, name: 'Inspector', type: 'Button', nativeId: 'private-id',
  hitId: 'private-hit', enabled: true, ancestors: [{type: 'ToolBar', name: 'Tools'}], actions: ['invoke']
}
const pen: UiElement = { id: 1, nativeId: 'brush', type: 'RadioButton', name: 'Brush', selected: true, x: 65, y: 15, width: 20, height: 20 }
for (const name of ['windows', 'macos'] as const) {
  test(name + ' direct Inspector checks ignore unrelated status text without scanning 650 controls', async () => {
    for (const sheet of [false, true]) {
      const trace = new ComputerTrace()
      trace.model()
      const control = { ...button, panel: 'Timeline tools', modal: false }
      const status = { ...pen, type: 'StaticText', name: 'Rendering 10%' }
      let scans = 0, presses = 0
      const {p} = fakePlatform({
        ...base, name,
        pointAt: async () => ({ window, control }),
        uiTree: async limit => {
          scans++
          return { window, elements: Array(650).fill(status).slice(0,limit), truncated: true }
        },
        click: async (_x, _y, _b, _n, _m, id, form, evidence) => {
          expect(id).toBe(control.hitId)
          expect(form).toBeUndefined()
          expect(evidence).toBeUndefined()
          status.name = 'Rendering 20%'
          if (sheet) throw new DesktopInputError('unsafe_ancestor')
          presses++
        }
      })
      const c = makeControl(p)
      c.bind(() => true, () => true, () => Effect.succeed(false), trace)
      const result = await run(Effect.result(c.click(10, 10, 'left', 1)))
      expect(result._tag).toBe(sheet ? 'Failure' : 'Success')
      expect(status.name).toBe('Rendering 20%')
      expect(scans).toBe(0)
      expect(presses).toBe(sheet ? 0 : 1)
      const decisions = trace.finish().responses[0]!.decisions!
      expect(decisions).toHaveLength(1)
      expect(decisions[0]).toMatchObject({ platform: name, inspections: 0, reason: sheet ? 'unsafe_ancestor' : 'routine' })
      expect(decisions[0]!.elapsedMs).toBeGreaterThanOrEqual(0)
    }
  })
}

for (const mode of ['recover', 'ambiguous', 'replaced', 'timeout', 'stopped', 'denied', 'modal', 'user']) {
  test('bounded read-only inspection and decision trace, ' + mode, async () => {
    const trace = new ComputerTrace()
    trace.model()
    let scans = 0, hits = 0, presses = 0, cursor = 0
    const {p} = fakePlatform({
      ...base, cursor: async () => ({x:cursor,y:0}),
      pointAt: async () => {
        hits++
        return { window, control: mode === 'replaced' && hits > 1 ? { ...button, hitId:'changed' } : button }
      },
      uiTree: async () => {
        scans++
        if (mode === 'timeout') await new Promise(() => {})
        if (mode === 'stopped') c.cancel()
        if (mode === 'user') cursor += 100
        return { window: {...window, modal: mode === 'modal'}, elements: mode === 'ambiguous' ? [] : [pen, { ...pen, id: 2, nativeId: 'panel', type: 'Group', name: 'Timeline' }] }
      },
      click: async (_,__,___,____,_____,id,form,evidence) => {
        expect(id).toBe(button.hitId)
        expect(form).toBeUndefined()
        expect(evidence).toEqual([pen])
        presses++
      }
    })
    const c = makeControl(p)
    c.bind(() => true, () => mode !== 'denied', () => Effect.succeed(false), trace)
    if (mode === 'user') await run(c.move(0,0))
    const r = await run(Effect.result(c.click(10, 10, 'left', 1)))
    expect(r._tag).toBe(mode === 'recover' ? 'Success' : 'Failure')
    expect(scans).toBe(mode === 'denied' ? 0 : 1)
    expect(hits).toBeLessThanOrEqual(2)
    expect(presses).toBe(mode === 'recover' ? 1 : 0)
    const decisions = trace.finish().responses[0]?.decisions
    expect(decisions).toHaveLength(1)
    expect(decisions![0]).toMatchObject({
      platform: 'windows', outcome: mode === 'recover' ? 'allowed' : 'blocked', inspections: mode === 'denied' ? 0 : 1
    })
    if (mode === 'timeout') expect(decisions![0]?.reason).toBe('budget_exhausted')
    expect(JSON.stringify(decisions)).not.toMatch(/private|Inspector|Brush/)
    expect(desktopDecision.safeParse({...decisions![0], label: 'private'}).success).toBe(false)
  })
}
