// The driver builds tool modules per reply and calls end even on cancellation or failure.
import type { McpServerConfig, PermissionResult } from './runtime'
import type { Step } from '@shared/steps'
import type { NewAttachmentInput } from '@shared/types'

export interface RunContext {
  readonly sessionId: string
  readonly messageId: string
  /** Adds a step line to the reply; it is saved with the message and shown at once. */
  readonly step: (step: Step) => Promise<void>
  readonly attach: (file: NewAttachmentInput) => Promise<void>
  /** Aborted when the reply ends: done, failed, or stopped. */
  readonly signal: AbortSignal
}

export type ReplyActivity =
  | { kind: 'planning' | 'writing' | 'retry' | 'connected' | 'recovery' }
  | { kind: 'tool'; name: string }

export interface ToolModule {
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
  /** Optional activity label for an external tool call. */
  readonly stepFor?: (name: string, input: Record<string, unknown>) => Step | null
  /**
   * Whether a tool call may run. Called for every call in the reply; returns null for calls that
   * belong to another module. Without it, this module's own tools are allowed.
   */
  readonly canUseTool?: (name: string, input: Record<string, unknown>, signal: AbortSignal, toolUseID?: string) => Promise<PermissionResult | null>
  /** Called once when the reply ends, however it ends. */
  readonly end?: () => Promise<void>
}

export const ownsTool = (m: ToolModule, name: string) => name.startsWith(`mcp__${m.name}__`)

export type ToolModuleFactory = (ctx: RunContext) => ToolModule

/** The in-process MCP server of a tool set made with createSdkMcpServer (tests connect to it directly). */
export const inProcess = (m: ToolModule) => {
  if (m.server.type !== 'sdk' || !('instance' in m.server)) throw new Error(`${m.name} isn't an in-process server`)
  return m.server.instance
}
