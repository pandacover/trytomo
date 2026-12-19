import { z } from 'zod'
import { expectation, type DesktopPlatform } from './desktop'
import { fillField } from './fields'
import { macShortcutDescription, shortcutDescription } from './keys'
import { pixel, pointShape, pointerPathSchema } from './paths'

const expect = expectation.optional()

export const inputSchema = (platform?: DesktopPlatform) => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('move_mouse'), ...pointShape, expect }),
  z.strictObject({
    kind: z.literal('click'), ...pointShape, button: z.enum(['left', 'right', 'middle']).default('left'),
    count: z.number().int().min(1).max(3).default(1), expect
  }),
  z.strictObject({ kind: z.literal('type_text'), text: z.string().min(1), expect }),
  z.strictObject({
    kind: z.literal('press_keys'), combo: z.string().min(1).describe(platform === 'macos' ? macShortcutDescription : shortcutDescription), expect
  }),
  z.strictObject({
    kind: z.literal('scroll'), ...pointShape, direction: z.enum(['up', 'down', 'left', 'right']),
    amount: z.number().int().min(1).max(30).describe('Wheel ticks'), expect
  }),
  z.strictObject({ kind: z.literal('drag'), from_x: pixel, from_y: pixel, ...pointShape, expect }),
  pointerPathSchema.safeExtend({ expect }),
  fillField
])

export type Input = z.infer<ReturnType<typeof inputSchema>>

export const computerBatch = (platform?: DesktopPlatform, strokeBatch = false) =>
  z.strictObject({
    actions: z.array(inputSchema(platform)).min(1),
    ...(strokeBatch && {
      independent_strokes: z.literal(true).optional().describe(
        'Only for 2–4 independent single-path drags on one stable canvas in the current step. Require expect.mode "same" between strokes.')
    })
  })
