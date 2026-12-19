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

const revision = z.strictObject({ version: z.number().int().nonnegative(), steps: z.array(step) })

const example = `

Example only. The user requested a rectangle, then added a circle beside it. At version 1 the plan has just the pending rectangle (ID box). If input is authorized and the current screenshot shows an empty canvas with the rectangle tool selected, issue these two tool calls in order in the same response.
mcp__plan__update_plan {"version":1,"steps":[{"id":"box","goal":"Draw rectangle","status":"pending"},{"id":"circle","goal":"Add adjacent circle","status":"pending","dependsOn":["box"]}]}
mcp__computer__computer {"actions":[{"kind":"drag","from_x":120,"from_y":100,"x":240,"y":180}]}
Use actual screenshot coordinates. Inspect the result before marking the rectangle done or placing the circle. If a rectangle already landed, preserve it. If the canvas is still loading, use look_at_screen before deciding. If the user says "make that one red" and two shapes are equally plausible, call ask_user alone to identify the shape.`

export const planTool = (task: Task, check: () => void, withExample = true): ToolModuleFactory => ({ signal }) => ({
  name: 'plan',
  instructions: `Work from all confirmed user instructions in order. Add compatible requests and revise only conflicting work.
Compare the latest authorized view with the plan and execution evidence. Resolve uncertain or partial effects before acting again. Preserve manual changes. If an old step already landed, edit the existing result where possible.
Call update_plan before the first desktop input, after a new instruction or resume, and as steps finish. When the next action is clear from the current view, include update_plan followed by one computer call in the same response. The host runs them in order. Otherwise update the plan alone.
Use the current plan version, initially 0. Supply the entire plan in execution order. Keep goals short and omit private screen contents, field values and raw inputs.
Keep IDs stable when revising a goal. Reopen done steps as pending if needed. Keep replaced steps as superseded and use new IDs for replacements. List dependencies before consumers and update references when replacing a dependency.
Work on the first pending step only. Take a small useful action as soon as safe. Avoid repeatedly planning unchanged work. Check outcomes against fresh evidence before marking done. A plan grants no permissions and records no proof of execution.${withExample ? example : ''}`,
  async canUseTool(name, input) {
    if (name !== 'mcp__plan__update_plan') return null
    return revision.safeParse(input).success
      ? { behavior: 'allow' }
      : { behavior: 'deny', message: 'Invalid plan. Supply only version and the complete ordered steps with id, goal, status and optional dependsOn.' }
  },
  server: createSdkMcpServer({
    name: 'plan', preload: ['update_plan'],
    tools: [
      tool('update_plan', 'Reconcile the ordered plan with current instructions and observations.', revision.shape, async ({ version, steps }) => {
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
