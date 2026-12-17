import { afterEach, expect, test } from 'bun:test'
import { createCoreController } from '../../src/main/core/controller'
import { pointMarks } from '../../src/main/core/admission'
import { disposeAll, fakeShot, harness, textOf, until } from './fakes'

afterEach(disposeAll)
const start = { commandId: 'start', version: 1, kind: 'start', mode: 'desktop', text: 'Fill City with Lyon' } as const
const busy = { denied: expect.stringContaining('in use') }

test('legacy input cannot preempt a direct module planning its first observation', async () => {
  const h = await harness()
  const direct = await h.reply({ direct: { revision: 1 } })
  const legacy = await h.reply()
  expect(await legacy.tool('type_text', { text: 'other' })).toMatchObject(busy)
  expect(h.calls).toEqual([])
  expect(textOf(await direct.tool('ui_elements'))).toContain('Notepad')
  await direct.mod.end!()
  await legacy.tool('press_keys', { combo: 'tab' })
  expect(h.calls.filter(c => !c.startsWith('remember'))).toEqual(['keys tab'])
  await legacy.mod.end!()
})

test('busy rejection preserves Point and does not schedule work or consume an approval', async () => {
  const h = await harness()
  const marks = pointMarks()
  marks.remember(['image'], fakeShot.window)
  const legacy = await h.reply()
  await legacy.tool('ui_elements')
  let scheduled = 0
  const c = createCoreController({
    priority: h.cu, canStart: marks.claim, publish() {}, execute: async () => { scheduled++ }
  })
  const input = { ...start, attachmentIds: ['image'] }
  expect(c.command(input)).toMatchObject({ status: 'denied', reason: expect.stringContaining('in use') })
  expect(scheduled).toBe(0)
  await legacy.mod.end!()
  expect(c.command({ ...input, commandId: 'expired', attachmentIds: ['expired'] }).status).toBe('denied')
  expect(c.command({ ...input, commandId: 'again' }).status).toBe('accepted')
  expect(scheduled).toBe(1)
  expect(marks.target('image')).toEqual(fakeShot.window)
  c.dispose()
})

test('priority spans Point consent, correction cleanup and planning, and scopes shortcut Stop', async () => {
  const h = await harness()
  const cleanup = Promise.withResolvers<void>()
  const next = Promise.withResolvers<void>()
  const legacyStops: string[] = []
  const c = createCoreController({
    priority: h.cu, publish() {},
    async execute(a) {
      if (a.revision === 1) {
        await h.run(h.cu.ask({ sessionId: a.sessionId, messageId: 'point' }, 'Share this Point mark?', ''))
        await cleanup.promise
      } else {
        next.resolve()
        await new Promise<void>(resolve => a.signal.addEventListener('abort', () => resolve(), { once: true }))
      }
    }
  })
  const id = c.command(start).sessionId!
  await until(() => !!h.cu.waiting())
  const card = h.cu.waiting()!
  const legacy = await h.reply({ stop: () => legacyStops.push('legacy') })
  const other = h.run(h.cu.ask({ sessionId: 'other', messageId: 'other' }, 'Other request', ''))
  expect(await legacy.tool('type_text', { text: 'other' })).toMatchObject(busy)
  expect(h.cu.waiting()?.sessionId).toBe(id)
  expect(h.cu.demonstrate(() => {})).toBeNull()
  await h.run(h.cu.approve(card.id, true))
  c.command({ version: 1, commandId: 'change', kind: 'correct', sessionId: id, expectedRevision: 1, text: 'Use Paris' })
  expect(await legacy.tool('ui_elements')).toMatchObject(busy)
  cleanup.resolve()
  await next.promise
  expect(h.cu.waiting()).toBeNull()
  expect(await legacy.tool('ui_elements')).toMatchObject(busy)
  expect(h.calls).toEqual([])
  h.overlay.pressStopKey()
  await until(() => h.cu.waiting()?.sessionId === 'other')
  expect(c.snapshot().runs[0]?.status).toBe('stopped')
  expect(legacyStops).toEqual([])
  await h.run(h.cu.approve(h.cu.waiting()!.id, true))
  expect(await other).toBe(true)
  await legacy.tool('press_keys', { combo: 'tab' })
  expect(h.calls).toEqual(['remember', 'keys tab'])
  await legacy.mod.end!()
  c.dispose()
})
