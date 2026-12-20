import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { JsonSchemaType, jsonSchemaValidator } from '@modelcontextprotocol/sdk/validation'
import type { z } from 'zod'
import { strictInput } from './strict'
import type { McpSdkServerConfigWithInstance } from './types'

export interface ToolExtras {
  searchHint?: string
  annotations?: ToolAnnotations
}

/** A tool's input, from its zod shape (optional keys stay present, as the old SDK typed them). */
export type InferShape<T extends z.ZodRawShape> = { [K in keyof T]: T[K] extends { _output: infer O } ? O : never } & {}

export interface SdkTool<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string
  description: string
  shape: S
  handler: (args: InferShape<S>, extra: unknown) => Promise<CallToolResult>
  extras?: ToolExtras
}

export const SEARCH_HINT = 'tomo/searchHint'

export const tool = <S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  handler: (args: InferShape<S>, extra: unknown) => Promise<CallToolResult>,
  extras?: ToolExtras
): SdkTool<S> => ({ name, description, shape, handler, ...(extras ? { extras } : {}) })

// Build Ajv lazily. Each reply creates several MCP clients and servers that rarely validate a schema.
export const lazyValidator = (): jsonSchemaValidator => {
  let ajv: AjvJsonSchemaValidator | null = null
  return { getValidator: <T>(schema: JsonSchemaType) => (ajv ??= new AjvJsonSchemaValidator()).getValidator<T>(schema) }
}

export const createSdkMcpServer = (o: { name: string; version?: string; tools?: ReadonlyArray<SdkTool<any>>; preload?: readonly string[]; strict?: boolean }): McpSdkServerConfigWithInstance => {
  const server = new McpServer({ name: o.name, version: o.version ?? '1.0.0' }, { capabilities: { tools: {} }, jsonSchemaValidator: lazyValidator() })
  const strictInputs = o.strict ? new Map(o.tools?.map(t => [t.name, strictInput(t.shape)])) : undefined
  for (const t of o.tools ?? [])
    server.registerTool(
      t.name,
      {
        description: t.description,
        inputSchema: t.shape,
        ...(t.extras?.annotations ? { annotations: t.extras.annotations } : {}),
        ...(t.extras?.searchHint ? { _meta: { [SEARCH_HINT]: t.extras.searchHint } } : {})
      },
      t.handler as never
    )
  return { type: 'sdk', name: o.name, instance: server, ...(strictInputs && { strictInputs }), ...(o.preload ? { preload: o.preload } : {}) }
}
