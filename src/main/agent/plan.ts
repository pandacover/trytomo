import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { DesktopPlatform } from '../computer/desktop'
import { computerBatch } from '../computer/inputs'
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

// The executor report and current plan must describe the same last step.
// The query separately requires a successful, fresh result image. Neither
// condition establishes that the model has interpreted the image correctly.
export function finalRevision(task: Task, input: Record<string, unknown>) {
  const parsed = revision.safeParse(input)
  const { plan, progress, version, attempt } = task.snapshot
  const last = progress.at(-1)
  if (!parsed.success || !plan || !task.planReady || parsed.data.version !== plan.version ||
      last?.version !== version || last.attempt !== attempt || last.planVersion !== plan.version ||
      !['sent', 'confirmed', 'written'].includes(last.outcome)) return false
  const pending = plan.steps.filter(step => step.status === 'pending')
  if (pending.length !== 1 || pending[0]!.id !== last.stepId) return false
  pending[0]!.status = 'done'
  return isDeepStrictEqual(parsed.data.steps, plan.steps)
}

interface Experiments {
  platform: DesktopPlatform
  planAction: boolean
  planReply: boolean
  strokeBatch?: boolean
}

function example(options?: Experiments) {
  const combined = options?.planAction
  const plan = { version: 1, steps: [
    { id: 'box', goal: 'Draw rectangle', status: 'pending', dependsOn: null },
    { id: 'circle', goal: 'Add adjacent circle', status: 'pending', dependsOn: ['box'] }
  ], ...(options?.planReply && { reply: null }) }
  const computer = {
    actions: [{ kind: 'drag', from_x: 120, from_y: 100, x: 240, y: 180, expect: null }],
    ...(options?.strokeBatch && { independent_strokes: null })
  }
  const calls = combined ? JSON.stringify({ ...plan, computer })
    : JSON.stringify(plan) + '\nmcp__computer__computer ' + JSON.stringify(computer)
  return `

Example only. The user requested a rectangle, then added a circle beside it. At version 1 the plan has just the pending rectangle (ID box). If input is authorized and the current screenshot shows an empty canvas with the rectangle tool selected, issue ${combined ? 'this single tool call' : 'these two tool calls in order in the same response'}.
mcp__plan__update_plan ${calls}
Use actual screenshot coordinates. Inspect the result before marking the rectangle done or placing the circle. If a rectangle already landed, preserve it. If the canvas is still loading, use look_at_screen before deciding. If the user says "make that one red" and two shapes are equally plausible, call ask_user alone to identify the shape.`
}

export const planTool = (task: Task, check: () => void, withExample = true, options?: Experiments): ToolModuleFactory => ({ signal }) => ({
  name: 'plan',
  instructions: `Work from all confirmed user instructions in order. Add compatible requests and revise only conflicting work.
Compare the latest authorized view with the plan and execution evidence. Resolve uncertain or partial effects before acting again. Preserve manual changes. If an old step already landed, edit the existing result where possible.
Call update_plan before the first desktop input, after a new instruction or resume, and as steps finish. When the next action is clear from the current view, ${options?.planAction
  ? 'include computer with its complete actions array inside update_plan. Send this tool call alone. The host accepts the plan first, then checks the actions independently. With a current plan, use the ordinary computer tool alone.'
  : 'include update_plan followed by one computer call in the same response. The host runs them in order.'} Otherwise update the plan alone.${options?.planReply ? `
Only immediately after inspecting a successful fresh result screenshot that verifies the requested outcome, you may mark the sole remaining pending step done and include a nonempty reply to the user inside update_plan. Change nothing else. Send this call alone without any action. If uncertain, observe again or explain the uncertainty in a separate reply. Never infer success from a plan or receipt.` : ''}
Use null for unused optional fields, including dependsOn when there are no dependencies. Use the current plan version, initially 0. Supply the entire plan in execution order. Keep goals short and omit private screen contents, field values and raw inputs.
Keep IDs stable when revising a goal. Reopen done steps as pending if needed. Keep replaced steps as superseded and use new IDs for replacements. List dependencies before consumers and update references when replacing a dependency.
Work on the first pending step only. Take a small useful action as soon as safe. Avoid repeatedly planning unchanged work. Check outcomes against fresh evidence before marking done. A plan grants no permissions and records no proof of execution.${withExample ? example(options) : ''}`,
  async canUseTool(name, input) {
    if (name !== 'mcp__plan__update_plan') return null
    return revision.safeParse(input).success
      ? { behavior: 'allow' }
      : { behavior: 'deny', message: 'Invalid plan. Supply only version and the complete ordered steps with id, goal, status and dependsOn (null if unused).' }
  },
  server: createSdkMcpServer({
    name: 'plan', strict: true, preload: ['update_plan'],
    tools: [
      tool('update_plan', 'Reconcile the ordered plan with current instructions and observations.', {
        ...revision.shape,
        // The query separates these before the strict plan check so an
        // invalid action cannot prevent a valid plan from being accepted.
        ...(options?.planAction && { computer: computerBatch(options.platform, options.strokeBatch).optional() }),
        ...(options?.planReply && { reply: z.string().trim().min(1).optional() })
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
