import { z } from 'zod'
import type { DesktopPlatform } from '../../../src/main/computer/desktop'
import { inputSchema } from '../../../src/main/computer/inputs'
import { pixel } from '../../../src/main/computer/paths'

// Keep the same native action vocabulary for ordinary input. Expose the
// drawing subset as a list of independent drags, without modes or pacing.
export function simpleBatch(platform: DesktopPlatform) {
  const [first, ...others] = inputSchema(platform).options.filter(action => action.shape.kind.value !== 'pointer_path')
  if (!first) throw new Error('Missing ordinary inputs.')
  return z.strictObject({
    actions: z.array(z.discriminatedUnion('kind', [first, ...others])).min(1).optional(),
    strokes: z.array(z.array(z.array(pixel).length(2)).min(2)).min(1).max(4).optional()
      .describe('One to four independent drags, each a list of [x,y] points. Omit actions.')
  }).refine(({ actions, strokes }) => !!actions !== !!strokes)
}

// Only translate after strict parsing of the complete input. The real batch
// schema, pixel validation, preflight, permission and delivery checks follow.
export function expand({ actions, strokes }: z.infer<ReturnType<typeof simpleBatch>>) {
  if (actions) return { actions }
  if (!strokes) throw new Error('Missing strokes.')
  return {
    ...(strokes.length > 1 && { independent_strokes: true as const }),
    actions: strokes.map((points, i) => ({
      kind: 'pointer_path' as const, mode: 'drag' as const, paths: [{ points }],
      ...(i + 1 < strokes.length && { expect: { mode: 'same' as const, focused: true } })
    }))
  }
}
