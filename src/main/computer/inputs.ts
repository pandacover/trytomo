import { z } from 'zod'
import { expectation, type DesktopPlatform } from './desktop'
import { fillField } from './fields'
import { macShortcutDescription, shortcutDescription } from './keys'
import { pixel, pointShape, pointerPathSchema } from './paths'

const expect = expectation.optional()

const ordinaryInputs = (platform?: DesktopPlatform) => [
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
  z.strictObject({ kind: z.literal('drag'), from_x: pixel, from_y: pixel, ...pointShape, expect })
] as const

export const inputSchema = (platform?: DesktopPlatform) => z.discriminatedUnion('kind', [
  ...ordinaryInputs(platform),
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

// Responses requires an object root. Nest two closed alternatives so
// generation and local parsing enforce exactly one kind of batch.
export function minimalBatch(platform: DesktopPlatform) {
  const actions = z.array(z.discriminatedUnion('kind', [...ordinaryInputs(platform), fillField])).min(1)
  const strokes = z.array(z.array(z.array(pixel).length(2)).min(2)).min(1).max(4)
    .describe('One to four independent drags, each a list of [x,y] points.')
  return z.strictObject({
    batch: z.union([z.strictObject({ actions }), z.strictObject({ strokes })])
  })
}

// Run only after strict parsing, then validate again as a normal computer
// batch. Each intermediate drag needs affirmative same-window focus proof.
export function expandStrokes({ batch }: z.infer<ReturnType<typeof minimalBatch>>): z.input<ReturnType<typeof computerBatch>> {
  if ('actions' in batch) return batch
  const { strokes } = batch
  return {
    ...(strokes.length > 1 && { independent_strokes: true as const }),
    actions: strokes.map((points, i) => ({
      kind: 'pointer_path' as const, mode: 'drag' as const, paths: [{ points }],
      ...(i + 1 < strokes.length && { expect: { mode: 'same' as const, focused: true } })
    }))
  }
}
