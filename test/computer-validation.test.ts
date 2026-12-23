import { expect, test } from 'bun:test'
import { z } from 'zod'
import { strictInput } from '../src/main/agent/runtime/strict'
import { inputSchema } from '../src/main/computer/inputs'
import { schemaFeedback } from '../src/main/computer/validation'

const batch = z.strictObject({ actions: z.array(inputSchema()).min(1) })
const secret = 'private-argument-879'
const click = { kind: 'click', x: 1, y: 2 }
const line = (point: unknown) => ({
  kind: 'pointer_path', mode: 'move',
  paths: [{ points: [[1, 2], [3, 4]] }, { points: [[1, 2], point] }]
})

function feedback(input: unknown) {
  const parsed = batch.safeParse(input)
  if (parsed.success) throw new Error('Expected an invalid computer proposal')
  const result = schemaFeedback(input, parsed.error)
  expect(JSON.stringify(result)).not.toContain(secret)
  return result
}

test('identify a missing drag coordinate without echoing this action or its valid prefix', () => {
  const result = feedback({ actions: [{ kind: 'type_text', text: secret }, { kind: 'drag', from_x: 879, x: 2, y: 3 }] })
  expect(result).toMatchObject({ category: 'invalid_type', actionIndex: 2, kind: 'drag', path: 'actions[1].from_y' })
  expect(result.message).toContain('Input 2 (drag). Missing actions[1].from_y')
  expect(result.message).toContain('start (from_x, from_y) and end (x, y)')
  expect(result.message).not.toContain('879')
})

test('missing paths and present non-arrays use distinct safe reasons and a complete correction', () => {
  const stroke = { kind: 'pointer_path', mode: 'drag' }
  for (const paths of [undefined, null, secret, { points: [[1, 2], [3, secret]] }]) {
    const result = feedback({ actions: [paths === undefined ? stroke : { ...stroke, paths }] })
    expect(result).toMatchObject({ category: 'invalid_type', path: 'actions[0].paths',
      reason: paths === undefined ? 'missing' : 'wrong_type' })
    expect(result.message).toContain((paths === undefined ? 'Missing' : 'Wrong type for') + ' actions[0].paths')
    expect(result.message).toContain('array')
    const correction = JSON.parse(result.message.slice(result.message.indexOf('{"actions"')))
    expect(batch.parse(strictInput(batch.shape).decode(correction))).toMatchObject({ actions: [{ ...stroke, paths: [{ points: expect.any(Array) }] }] })
  }
})

test('report a malformed waypoint, including a specific coordinate when the union identifies it', () => {
  for (const [point, suffix] of [[null, ''], [[1, 2, 3], ''], [[secret, 5], '[0]'], [{ x: 2, y: secret }, '.y'],
    [{ y: 2 }, '.x'], [[1, -2], '[1]'], [{ x: 2, y: 3, [secret]: true }, '']] as const) {
    const result = feedback({ actions: [line(point)] })
    expect(result.path).toBe('actions[0].paths[1].points[1]' + suffix)
    expect(result.message).toContain('[x,y] or {x,y}')
    expect(result.message).toContain('nonnegative integer')
  }
})

test('give type, range, enum and shape corrections for specific schema fields', () => {
  for (const [action, field, correction] of [
    [{ ...click, x: secret }, 'x', 'nonnegative integer'],
    [{ ...click, button: secret }, 'button', 'left, right or middle'],
    [{ ...click, count: 1.5 }, 'count', 'integer from 1 to 3'],
    [{ kind: 'scroll', direction: 'up', x: 1, y: 2, amount: 31 }, 'amount', '1 to 30'],
    [{ kind: 'press_keys', combo: '' }, 'combo', 'nonempty string'],
    [{ ...click, expect: { role: secret } }, 'expect.role', 'text_field'],
    [{ ...click, expect: { mode: secret } }, 'expect.mode', 'same, transition or observe'],
    [{ ...click, expect: { enabled: secret } }, 'expect.enabled', 'boolean'],
    [{ ...line(null), paths: [{ points: [] }] }, 'paths[0].points', 'at least two waypoints'],
    [{ ...line(null), paths: [{ points: [[1, 2], [1, 3]], duration_ms: 0 }] }, 'paths[0].duration_ms', 'positive integer'],
    [{ kind: 'fill_field', application: secret, name: secret, window: secret, expected_value: secret, text: secret + '\0' },
      'text', 'without NUL']
  ] as const) {
    const result = feedback({ actions: [action] })
    expect(result.path).toBe('actions[0].' + field)
    expect(result.message).toContain(correction)
  }
})

test('expect refinements explain the failed rule while keeping private checks hidden', () => {
  for (const [check, guidance, reason] of [
    [{}, 'at least one check', 'missing_expectation'],
    [{ mode: 'observe', focus: secret }, 'observe" alone', 'observe_with_checks'],
    [{ mode: 'transition' }, 'application or window', 'missing_destination'],
    [{ value: secret }, 'focus or role "text_field"', 'missing_value_target']
  ] as const) {
    const result = feedback({ actions: [{ ...click, expect: check }] })
    expect(result).toMatchObject({ path: 'actions[0].expect', category: 'custom', reason })
    expect(result.message).toContain(guidance)
  }
})

test('unknown fields and kinds are never copied, including prototype names', () => {
  for (const name of [secret, '__proto__', 'toString', 'constructor']) {
    for (const input of [{ actions: [click], [name]: true }, { actions: [{ ...click, [name]: true }] },
      { actions: [{ ...click, expect: { [name]: true } }] }, { actions: [{ kind: name }] }]) {
      const result = feedback(input)
      expect(JSON.stringify(result)).not.toContain(name)
      if (result.path === 'actions[0].kind') {
        expect(result.kind).toBeUndefined()
        expect(result.message).toContain('pointer_path')
      } else expect(result.category).toBe('unrecognized_keys')
    }
  }
})

test('structural errors do not invent an action or a cause', () => {
  for (const input of [null, {}, { actions: [] }, { actions: secret }, { actions: [click], [secret]: true }]) {
    const result = feedback(input)
    expect(result.actionIndex).toBeUndefined()
    expect(result.message).toContain('actions array')
  }
  const result = feedback({ actions: [null] })
  expect(result.actionIndex).toBe(1)
  expect(result.kind).toBeUndefined()
  expect(result.message).toContain('action object')
})

test('unexpected schema paths fall back without rendering the issue or its message', () => {
  const input = { [secret]: true }
  const error = z.object({ [secret]: z.string() }).safeParse(input).error!
  const result = schemaFeedback(input, error)
  expect(result.path).toBeUndefined()
  expect(JSON.stringify(result)).not.toContain(secret)
})
