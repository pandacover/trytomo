import { z } from 'zod'
import type { WindowInfo } from '../computer/platform/types'
import type { CoreCommand } from '@shared/core'

const id = z.string().max(128).regex(/\S/)
const base = { version: z.literal(1), commandId: id }
export const coreCommand = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base, kind: z.literal('start'), mode: z.enum(['chat', 'desktop', 'background']),
    text: z.string().max(64_000).regex(/\S/), attachmentIds: z.array(id).max(8).optional()
  }),
  z.strictObject({
    ...base, kind: z.literal('correct'), sessionId: id, expectedRevision: z.int().positive(),
    text: z.string().max(4000).regex(/\S/)
  }),
  z.strictObject({ ...base, kind: z.literal('stop'), sessionId: id })
]) satisfies z.ZodType<CoreCommand>

// Only a mark delivered by Point in this process may be attached. Keep its image and
// coordinates together, allow one admission, then retain the files through corrections.
export const pointMarks = (now = Date.now) => {
  const marks = new Map<string, { ids: string[]; expires: number; window?: WindowInfo }>()
  const bound = new Map<string, WindowInfo>()
  const remember = (ids: string[], window?: WindowInfo) => {
    if (!ids.length) return
    if (marks.size >= 32) marks.delete(marks.keys().next().value!)
    marks.set(ids[0]!, { ids, window, expires: now() + 5 * 60_000 })
  }
  const claim = (input: Extract<CoreCommand, { kind: 'start' }>) => {
    const ids = input.attachmentIds
    if (!ids?.length) return null
    if (input.mode !== 'desktop') return 'Point is only available for desktop tasks.'
    const mark = marks.get(ids[0]!)
    if (!mark || now() >= mark.expires || mark.ids.length !== ids.length || mark.ids.some((id, i) => id !== ids[i]))
      return 'This Point selection is missing or expired. Point at the target again.'
    marks.delete(ids[0]!)
    if (mark.window) bound.set(ids[0]!, mark.window)
    return null
  }
  return {
    remember, claim,
    target: (id: string) => bound.get(id),
    release: (id: string) => bound.delete(id),
    clear: () => marks.clear()
  }
}
