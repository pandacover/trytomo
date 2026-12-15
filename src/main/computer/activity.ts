import type { ComputerDoing } from '@shared/computer'
import type { ReplyActivity } from '../agent/module'

// Only fixed copy crosses the live activity channel. Arguments, errors, saved
// step details and model output belong to other channels with different audiences.
export const planning: ComputerDoing = { phase: 'planning', label: 'Planning the next step', quiet: true }
export const recovery: ComputerDoing = { phase: 'recovery', label: 'Reconsidering the next step', quiet: true }
const paused: ComputerDoing = { phase: 'paused', label: 'You have control', quiet: true }
const retry: ComputerDoing = { phase: 'retry', label: 'Reconnecting', quiet: true }
const writing: ComputerDoing = { phase: 'writing', label: 'Writing a reply', quiet: true }

const toolLabel = (name: string) => {
  switch (name) {
    case 'ToolSearch': return 'Finding tools'
    case 'Read': return 'Reading a file'
    case 'Glob':
    case 'Grep': return 'Searching files'
    case 'Bash': return 'Running a command'
    case 'WebSearch':
    case 'mcp__browser__search': return 'Searching the web'
    case 'mcp__browser__navigate': return 'Waiting for the page'
    case 'mcp__browser__read':
    case 'mcp__browser__snapshot': return 'Checking the page'
    default: return name.startsWith('mcp__browser__') ? 'Using the browser' : 'Running a tool'
  }
}

/** One reply. A retry temporarily covers the work in progress. Recovery from
 * a local check lasts through inference, until a new action or text starts. */
export const replyActivity = (publish: (doing: ComputerDoing) => void, takenOver: () => boolean) => {
  let current = planning
  let reconnecting = false
  const show = () => publish(takenOver() ? paused : reconnecting ? retry : current)
  const activity = (event: ReplyActivity) => {
    switch (event.kind) {
      case 'retry': reconnecting = true; break
      case 'connected': reconnecting = false; break
      case 'planning':
      case 'recovery':
        if (current.phase !== 'recovery') current = event.kind === 'recovery' ? recovery : planning
        break
      case 'writing': current = writing; break
      case 'tool':
        // Desktop tools report their own finer-grained progress.
        if (event.name.startsWith('mcp__computer__')) return
        current = { phase: 'execution', label: toolLabel(event.name), quiet: false }
        break
    }
    show()
  }
  const doing = (d: ComputerDoing) => {
    current = d
    show()
  }
  return { activity, doing, show }
}
