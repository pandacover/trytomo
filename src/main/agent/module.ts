// The driver builds tool modules per reply and calls end even on cancellation or failure.
import type { McpServerConfig, PermissionResult } from './runtime'
import type { Step } from '@shared/steps'
import type { NewAttachmentInput } from '@shared/types'

export interface RunContext {
  readonly transientFeedback?: boolean
  readonly computerTrace?: import('../computer/trace').ComputerTrace
  readonly sessionId: string
  readonly messageId: string
  /** The job the reply works on (its thread's job), for tool sets that keep job notes (agent/notes.ts). */
  readonly jobId?: string | null
  /** Adds a step line to the reply; it is saved with the message and shown at once. */
  readonly step: (step: Step) => Promise<void>
  readonly attach: (file: NewAttachmentInput) => Promise<void>
  /** Aborted when the reply ends: done, failed, or stopped. */
  readonly signal: AbortSignal
}

export type ReplyActivity =
  | { kind: 'planning' | 'writing' | 'retry' | 'connected' | 'recovery' }
  | { kind: 'tool'; name: string }

export type TransientObservation = string | {
  discard?: () => void
  text: string
  image: { mime: 'image/jpeg' | 'image/png'; data: string }
}

export interface ToolModule {
  /** A selected post-action view, consumed only by the next HTTP request. */
  readonly feedbackObservation?: () => Promise<TransientObservation | undefined>
  /** A transient, authorized read for this reply only. Revalidate at the send boundary. */
  readonly initialObservation?: (signal: AbortSignal) => Promise<{
    read: () => Promise<TransientObservation | null>
    discard?: () => void
  } | null>
  /** Transient runtime state, separate from the saved steps and the model's context. */
  readonly activity?: (event: ReplyActivity) => void
  /** The MCP server name; the model sees its tools as `mcp__<name>__<tool>`. */
  readonly name: string
  readonly instructions: string
  readonly server: McpServerConfig
  /**
   * A server outside the app (the user's own): its calls get step lines from `stepFor` too, and the
   * reply says so when it can't connect.
   */
  readonly external?: boolean
  /** SDK built-in tools this set brings along, e.g. 'WebSearch'. */
  readonly builtins?: ReadonlyArray<string>
  /**
   * The step line for a call of one of `builtins` (or of an `external` server's tools). The agent runtime
   * runs those itself, so the driver adds the line when the call's result comes back. Null for no line.
   */
  readonly stepFor?: (name: string, input: Record<string, unknown>) => Step | null
  /**
   * Whether a tool call may run. Called for every call in the reply; returns null for calls that
   * belong to another module. Without it, this module's own tools are allowed.
   */
  readonly canUseTool?: (name: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<PermissionResult | null>
  /** Called once when the reply ends, however it ends. */
  readonly end?: () => Promise<void>
}

/** Whether `name` is one of the tool set's own tools: its server's, or a built-in it brings. */
export const ownsTool = (m: ToolModule, name: string) => name.startsWith(`mcp__${m.name}__`) || (m.builtins?.includes(name) ?? false)

/** What the model is told of a call the user refused. */
export const DENIED = 'The user denied this.'

/** What a tool's work behind a tool set answers: words for the model, and a step line for the user. */
export interface ToolResult {
  ok: boolean
  text: string
  step: Step | null
}

const asContent = async (ctx: RunContext, r: ToolResult) => {
  if (r.step) await ctx.step(r.step)
  return { content: [{ type: 'text' as const, text: r.ok ? r.text : `Error: ${r.text}` }], ...(r.ok ? {} : { isError: true }) }
}

/** Runs a tool's work and answers with its result; a throw is an error result. */
export const guarded = (ctx: RunContext, f: () => Promise<ToolResult>) =>
  f().then(
    (r) => asContent(ctx, r),
    (e: unknown) => asContent(ctx, { ok: false, text: e instanceof Error ? e.message : String(e), step: null })
  )

/** Builds a tool set for one reply. The driver calls each factory once per reply it runs. */
export type ToolModuleFactory = (ctx: RunContext) => ToolModule

/** The in-process MCP server of a tool set made with createSdkMcpServer (tests connect to it directly). */
export const inProcess = (m: ToolModule) => {
  if (m.server.type !== 'sdk' || !('instance' in m.server)) throw new Error(`${m.name} isn't an in-process server`)
  return m.server.instance
}
