import type { SessionView, StreamEvent } from '@shared/types'

/** Only send the new rows. The anchors let a viewer reject a gap or a different branch,
 * and trim older turns when the primary conversation rolls past its display limit. */
export const turnEvent = (view: SessionView): Extract<StreamEvent, { type: 'thread' }> => {
  const { session, path } = view
  const event: Extract<StreamEvent, { type: 'thread' }> = { type: 'thread', sessionId: session.id }
  const start = path.findLastIndex(({ message }) => message.role === 'user' && !message.authorBotId)
  if (start < 0 || path.length - start > 4) return event
  event.turn = {
    first: path[0]!.message.id,
    after: path[start - 1]?.message.id ?? null,
    length: path.length,
    nodes: path.slice(start),
    title: session.title,
    updatedAt: session.updatedAt
  }
  return event
}
