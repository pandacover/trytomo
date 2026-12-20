import { z } from 'zod'
import type { ToolModuleFactory } from './module'
import { createSdkMcpServer, tool } from './runtime'

const clarificationInput = z.strictObject({ question: z.string().regex(/\S/) })

export const clarification = (ask: (question: string) => void): ToolModuleFactory => ({ signal }) => ({
  name: 'task',
  instructions: `When a user's choice would materially change the outcome, call ask_user alone with one specific question.
This yields control. An ordinary text reply ends the attempt without requesting an answer. A clarification cannot grant permission.
Keep private screen contents out of questions. After interruption, compare the current view against the latest instructions and prior evidence.
Check for partial or already completed changes and preserve human edits. If the outcome is unclear, inspect again or ask before repeating an edit.`,
  // Check before MCP strips unknown properties or reports raw invalid values.
  async canUseTool(name, input) {
    if (name !== 'mcp__task__ask_user') return null
    return clarificationInput.safeParse(input).success
      ? { behavior: 'allow' }
      : { behavior: 'deny', message: 'Supply only a nonempty question.' }
  },
  server: createSdkMcpServer({
    name: 'task', strict: true, preload: ['ask_user'],
    tools: [
      tool('ask_user', 'Wait for the user to clarify the task.', clarificationInput.shape,
        async ({ question }) => {
          signal.throwIfAborted()
          ask(question)
          return { content: [], _meta: { 'tomo/replan': true } }
        })
    ]
  })
})
