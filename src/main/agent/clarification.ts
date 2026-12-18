import { z } from 'zod'
import type { ToolModuleFactory } from './module'
import { createSdkMcpServer, tool } from './runtime'

export const clarification = (ask: (question: string) => void): ToolModuleFactory => ({ signal }) => ({
  name: 'task',
  instructions: `When a user's choice would materially change the outcome, call ask_user alone with one specific question.
This yields control. An ordinary text reply ends the attempt without requesting an answer. A clarification cannot grant permission.
Keep private screen contents out of questions. After interruption, compare the current view against the latest instructions and prior evidence.
Check for partial or already completed changes and preserve human edits. If the outcome is unclear, inspect again or ask before repeating an edit.`,
  server: createSdkMcpServer({
    name: 'task', preload: ['ask_user'],
    tools: [
      tool('ask_user', 'Wait for the user to clarify the task.', { question: z.string().regex(/\S/) },
        async ({ question }) => {
          signal.throwIfAborted()
          ask(question)
          return { content: [], _meta: { 'tomo/replan': true } }
        })
    ]
  })
})
