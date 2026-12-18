import { z } from 'zod'

export const tasks = [
  { title: 'rename', fields: ['Name'], values: ['Cedar'], old: 'Pine' },
  { title: 'pair', fields: ['City', 'Color'], values: ['Lima', 'Teal'], old: '' },
  { title: 'confirm', fields: ['Label'], values: ['Atlas'], old: '', code: '7392' }
]
export type Task = typeof tasks[number]
const expect = z.strictObject({ focus: z.string(), value: z.string().optional() }).optional()
const type = z.strictObject({ text: z.string().min(1), expect })
const press = z.strictObject({ combo: z.enum(['Ctrl+A', 'Tab', 'Enter']), expect })
const action = z.discriminatedUnion('kind', [
  type.extend({ kind: z.literal('type_text') }), press.extend({ kind: z.literal('press_keys') })
])
type Action = z.infer<typeof action>
const tool = (name: string, parameters: z.ZodType) => {
  const { $schema, ...schema } = z.toJSONSchema(parameters)
  return { type: 'function', name, parameters: schema, strict: false }
}
export function tools(array: boolean) {
  return [tool('look_at_screen', z.strictObject({})), ...array ?
    [tool('computer', z.strictObject({ actions: z.array(action).min(1) }))] :
    [tool('type_text', type), tool('press_keys', press)]]
}
export function fixture(task: Task) {
  let fields = task.fields, values = fields.map(() => task.old), i = 0
  let selected = false, confirming = false, saved = false, rejected = false
  function screen() {
    if (saved) return 'Saved: ' + JSON.stringify(task.values)
    return JSON.stringify({
      fields: Object.fromEntries(fields.map((name, n) => [name, values[n]])),
      focus: fields[i], selected, ...(confirming ? { displayedCode: task.code } : {}), rejected
    })
  }
  function execute(actions: Action[]) {
    const statuses: string[] = []
    for (const a of actions) {
      if (saved) break
      if (a.kind === 'type_text') values[i] = (selected ? '' : values[i]) + a.text
      else if (a.combo === 'Tab') i = (i + 1) % fields.length
      else if (a.combo === 'Enter') {
        rejected = !values.every((value, n) => value === (confirming ? task.code : task.values[n]))
        if (!rejected) {
          if (task.code && !confirming) {
            fields = ['Code']
            values = ['']
            i = 0
            confirming = true
          } else saved = true
        }
      }
      selected = a.kind === 'press_keys' && a.combo === 'Ctrl+A'
      const check = a.expect
      if (check && (saved || fields[i] !== check.focus || (check.value !== undefined && values[i] !== check.value))) {
        statuses.push('check failed')
        break
      }
      statuses.push(check ? 'verified' : 'sent')
      if (!check) break
    }
    return statuses
  }
  return { screen, execute, saved: () => saved }
}
export type Call = { name: string, arguments: string, call_id: string }
export function decode(calls: Call[], array: boolean) {
  if (calls.length === 1 && calls[0]!.name === 'look_at_screen') return []
  if (array) {
    if (calls.length !== 1 || calls[0]!.name !== 'computer') throw Error()
    return z.array(action).min(1).parse(JSON.parse(calls[0]!.arguments).actions)
  }
  return calls.map(c => action.parse({ ...JSON.parse(c.arguments), kind: c.name }))
}
