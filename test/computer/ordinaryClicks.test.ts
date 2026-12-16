import { afterEach, expect, test } from 'bun:test'
import type { DesktopTarget, UiElement } from '../../src/main/computer/platform/types'
import { disposeAll, fakeShot, harness, textOf } from './fakes'

afterEach(disposeAll)

const window = { id: 'w1', process: 'unfamiliar', title: 'Workspace' }
const bounds = { x: 10, y: 20, width: 80, height: 40 }

async function setup(control: DesktopTarget, elements: UiElement[] = []) {
  const sent: unknown[] = []
  const h = await harness({
    screenshot: async () => ({ ...fakeShot, window }),
    restoreFocus: async () => window,
    foreground: async () => window,
    pointAt: async () => ({ window, control }),
    uiTree: async () => ({ window, elements }),
    elementState: async id => elements.find(e => e.id === id) ?? null,
    elementRect: async () => bounds,
    click: async (x, y, button, count, modifiers, hitId, expectedForm) => {
      sent.push({ x, y, button, count, modifiers, hitId, expectedForm })
    },
    invoke: async id => { sent.push({ id }); return 'invoked' }
  })
  const { tool } = await h.reply()
  return { tool, sent }
}

test('click accepts screenshot coordinates on a passive point without a role, label or control ID', async () => {
  const { tool, sent } = await setup({
    ...bounds, type: '', name: '', enabled: true, modal: false, pointOnly: true, hitId: 'pixel', actions: []
  })
  await tool('look_at_screen')
  const result = await tool('click', { x: 25, y: 20, screenshot: false })
  expect(textOf(result)).toBe('Clicked.')
  expect(sent).toEqual([{ x: 50, y: 40, button: 'left', count: 1, hitId: 'pixel' }])
})

async function toolbar(name: string) {
  const button = { ...bounds, type: 'Button', name, nativeId: 'b1' }
  const element = { ...button, id: 7 }
  const { tool, sent } = await setup({
    ...button, enabled: true, modal: false, hitId: 'command', actions: ['invoke'],
    ancestors: [{ type: 'ToolBar', name: 'Workspace' }]
  }, [element])
  expect(textOf(await tool('ui_elements'))).toContain(`7 Button "${name}"`)
  const result = await tool('click', { element: 7, screenshot: false })
  return { result, sent, element }
}

test('click by element ID verifies Preview sequence without a toggle state', async () => {
  const { result, sent } = await toolbar('Preview sequence')
  expect(textOf(result)).toBe('Done (clicked).')
  expect(sent).toEqual([{ x: 50, y: 40, button: 'left', count: 1, hitId: 'command', modifiers: undefined, expectedForm: undefined }])
})

test('the same exact-target check applies to a model-directed toolbar press after approval', async () => {
  const { result, sent } = await toolbar('Purge archive')
  expect(textOf(result)).toBe('Done (clicked).')
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ hitId: 'command' })
})
