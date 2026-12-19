import { expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { inProcess } from '../src/main/agent/module'
import { planTool, type PlanStep } from '../src/main/agent/plan'
import { desktopBatch, type PlannedCall } from '../src/main/agent/runtime/batch'
import { Task } from '../src/main/agent/task'

const first: PlanStep = { id: 'a', goal: 'Open the draft', status: 'pending' }
const next: PlanStep = { id: 'b', goal: 'Fill in the title', status: 'pending', dependsOn: ['a'] }

test('only a successful leading host plan can share a response with one ordered computer call', () => {
  const call = (name: string): PlannedCall => ({ name, call_id: name, def: undefined, input: {} })
  const plan = call('mcp__plan__update_plan')
  const input = call('mcp__computer__computer')
  function afterPlan(planning: boolean, result = {}, ...rest: PlannedCall[]) {
    const batch = desktopBatch([plan, ...rest], planning)!
    expect(batch.before(plan)).toBeUndefined()
    batch.after(plan, result)
    return batch.before(rest[0]!)
  }
  expect(afterPlan(true, {}, input)).toBeUndefined()
  expect(afterPlan(false, {}, input)).toBeDefined()
  expect(afterPlan(true, { failed: true }, input)).toBeDefined()
  expect(afterPlan(true, { replan: true }, input)).toBeDefined()
  expect(afterPlan(true, {}, input, input)).toBeDefined()
  expect(afterPlan(true, {}, call('mcp__computer__write_field'))).toBeDefined()
  expect(afterPlan(true, {}, call('mcp__approval__ask_approval'))).toBeDefined()
  const batch = desktopBatch([input, plan, input], true)!
  batch.after(input, { verified: false })
  expect(batch.before(plan)).toBeDefined()
  expect(batch.before(input)).toBeDefined()
})

test('plan versions track accepted revisions independently from instructions and executor evidence', () => {
  const task = new Task('Open the draft', true)
  task.begin()
  expect(task.planReady).toBe(false)
  task.updatePlan(0, [first])
  expect(task.planReady).toBe(true)
  task.record('click', 'dispatched')
  task.record('click', 'sent')
  task.guide('Fill in the title')
  expect(task.planReady).toBe(false)
  const steps: PlanStep[] = [{ ...first, status: 'done' }, { ...next }]
  task.updatePlan(1, steps)
  steps[1]!.goal = 'mutated'
  task.snapshot.plan!.steps.length = 0
  task.record('write_field', 'dispatched')
  task.guide('Actually change the subtitle instead')
  expect(task.planReady).toBe(false)
  expect(task.snapshot.plan).toMatchObject({ version: 2, instructionVersion: 2, attempt: 1, steps: [
    { ...first, status: 'done' }, next
  ] })
  task.updatePlan(2, [
    { ...first, status: 'done' }, { ...next, status: 'superseded' },
    { ...next, id: 'c', goal: 'Change the subtitle' }
  ])
  task.record('write_field', 'dispatched')
  task.record('write_field', 'written')
  expect(task.snapshot.progress).toEqual([
    { version: 1, attempt: 1, stepId: 'a', planVersion: 1, kind: 'click', outcome: 'sent' },
    { version: 2, attempt: 1, stepId: 'b', planVersion: 2, kind: 'write_field', outcome: 'dispatched' },
    { version: 3, attempt: 1, stepId: 'c', planVersion: 3, kind: 'write_field', outcome: 'written' }
  ])
  expect(task.prompt()).toMatch(/Open the draft.*Fill in the title.*dispatched.*Actually change the subtitle.*written/)
  expect(task.prompt()).toContain(JSON.stringify(task.snapshot.plan))
  expect(task.prompt()).not.toContain('mutated')
})

test('invalid or stale changes never partially replace the plan or fabricate evidence', () => {
  const task = new Task('Edit the draft', true)
  task.begin()
  task.updatePlan(0, [first, next])
  const prior = task.snapshot
  const invalid: PlanStep[][] = [
    [first, first], [first], [next, first], [first, { ...next, dependsOn: ['missing'] }],
    [{ ...first, dependsOn: ['b'] }, next], [first, { ...next, status: 'done' }],
    [{ ...first, status: 'superseded' }, next]
  ]
  for (const steps of invalid) expect(() => task.updatePlan(1, steps)).toThrow()
  expect(() => task.updatePlan(0, [first, next])).toThrow()
  expect(task.snapshot).toEqual(prior)
  task.updatePlan(1, [{ ...first, status: 'done' }, { ...next, status: 'superseded' }])
  expect(task.planReady).toBe(false)
  expect(() => task.updatePlan(2, [first, next])).toThrow()
  expect(task.snapshot.progress).toEqual([])
})

test('resume, answers and a pause between replies all require fresh reconciliation', () => {
  const task = new Task('Open the draft', true)
  task.begin()
  task.updatePlan(0, [first])
  task.finish('returned')
  task.pause()
  expect(task.status).toBe('paused')
  task.begin()
  expect(task.planReady).toBe(false)
  task.updatePlan(1, [first])
  task.takeover()
  expect(() => task.updatePlan(2, [first])).toThrow()
  task.begin()
  expect(task.planReady).toBe(false)
  task.ask('Which draft?')
  task.answer(task.snapshot.question!, 'The first')
  task.begin()
  expect(task.planReady).toBe(false)
  task.updatePlan(2, [first])
  expect(task.planReady).toBe(true)
  task.stop()
  expect(task.planReady).toBe(false)
  expect(() => task.updatePlan(3, [first])).toThrow()
})

test('the plan tool checks authority and schema, with no goals in successful receipts', async () => {
  const task = new Task('Open the draft', true)
  task.begin()
  const controller = new AbortController()
  let stale = true
  const server = inProcess(planTool(task, () => {
    if (stale) throw new Error('Stale decision')
  })({ signal: controller.signal, sessionId: 'test', messageId: 'test', async step() {}, async attach() {} }))
  const client = new Client({ name: 'test', version: '1' })
  const [ours, theirs] = InMemoryTransport.createLinkedPair()
  const update = (step: object, version = 0) => client.callTool({ name: 'update_plan', arguments: { version, steps: [step] } })
  try {
    await server.connect(theirs)
    await client.connect(ours)
    expect((await update(first)).isError).toBe(true)
    stale = false
    for (const malformed of [{ id: ' ' }, { goal: '' }, { status: 'written' }, { evidence: 'sent' }])
      expect((await update({ ...first, ...malformed })).isError).toBe(true)
    expect(task.planReady).toBe(false)
    expect((await update(first)).content).toEqual([{ type: 'text', text: '{"version":1}' }])
    expect((await update(first)).isError).toBe(true)
    controller.abort()
    expect((await update(first, 1)).isError).toBe(true)
    expect(task.snapshot.plan?.version).toBe(1)
  } finally {
    await client.close()
    await server.close()
  }
})
