import type { Job, ListedSession } from '@shared/types'

export const thread = (id: string, over: Partial<ListedSession> = {}): ListedSession => ({
  id,
  title: `Title ${id}`,
  model: null,
  effort: null,
  systemPrompt: null,
  rootId: `${id}-root`,
  forkedFromSessionId: null,
  computerMode: 'do',
  pinnedAt: null,
  createdAt: 0,
  updatedAt: 0,
  botId: 'tomo',
  jobId: `job-${id}`,
  kind: 'shared',
  state: { readAt: 0, activityAt: null, streaming: false, lastReply: 'complete', limitPaused: false },
  ...over
})

export const job = (id: string, over: Partial<Job> = {}): Job => ({
  id: `job-${id}`,
  title: `Title ${id}`,
  status: 'open',
  ownerBotId: 'tomo',
  parentJobId: null,
  summary: null,
  approvesForUser: null,
  usage: null,
  createdAt: 0,
  updatedAt: 0,
  threadId: id,
  ...over
})
