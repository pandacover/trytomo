import { z } from 'zod'

type Args = Record<string, unknown>
type Schema = z.core.JSONSchema.JSONSchema

export interface StrictInput {
  parameters: Args
  decode: (args: Args) => Args
}

// Generate the Responses contract and the inverse null mapping from the same
// input schema. Local Zod refinements, defaults and permission checks still run.
export function strictInput(shape: z.ZodRawShape): StrictInput {
  const source = z.toJSONSchema(z.strictObject(shape), {
    io: 'input', reused: 'ref', cycles: 'throw'
  })
  const definitions: Record<string, Schema> = {}

  function resolve(schema: Schema): Schema {
    if (!schema.$ref) return schema
    const { $ref, ...siblings } = schema
    const target = source.$defs?.[$ref.slice('#/$defs/'.length)]
    if (!target) throw new Error('Unresolved strict tool schema reference.')
    return { ...resolve(target), ...siblings }
  }

  function convert(node: Schema): Schema {
    const schema = resolve(node)
    // Share repeated objects and arrays such as desktop action lists. Inline
    // primitive references so descriptions never become siblings of $ref.
    if (node.$ref && (schema.type === 'object' || schema.type === 'array') && Object.keys(node).length === 1) {
      const key = node.$ref.slice('#/$defs/'.length)
      definitions[key] ??= convert(schema)
      return { $ref: node.$ref }
    }
    const { type, description, oneOf, anyOf } = schema
    const result: Schema = description ? { description } : {}
    if (oneOf || anyOf) return { ...result, anyOf: (oneOf ?? anyOf!).map(convert) }
    if (!type || Array.isArray(type)) throw new Error('Unsupported strict tool input schema.')
    result.type = type
    if (type === 'object') {
      const properties = schema.properties ?? {}
      result.properties = Object.fromEntries(Object.entries(properties).map(([key, child]) => {
        if (typeof child === 'boolean') throw new Error('Unsupported strict tool property.')
        const value = convert(child)
        return [key, schema.required?.includes(key) ? value : { anyOf: [value, { type: 'null' }] }]
      }))
      result.required = Object.keys(properties)
      result.additionalProperties = false
    }
    if (type === 'array') {
      if (typeof schema.items !== 'object' || Array.isArray(schema.items)) throw new Error('Unsupported strict tool array.')
      result.items = convert(schema.items)
    }
    if (schema.const !== undefined) result.enum = [schema.const]
    for (const key of ['enum', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum',
      'exclusiveMinimum', 'exclusiveMaximum', 'minItems', 'maxItems'] as const)
      if (schema[key] !== undefined) Object.assign(result, { [key]: schema[key] })
    return result
  }

  // Only remove null from a declared optional property on the selected
  // branch. Preserve required nulls, array entries and unknown properties
  // for local rejection, even when a different action allows that key.
  function normalize(node: Schema, value: unknown) {
    if (!value || typeof value !== 'object') return
    const schema = resolve(node)
    const variants = schema.oneOf ?? schema.anyOf
    if (variants) {
      const matches = variants.map(resolve).filter(branch => {
        if (Array.isArray(value)) return branch.type === 'array'
        return branch.type === 'object' && (branch.required ?? []).every(key => {
          const field = branch.properties?.[key]
          const literal = typeof field === 'object' ? resolve(field).const : undefined
          return Object.hasOwn(value, key) && (literal === undefined || literal === Reflect.get(value, key))
        })
      })
      // A closed alternative can extend a shorter one (e.g. actions plus
      // edit regions). Disambiguate before decoding optional nested nulls.
      const selected = matches.length > 1 && !Array.isArray(value)
        ? matches.filter(branch => Object.keys(value).every(key => Object.hasOwn(branch.properties ?? {}, key)))
        : matches
      if (selected.length === 1) normalize(selected[0]!, value)
    } else if (Array.isArray(value)) {
      const items = schema.items
      if (typeof items === 'object' && !Array.isArray(items)) for (const item of value) normalize(items, item)
    } else if (schema.properties) {
      const args = value as Args
      for (const [key, child] of Object.entries(schema.properties)) {
        if (!Object.hasOwn(args, key) || typeof child === 'boolean') continue
        if (args[key] === null && !schema.required?.includes(key)) delete args[key]
        else normalize(child, args[key])
      }
    }
  }

  const parameters = convert(source)
  if (Object.keys(definitions).length) parameters.$defs = definitions
  return {
    parameters,
    decode(args) {
      normalize(source, args)
      return args
    }
  }
}
