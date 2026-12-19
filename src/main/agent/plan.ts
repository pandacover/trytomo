import { z } from 'zod'
import type { ToolModuleFactory } from './module'
import { createSdkMcpServer, tool } from './runtime'
import type { Task } from './task'

const id = z.string().trim().min(1)
const step = z.strictObject({
  id,
  goal: z.string().trim().min(1),
  status: z.enum(['pending', 'done', 'superseded']),
  dependsOn: z.array(id).optional()
})
export type PlanStep = z.infer<typeof step>

export const planTool = (task: Task, check: () => void): ToolModuleFactory => ({ signal }) => ({
  name: 'plan',
  instructions: `Work from all confirmed user instructions in order. Add compatible requests and revise only conflicting work.
Compare the latest authorized view with the plan and execution evidence. Resolve uncertain or partial effects before acting again. Preserve manual changes. If an old step already landed, edit the existing result where possible.
Call update_plan before the first desktop input, after a new instruction or resume, and as steps finish. When the next action is clear from the current view, include update_plan followed by one computer call in the same response. The host runs them in order. Otherwise update the plan alone.
Use the current plan version, initially 0. Supply the entire plan in execution order. Keep goals short and omit private screen contents, field values and raw inputs.
Keep IDs stable when revising a goal. Reopen done steps as pending if needed. Keep replaced steps as superseded and use new IDs for replacements. List dependencies before consumers and update references when replacing a dependency.
Work on the first pending step only. Take a small useful action as soon as safe. Avoid repeatedly planning unchanged work. Check outcomes against fresh evidence before marking done. A plan grants no permissions and records no proof of execution.`,
  server: createSdkMcpServer({
    name: 'plan', preload: ['update_plan'],
    tools: [
      tool('update_plan', 'Reconcile the ordered plan with current instructions and observations.', {
        version: z.number().int().nonnegative(), steps: z.array(step)
      }, async ({ version, steps }) => {
        signal.throwIfAborted()
        check()
        try {
          const next = task.updatePlan(version, steps)
          return { content: [{ type: 'text', text: JSON.stringify({ version: next }) }] }
        } catch (error) {
          // Validation errors are fixed messages. Never echo plan content.
          return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'Invalid plan.' }] }
        }
      })
    ]
  })
})
