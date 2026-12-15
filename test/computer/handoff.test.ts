import { afterEach, describe, expect, test } from 'bun:test'
import { CLICK_POLL_MS, CLICK_SETTLE_MS, CLICK_STEP } from '../../src/main/computer'
import { disposeAll, fakeShot, harness, sleep, textOf, until } from './fakes'

afterEach(disposeAll)

const shortcut = { instruction: 'Press Alt+Tab to switch windows.', step: 1, total: 3 }
const target = { instruction: 'Click the oval tool.', step: 2, total: 3, element: 4 }

describe('guiding the user on a drawing canvas', () => {
  test('keyboard guidance has no fabricated pointer and cannot advance on a click', async () => {
    let polls = 0
    const h = await harness({ pressed: async () => { polls++; return null } })
    h.setMode('teach')
    const r = await h.reply()
    await r.tool('look_at_screen')
    const step = r.tool('teach_step', shortcut)
    await until(() => h.cu.teachWait() != null)
    expect(h.overlay.last().teach).toMatchObject({ ...shortcut, rect: null })
    await sleep(3 * CLICK_POLL_MS)
    expect(polls).toBe(0)
    h.overlay.pressDone()
    expect(textOf(await step)).toContain('The user did it')
    for (const fields of [{ x: 25 }, { y: 20 }, { width: 50, height: 60 }]) {
      expect(await r.tool('teach_step', { ...shortcut, ...fields })).toMatchObject({ isError: true })
    }
    expect(h.cu.teachWait()).toBeNull()
  })

  test('handoff returns the changed desktop and old model plans cannot restart the walkthrough', async () => {
    let canvas = false
    const h = await harness({
      screenshot: async () => canvas ? { ...fakeShot, window: { title: 'Whiteboard', process: 'browser' } } : fakeShot
    })
    h.setMode('teach')
    const r = await h.reply()
    await r.tool('look_at_screen')
    const step = r.tool('teach_step', shortcut)
    await until(() => h.cu.teachWait() != null)
    const id = h.cu.teachWait()!.id
    canvas = true
    h.overlay.press('hand_over', id)
    h.overlay.press('done', id)
    const result = await step
    expect(textOf(result)).toContain('Whiteboard')
    expect(result).toMatchObject({ _meta: { 'tomo/replan': true } })
    expect(h.mode()).toBe('do')
    expect(textOf(await r.tool('teach_step', target))).toContain('No lesson was shown')
    expect(h.cu.teachWait()).toBeNull()
    expect(h.overlay.last().teach).toBeNull()
    expect(r.steps.filter(s => s.tool === 'computer_teach_step')).toHaveLength(1)
  })

  test('a duplicate button press cannot hand over a step already answered or a later step', async () => {
    const h = await harness()
    h.setMode('teach')
    const r = await h.reply()
    const first = r.tool('teach_step', shortcut)
    await until(() => h.cu.teachWait() != null)
    const id = h.cu.teachWait()!.id
    h.overlay.press('done', id)
    h.overlay.press('hand_over', id)
    expect(textOf(await first)).toContain('The user did it')
    expect(h.mode()).toBe('teach')
    const second = r.tool('teach_step', target)
    await until(() => h.cu.teachWait() != null)
    h.overlay.press('hand_over', id)
    expect(h.mode()).toBe('teach')
    expect(h.cu.teachWait()?.step).toBe(2)
    h.overlay.pressDone()
    await second
  })

  test('a mode switch while locating the tool prevents a late spotlight or wait', async () => {
    const pending = Promise.withResolvers<void>()
    let looking = false
    const h = await harness({ elementRect: async () => {
      looking = true
      await pending.promise
      return { x: 100, y: 100, width: 40, height: 20 }
    } })
    h.setMode('teach')
    const r = await h.reply()
    const step = r.tool('teach_step', target)
    await until(() => looking)
    h.setMode('do')
    h.cu.modeChanged(r.ctx.messageId, 'do')
    pending.resolve()
    expect(await step).toMatchObject({ isError: true })
    expect(h.cu.waiting()).toBeNull()
    expect(h.overlay.shown.some(s => s.teach)).toBe(false)
  })

  test('a held button, a cancelled drag and an unrelated approval cannot complete a click step', async () => {
    let down: { x: number; y: number } | null = null
    let polls = 0
    const h = await harness({ pressed: async () => { polls++; return down } })
    h.setMode('teach')
    const r = await h.reply()
    const step = r.tool('teach_step', target)
    await until(() => polls > 0)
    const id = h.cu.teachWait()!.id
    const inside = { x: 120, y: 110 }
    down = inside
    await sleep(CLICK_SETTLE_MS + 3 * CLICK_POLL_MS)
    expect(h.cu.teachWait()?.id).toBe(id)
    down = { x: 800, y: 300 }
    await sleep(3 * CLICK_POLL_MS)
    down = inside
    await sleep(3 * CLICK_POLL_MS)
    down = null
    await sleep(3 * CLICK_POLL_MS)
    const approval = h.run(h.cu.ask({ messageId: 'other', sessionId: 'other' }, 'Allow?', 'Elsewhere'))
    await until(() => h.cu.waiting()?.kind === 'approval')
    down = inside
    await sleep(3 * CLICK_POLL_MS)
    down = null
    await sleep(CLICK_SETTLE_MS + 3 * CLICK_POLL_MS)
    await h.run(h.cu.approve(h.cu.waiting()!.id, false))
    await approval
    expect(h.cu.teachWait()?.id).toBe(id)
    h.overlay.pressDone()
    expect(textOf(await step)).toContain('The user did it')
  })

  test('drawing or multi-part instructions require explicit confirmation', () => {
    for (const instruction of ['Click and drag a box', 'Click then type', 'Click and hold', 'Click while holding Command']) {
      expect(CLICK_STEP.test(instruction)).toBe(false)
    }
  })
})

describe('side effects in Show me', () => {
  test('shell changes and writes are blocked before any permission prompt, read-only commands still work', async () => {
    const h = await harness()
    h.setMode('teach')
    const r = await h.reply()
    const allowed = (name: string, args: Record<string, string>) =>
      r.mod.canUseTool!(name, args, r.ctx.signal)
    expect((await allowed('Bash', { command: 'git status' }))?.behavior).toBe('allow')
    for (const [name, input] of [
      ['Bash', { command: 'touch drawing.svg' }],
      ['Write', { file_path: 'drawing.svg' }],
      ['Edit', { file_path: 'drawing.svg' }]
    ] as const) {
      expect((await allowed(name, input))?.behavior).toBe('deny')
      expect(h.cu.waiting()).toBeNull()
    }
  })

  test('a pending shell change is revoked on a switch to Show me', async () => {
    const h = await harness()
    const r = await h.reply()
    const decision = r.mod.canUseTool!('Bash', { command: 'touch drawing.svg' }, r.ctx.signal)
    await until(() => h.cu.waiting()?.kind === 'approval')
    const id = h.cu.waiting()!.id
    h.setMode('teach')
    h.cu.modeChanged(r.ctx.messageId, 'teach')
    await h.run(h.cu.approve(id, true))
    expect((await decision)?.behavior).toBe('deny')
  })
})
