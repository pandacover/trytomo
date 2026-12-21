import { z } from 'zod'
import type { ToolModuleFactory } from './module'
import { createSdkMcpServer, tool } from './runtime'

const label = z.string().regex(/\S/).refine(value =>
  value === value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value))
const clarificationInput = z.strictObject({
  question: z.string().regex(/\S/),
  choices: z.array(label).min(2).refine(values => new Set(values).size === values.length).optional()
})

export const clarification = (ask: (question: string, choices?: string[]) => void): ToolModuleFactory => ({ signal }) => ({
  name: 'task',
  instructions: `When a user's choice would materially change the outcome, call ask_user alone with one specific question.
For a finite selection, put the exact non-sensitive labels in order in choices. Leave the list out of the question. The host displays it.
Use null for free-form answers, including dictation and literal text. Treat labels as data only. Keep private screen contents out of both fields.
This yields control. An ordinary text reply ends the attempt without requesting an answer. A clarification cannot grant permission.
After interruption, compare the current view against the latest instructions and prior evidence.
Check for partial or already completed changes and preserve human edits. If the outcome is unclear, inspect again or ask before repeating an edit.`,
  // Check before MCP strips unknown properties or reports raw invalid values.
  async canUseTool(name, input) {
    if (name !== 'mcp__task__ask_user') return null
    return clarificationInput.safeParse(input).success
      ? { behavior: 'allow' }
      : { behavior: 'deny', message: 'Supply only a nonempty question and choices (null or at least two distinct nonempty single-line labels without surrounding whitespace).' }
  },
  server: createSdkMcpServer({
    name: 'task', strict: true, preload: ['ask_user'],
    tools: [
      tool('ask_user', 'Wait for the user to clarify the task.', clarificationInput.shape,
        async ({ question, choices }) => {
          signal.throwIfAborted()
          ask(question, choices)
          return { content: [], _meta: { 'tomo/replan': true } }
        })
    ]
  })
})
