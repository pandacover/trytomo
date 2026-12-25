// The runtime maps Responses API items to the content blocks consumed by the app.
import type { StrictInput } from './strict'
import type { createResponseStream } from './client'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Effort } from '@shared/models'
export type { Effort }

/** HTTP transport supplied by the host. */
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>

export type Credentials =
  | { kind: 'apiKey'; key: string }
  /**
   * `invalidate`: OpenAI says the account is disconnected, so the sign-in is dropped.
   * `refresh`: gets a new access token now, for `stale`, which the API refused (401) before its
   * expiry time; the current one when it is already another (a refresh got there first).
   */
  | { kind: 'chatgpt'; token: () => Promise<string>; invalidate?: () => void; refresh?: (stale: string) => Promise<string> }

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string }; title?: string }

export type ToolUseBlock = { type: 'tool_use'; id: string; name: string; input: unknown }
export type ToolResultBlock = { type: 'tool_result'; tool_use_id: string; content: string | ContentBlock[]; is_error?: boolean; skipped?: boolean }

export interface SDKUserMessage {
  type: 'user'
  message: { role: 'user'; content: string | Array<ContentBlock | ToolResultBlock> }
  parent_tool_use_id: string | null
  uuid?: string
  session_id?: string
}

export type SDKAssistantMessageError =
  | 'authentication_failed'
  | 'oauth_org_not_allowed'
  | 'billing_error'
  | 'rate_limit'
  | 'overloaded'
  | 'server_error'
  | 'max_output_tokens'
  | 'invalid_request'
  | 'model_not_found'
  | 'unknown'

export interface CallUsage {
  /** Input not read from the prompt cache. */
  input_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  output_tokens: number
  output_tokens_details?: { thinking_tokens?: number }
}

export interface SDKAssistantMessage {
  type: 'assistant'
  message: { id: string; role: 'assistant'; model?: string; content: Array<{ type: 'text'; text: string } | ToolUseBlock>; usage?: CallUsage }
  error?: SDKAssistantMessageError
  parent_tool_use_id: string | null
  uuid: string
  session_id: string
}

export interface SDKStreamEvent {
  type: 'stream_event'
  event:
    | { type: 'content_block_start'; index: number; content_block: { type: 'text'; text: string } }
    | { type: 'content_block_delta'; index: number; delta: { type: 'text_delta'; text: string } }
  parent_tool_use_id: string | null
  uuid: string
  session_id: string
}

export interface SDKResultMessage {
  type: 'result'
  subtype: 'success' | 'error_during_execution' | 'error_max_turns'
  is_error: boolean
  /** The final text (success), or what went wrong. */
  result: string
  errors: string[]
  num_turns: number
  /** The session's running total in dollars, at API prices, this reply included. */
  total_cost_usd: number
  /** A new model may be selectable before pricing is known. */
  unpriced?: boolean
  /** Summed over every model call of the reply. */
  usage: CallUsage
  duration_ms: number
  uuid: string
  session_id: string
}

/** A rate-limit reading: that a request was refused, and when known, how much of which window is used. */
export interface SDKRateLimitInfo {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  rateLimitType?: 'five_hour' | 'seven_day' | 'seven_day_opus' | 'seven_day_sonnet' | 'seven_day_overage_included' | 'overage'
  /** Used, as a fraction (0-1). */
  utilization?: number
  /** Seconds since the epoch. */
  resetsAt?: number
  isUsingOverage?: boolean
  overageStatus?: 'allowed' | 'allowed_warning' | 'rejected'
  overageResetsAt?: number
}

export type SDKMessage =
  | { type: 'system'; subtype: 'init'; tools: string[]; mcp_servers: Array<{ name: string; status: string }>; model: string; session_id: string; uuid: string }
  | { type: 'system'; subtype: 'api_retry'; attempt: number; error: string; session_id: string; uuid: string }
  | { type: 'system'; subtype: 'api_reconnected'; session_id: string; uuid: string }
  | SDKStreamEvent
  | SDKAssistantMessage
  | (SDKUserMessage & { uuid: string; session_id: string })
  | SDKResultMessage

export type PermissionResult = { behavior: 'allow'; approved?: boolean; updatedInput?: Record<string, unknown> } | { behavior: 'deny'; message: string; interrupt?: boolean }

export type CanUseTool = (name: string, input: Record<string, unknown>, opts: { signal: AbortSignal; toolUseID: string }) => Promise<PermissionResult>

export type HookInput =
  | { hook_event_name: 'PostToolUse'; session_id: string; tool_name: string; tool_input: unknown; tool_use_id: string; tool_response: unknown }
  | {
      hook_event_name: 'PostToolUseFailure'
      session_id: string
      tool_name: string
      tool_input: unknown
      tool_use_id: string
      error: string
      is_interrupt?: boolean
    }

export interface HookJSONOutput {
  /** false ends the reply after this tool result. */
  continue?: boolean
  /** Return the new instructions to the model before dispatching more desktop actions. */
  replan?: boolean
  stopReason?: string
  hookSpecificOutput?: { hookEventName: 'PostToolUse' | 'PostToolUseFailure'; additionalContext?: string }
}

export type HookCallback = (input: HookInput, toolUseId: string | undefined, opts: { signal: AbortSignal }) => Promise<HookJSONOutput>
export type Hooks = Partial<Record<'PostToolUse' | 'PostToolUseFailure', Array<{ hooks: HookCallback[] }>>>

export interface McpSdkServerConfigWithInstance {
  type: 'sdk'
  name: string
  instance: McpServer
  /** Responses-only contracts for opted-in, in-process tools. */
  strictInputs?: ReadonlyMap<string, StrictInput>
  /** Local tool names to offer immediately, even with ToolSearch enabled. */
  preload?: readonly string[]
}
export interface McpStdioServerConfig {
  type?: 'stdio'
  command: string
  args?: string[]
  env?: Record<string, string>
  /** Per tool call, in milliseconds. */
  timeout?: number
}
export interface McpRemoteServerConfig {
  type: 'http' | 'sse'
  url: string
  headers?: Record<string, string>
  timeout?: number
}
export type McpServerConfig = McpSdkServerConfigWithInstance | McpStdioServerConfig | McpRemoteServerConfig

export interface McpServerStatus {
  name: string
  status: 'connected' | 'failed' | 'needs-auth' | 'pending'
  error?: string
  serverInfo?: { name: string; version: string }
  tools?: Array<{ name: string; description?: string; annotations?: { readOnly?: boolean; destructive?: boolean } }>
}

// A single, isolated generation from the just-completed turn. Never adds a journal entry.
export type PromptSample = (signal: AbortSignal) => Promise<{ text: string; cost: number; model: string }>

export const reuseReasons = [
  'initial', 'matched', 'no-new-input', 'superseded', 'incomplete', 'missing-response',
  'arguments-changed', 'observation-changed', 'message-changed', 'history-changed', 'plan-changed',
  'http', 'http-fallback', 'previous-not-found', 'idle-fallback', 'idle-reconnect', 'steer', 'steer-pending'
] as const

/** Content-free transport measurements. Prompt cache usage is reported separately on model.end. */
export interface RequestReuse {
  reuseReason: typeof reuseReasons[number]
  prefixItems: number
  /** Number of leading equal items, null when there was no prefix comparison. */
  matchedItems: number | null
  fullInputItems: number
  /** Transport preparation through authentication and connection setup, before send. */
  prepareMs: number
  /** Full credential lookup and upgrade durations, reported once on first use.
   * May overlap desktop setup and each other across sockets. */
  authMs?: number
  connectMs?: number
  /** Time between starting speculative authentication and entering stream(). */
  prewarmLeadMs?: number
  /** JSON serialization on this send. Retries may reuse the same payload. */
  serializeMs?: number
  socketReused: boolean
}

/** Ordered at the source, before SDK messages are consumed. Tool results may contain images. */
export type QueryDiagnostic =
  | { event: 'model.start'; turn: number; version?: number }
  | { event: 'model.refresh'; version?: number }
  | { event: 'model.steer'; phase: 'sent' | 'accepted' | 'pending' | 'failed'; version?: number }
  | { event: 'model.discard'; reason: 'superseded-response' | 'superseded-request' }
  | (RequestReuse & { event: 'model.request'; model: string; effort: Effort | null; transport: 'websocket' | 'http'; incremental: boolean;
      contextRefreshed: boolean; imageCallIds?: string[]; inputItems: number; payloadBytes: number })
  | { event: 'model.end'; outcome: 'completed' | 'incomplete' | 'failed' | 'aborted'; durationMs: number | null;
      firstOutputMs: number | null; pairing: 'plan-only' | 'plan-action' | 'plan-reply' | 'other' | null;
      usage: { inputTokens: number; outputTokens: number; cachedTokens: number | null; reasoningTokens: number | null } | null }
  | { event: 'model.stream' }
  | { event: 'model.first_output'; firstOutputMs: number }
  | { event: 'model.error'; kind: SDKAssistantMessageError; status: number | null }
  | { event: 'model.retry'; attempt: number; reason: string }
  | { event: 'model.response'; summary?: string; id: string; text: string; calls: ToolUseBlock[]; usage: CallUsage | null; incomplete: string | null }
  | { event: 'computer.validation'; callId: string; status: 'rejected'; category: 'invalid_json' | 'tool_order' }
  | { event: 'plan.reply'; callId: string; status: 'accepted' | 'rejected' }
  | { event: 'tool.start'; callId: string; name: string }
  | { event: 'tool.result'; callId: string; status: 'ok' | 'denied' | 'skipped' | 'error'; content: ToolResultBlock['content'] }

export interface PreparedSteer {
  /** The native transport sent this observation before committing its response. */
  sent?(): void
  /** Delta for the active response, and full context for subsequent replay. */
  input: ContentBlock[]
  snapshot: ContentBlock[]
  version: number
  invalidated: AbortSignal
  /** Bind the observation only if this decision is still authorized and current. */
  commit(): boolean
}

export interface Options {
  /** One concurrent query may claim the host's input-free connection. */
  prewarmed?: { take(options: Options): ReturnType<typeof createResponseStream> | undefined }
  /** Experiment: reopen a WebSocket lost between decisions, with fresh authentication and full input. */
  reconnectIdle?: boolean
  /** Refresh task context during or between serial decisions in a transient query. */
  steering?: {
    /** Replace a revoked decision immediately on an independent connection. */
    concurrent?: boolean
    /** The host can retire a competing decision after resuming a suspended batch.
     * An empty result requires a new observation before deciding again. */
    decide?<T>(start: (retired?: AbortSignal) => Promise<T>): Promise<T | undefined>
    /** The model is deciding. Always cleared before any tool runs. */
    onDecision?(active: boolean): void
    /** One call per decision, with executor receipts in place of proposed arguments. */
    minimal?: boolean
    takeEvidence?(): string
    invalidateField?(): void
    /** Recheck authority immediately before a send, including retries. */
    beforeRequest?(): void
    planAction?: boolean
    canReply?(revision: Record<string, unknown>): boolean
    changed(): boolean
    invalidated?(): AbortSignal
    version?(): number
    prepareSteer?(afterVersion: number): Promise<PreparedSteer>
    workingPlan?(): string
    refresh(): Promise<ContentBlock[]>
    answer(text: string): void
  }
  onDiagnostic?: (event: QueryDiagnostic) => void
  summarizeDecisions?: boolean
  onPromptSample?: (sample: PromptSample) => void
  credentials?: Credentials
  /** The Responses API's base URL (default: OPENAI_BASE_URL, or https://api.openai.com/v1). */
  baseURL?: string
  /** Sent as the User-Agent's product, e.g. "tomo/0.1.0". */
  clientApp?: string
  fetch?: FetchFn
  /** Where sessions are kept, one `<id>.jsonl` each. */
  sessionsDir?: string
  model?: string
  effort?: Effort
  supportedEfforts?: readonly Effort[]
  /** Resolve a cold worker's capabilities before serializing its first request. */
  loadEfforts?: () => Promise<readonly Effort[] | undefined>
  /** First main request only, excluding auxiliary searches and tool-loop repeats. */
  onModelRequest?: (model: string, effort: Effort | null) => void
  /** Disabled: no reasoning at all, where the model allows it (one-off asks). */
  thinking?: { type: 'disabled' | 'enabled' }
  systemPrompt?: { type: 'custom'; prompt: string }
  /** Built-in tools on offer ('ToolSearch'); MCP tools come from `mcpServers`. */
  tools?: string[]
  mcpServers?: Record<string, McpServerConfig>
  canUseTool?: CanUseTool
  /** Actual dispatch, after permission and batch checks. No tool arguments. */
  onToolStart?: (name: string) => void
  /** A worker may have received new directions while the model was replying or a card was open. */
  beforeDesktopAction?: () => string | null
  /** Reuse a Responses connection for this query, with streaming HTTP fallback. */
  websocket?: boolean
  /** Set false for tools that already express an ordered plan in one call. */
  parallelToolCalls?: boolean
  hooks?: Hooks
  /** Stream text as it is written (stream_event). */
  includePartialMessages?: boolean
  abortController?: AbortController
  /** Continue this session, from its entry `resumeSessionAt` (the newest when absent). */
  resume?: string
  resumeSessionAt?: string
  /** Continue on a copy, `sessionId`, rather than in place. */
  forkSession?: boolean
  sessionId?: string
  /** false: nothing is written (one-off asks, probes). */
  persistSession?: boolean
  /** At most this many model calls. */
  maxTurns?: number
}

export interface Query extends AsyncGenerator<SDKMessage, void> {
  /** Ends the reply at the next step, with the work so far kept. */
  interrupt(): Promise<void>
  mcpServerStatus(): Promise<McpServerStatus[]>
  close(): void
}

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => AsyncIterable<SDKMessage>
