import assert from 'node:assert/strict'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation'
import type { ComputerTaskRequest } from '../../../src/main/computer/run'
import type { trial } from '../council/trial'
import { call } from '../../../test/fakeResponses'

const computer = 'mcp__computer__computer'
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
type Tool = { name: string, strict: boolean, parameters: JsonSchemaType }

export type Observe = (request: ComputerTaskRequest, script: Record<string, unknown>[]) => void
// compare.sh adds this final argument to both disposable copies of trial.
export type InstrumentedTrial = (...args: [...Parameters<typeof trial>, observe?: Observe]) => ReturnType<typeof trial>

export function sample(strict: boolean, injection?: Record<string, unknown>) {
  const stats = { bytes: 0, tools: 0, instructions: 0, args: 0, valid: [] as boolean[], validation: [] as string[] }
  const observe: Observe = (request, script) => {
    const { fetch, diagnostics } = request
    assert(fetch)
    // Consume a duplicate slot so the original script still starts at step one.
    if (injection) script.unshift(script[0]!)
    const record = diagnostics?.record
    if (diagnostics && record) diagnostics.record = event => {
      if (injection && event.event === 'desktop.action' && event.outcome === 'dispatched')
        assert(stats.validation.length > 1, 'Input dispatched before the corrected proposal')
      if (event.event === 'computer.validation')
        stats.validation.push(event.status === 'accepted' ? 'accepted' : event.category)
      record(event)
    }
    const ajv = new AjvJsonSchemaValidator()
    const validators = new Map<string, ReturnType<typeof ajv.getValidator>>()
    request.fetch = async (url, init) => {
      const raw = String(init?.body)
      const { tools, instructions }: { tools: Tool[], instructions: string } = JSON.parse(raw)
      assert(tools.every(t => t.strict === strict))
      stats.bytes += Buffer.byteLength(raw)
      stats.tools += bytes(tools)
      stats.instructions += bytes(instructions)
      const scripted = await fetch(url, init)
      const response = injection && !stats.valid.length ? call(computer, injection, 's0') : scripted
      // Read only the fake SSE response. Check the actual argument JSON before
      // the client's null normalization, masking or executor validation.
      const data = (await response.clone().text()).split('event: response.completed\ndata: ')[1]!
      for (const item of JSON.parse(data).response.output) {
        if (item.type !== 'function_call') continue
        const parameters = tools.find(t => t.name === item.name)!.parameters
        const schema = JSON.stringify(parameters)
        const validate = validators.get(schema) ?? ajv.getValidator(parameters)
        validators.set(schema, validate)
        stats.valid.push(validate(JSON.parse(item.arguments)).valid)
        stats.args += Buffer.byteLength(item.arguments)
      }
      return response
    }
  }
  return { stats, observe }
}
