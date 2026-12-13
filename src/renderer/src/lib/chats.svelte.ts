import { app } from './store.svelte'

export type Glyph = 'ask' | 'approval'

/**
 * A bot that waits for the user, as one glyph for the roster: a question (an ask, a secret, a step
 * to show) in one of its threads, else an approval. The label is the glyph's tooltip.
 */
export const botWaitGlyph = (botId: string): { glyph: Glyph; label: string } => {
  const ofBot = (sessionId: string) => app.sessions.find((t) => t.id === sessionId)?.botId === botId
  const asked = app.asks.find((x) => x.botId ? x.botId === botId : ofBot(x.sessionId))
  if (asked) return { glyph: 'ask', label: asked.kind === 'secret' ? `Waiting for you: asks for ${asked.label}` : 'Waiting for you: a question' }
  if (app.computerWait?.kind === 'teach' && ofBot(app.computerWait.sessionId)) return { glyph: 'ask', label: 'Waiting for you: a step to show' }
  return { glyph: 'approval', label: 'Waiting for you: needs your OK' }
}
