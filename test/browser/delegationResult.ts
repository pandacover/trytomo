// Emit measurements only. Never write page data, account details, prompts or tool arguments.
import { z } from 'zod'
import { liveRun } from '../../src/main/computer/trace'

const count = z.int().nonnegative()
const ms = z.number().nonnegative()
export const delegationResult = z.strictObject({
  mode: z.enum(['live', 'scripted']),
  platform: z.enum(['win32', 'darwin', 'linux']),
  electron: z.string().regex(/^\d+\.\d+\.\d+$/),
  arm: z.enum(['phase1', 'off', 'on']),
  workload: z.enum(['form', 'import', 'dialog', 'move', 'animation', 'loading']),
  model: z.enum(['gpt-6.1-terra', 'gpt-6.3-astra']),
  status: z.enum(['complete', 'timeout', 'approval', 'paused', 'failed', 'no-report']),
  totalMs: ms, firstPressMs: ms.nullable(), firstEditMs: ms.nullable(), callsToFirstPress: count.nullable(),
  calls: count, tokens: count.nullable(), images: count, imageBytes: count,
  cpuMs: ms.nullable(), peakWorkingSetKiB: count, initialWorkingSetKiB: count,
  detection: z.strictObject({ probes: count, ms: ms.nullable() }).optional(),
  review: z.strictObject({
    success: z.boolean(), wrongActions: count, wrongTargets: count, duplicateEdits: count,
    presses: count, edits: count, falsePauses: count.nullable(), mutation: z.boolean()
  }),
  // A scripted trial never inherits the "live" label or synthetic usage values.
  replies: z.array(z.strictObject({
    worker: z.boolean(),
    initialRead: liveRun.shape.initialRead ?? z.never().optional(),
    responses: liveRun.shape.responses
  }))
})
