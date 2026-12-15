import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { inProcess, type ToolModuleFactory } from '../src/main/agent/module'
import type { Step } from '../src/shared/steps'

export const connectTools = async (make: ToolModuleFactory, jobId?: string) => {
  const steps: Step[] = []
  const module = make({
    sessionId: 's1', messageId: 'm1', jobId, signal: new AbortController().signal,
    step: async (s) => void steps.push(s), attach: async () => {}
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await inProcess(module).connect(a)
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(b)
  const call = async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
    const before = steps.length
    const out = await client.callTool({ name, arguments: args }, undefined, { signal }) as { content: Array<{ text?: string }>; isError?: boolean }
    return { text: out.content.map((c) => c.text ?? '').join(''), isError: out.isError === true, step: steps.length > before ? steps.at(-1) : undefined }
  }
  return { call, steps, module, [Symbol.asyncDispose]: () => client.close() }
}
