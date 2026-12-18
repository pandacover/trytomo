import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { inProcess } from '../../src/main/agent/module'
import type { Desktop, Verification } from '../../src/main/computer/desktop'
import { computerTools } from '../../src/main/computer/tools'

export function offlineSession(
  desktop: Desktop, sessionId: string, messageId: string,
  permissions = { input: true, screenshots: true }, signal = new AbortController().signal
) {
  let calls = 0
  let receipt = ''
  let proof: Verification | undefined
  // Read the executor's normalized verification without persisting diagnostics.
  const tools = computerTools(desktop, permissions, () => {}, {
    desktop: desktop.platform, directory: '', record() {}, async flush() {},
    recordVerification(_id, _index, _check, result) { proof = result }
  })({ signal, sessionId, messageId, async step() {}, async attach() {} })
  const server = inProcess(tools)
  const client = new Client({ name: 'offline', version: '1' })

  async function invoke(name: string, args: Record<string, unknown> = {}) {
    const gate = await tools.canUseTool!(`mcp__computer__${name}`, args, signal, String(++calls))
    if (gate?.behavior !== 'allow') throw new Error(`Denied ${name} in ${sessionId}`)
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }))
    signal.throwIfAborted()
    const first = result.content[0]
    if (first?.type !== 'text') throw new Error('Missing receipt')
    const image = result.content.find(block => block.type === 'image')
    if (!image && !name.startsWith('inspect_field')) throw new Error(`No frame from ${name} in ${sessionId}`)
    receipt = result.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n')
    return {
      first: first.text, text: receipt, stopped: !!result.isError, proof,
      frame: image && Buffer.from(image.data, 'base64').toString()
    }
  }

  return async function run(script: (call: typeof invoke) => Promise<void>) {
    const [ours, theirs] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(theirs)
      await client.connect(ours)
      await script(invoke)
    } catch (error) {
      if (!signal.aborted || error !== signal.reason) throw error
    } finally {
      await client.close()
      await server.close()
    }
    return { calls, proof, receipt }
  }
}
