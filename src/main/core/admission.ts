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
export const pointMarks = (
  now = Date.now,
  discard?: (id: string) => void,
  expired?: (id: string) => void,
  lifetime = 5 * 60_000
) => {
  const marks = new Map<string, { ids: string[]; expires: number; window?: WindowInfo; timer?: ReturnType<typeof setTimeout> }>()
  const bound = new Map<string, WindowInfo>()
  const remove = (key: string, notify = false) => {
    const mark = marks.get(key)
    if (!mark) return // Already claimed, or never a Point attachment.
    marks.delete(key)
    clearTimeout(mark.timer)
    for (const id of mark.ids) discard?.(id)
    if (notify) expired?.(key)
  }
  const remember = (ids: string[], window?: WindowInfo) => {
    const key = ids[0]
    if (!key) return
    if (marks.size >= 32) remove(marks.keys().next().value!, true)
    const timer = discard ? setTimeout(() => remove(key, true), lifetime) : undefined
    timer?.unref()
    marks.set(key, { ids: [...ids], window, expires: now() + lifetime, timer })
  }
  const claim = (input: Extract<CoreCommand, { kind: 'start' }>) => {
    const ids = input.attachmentIds
    if (!ids?.length) return null
    if (input.mode !== 'desktop') return 'Point is only available for desktop tasks.'
    const key = ids[0]!
    const mark = marks.get(key)
    if (mark && now() >= mark.expires) remove(key, true)
    if (!mark || !marks.has(key) || mark.ids.length !== ids.length || mark.ids.some((id, i) => id !== ids[i]))
      return 'This Point selection is missing or expired. Point at the target again.'
    marks.delete(key)
    clearTimeout(mark.timer)
    if (mark.window) bound.set(key, mark.window)
    return null
  }
  return {
    remember, claim, remove,
    target: (id: string) => bound.get(id),
    release: (id: string) => bound.delete(id),
    clear: () => { for (const key of marks.keys()) remove(key, true) }
  }
}
