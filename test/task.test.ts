import { expect, test } from 'bun:test'
import { Task } from '../src/main/agent/task'

test('a correction revises the current attempt and keeps interrupted actions distinct', () => {
  const task = new Task('Caption the clip.')
  task.begin()
  const { id, version } = task.snapshot
  task.record('click', 'dispatched')
  task.record('click', 'confirmed')
  task.record('click', 'dispatched')
  task.guide('Make captions smaller.')
  task.record('click', 'dispatched')
  task.record('click', 'sent')
  expect(task.snapshot.progress).toEqual([
    { attempt: 1, version, kind: 'click', outcome: 'confirmed' },
    { attempt: 1, version, kind: 'click', outcome: 'dispatched' },
    { attempt: 1, version: task.version, kind: 'click', outcome: 'sent' }
  ])
  task.pause()
  task.guide('Actually use the previous style.')
  expect(task.status).toBe('paused')
  task.begin()
  expect(task.snapshot).toMatchObject({ id, attempt: 2, status: 'running' })
  expect(task.prompt()).toMatch(/Caption the clip.*confirmed.*dispatched.*smaller.*sent.*previous style/)
})

test('a question accepts one answer for its own task and version, then awaits explicit resume', () => {
  const task = new Task('Edit the clip.')
  const other = new Task('Edit another clip.')
  for (const current of [task, other]) {
    current.begin()
    current.ask('Which title?')
  }
  const first = task.snapshot.question!
  expect(() => other.answer(first, 'Wrong task')).toThrow('Stale')
  expect(() => task.begin()).toThrow()
  task.guide('Use track two.')
  expect(task.status).toBe('paused')
  task.begin()
  task.ask('Which title?')
  const second = task.snapshot.question!
  expect(() => task.answer(first, 'Wrong version')).toThrow('Stale')
  expect(() => task.answer(second, '   ')).toThrow()
  task.answer(second, 'The last one.')
  expect(task.snapshot).toMatchObject({ status: 'paused', question: null, attempt: 2 })
  expect(() => task.answer(second, 'Duplicate')).toThrow('Stale')
  expect(task.prompt()).toMatch(/Use track two.*Which title.*The last one/)
  expect(task.prompt()).not.toMatch(/Duplicate|Wrong/)
})

test('snapshots cannot change the question, instructions or execution evidence', () => {
  const task = new Task('Edit.')
  task.begin()
  task.record('write_field', 'dispatched')
  task.ask('Which field?')
  const copy = task.snapshot
  copy.instructions.length = 0
  copy.progress[0]!.outcome = 'written'
  copy.question!.question = 'Replace everything?'
  task.answer(copy.question!, 'The title.')
  expect(task.prompt()).toMatch(/Edit.*dispatched.*Which field.*The title/)
  expect(task.prompt()).not.toContain('Replace everything')
  expect(task.snapshot.progress[0]!.outcome).toBe('dispatched')
})

test('only the pending question supplies speech vocabulary, even after a caller edits a snapshot', () => {
  const task = new Task('Choose a profile.')
  task.begin()
  task.ask('Which profile?', ['Old profile', 'You'])
  const old = task.snapshot.question!
  task.pause()
  task.begin()
  const options = ['U', 'Test']
  task.ask('Which profile?', options)
  const current = task.snapshot.question!
  options[0] = 'You'
  current.choices![0] = 'You'
  expect(() => task.answer(old, 'u', 'speech')).toThrow('Stale')
  task.answer(current, 'you', 'speech')
  expect(task.snapshot.instructions.at(-1)).toMatchObject({ text: 'you', choices: ['U', 'Test'], matchedChoice: 'U' })
  expect(task.prompt()).not.toContain('Old profile')
  task.begin()
  task.ask('What exact text should I enter?')
  task.answer(task.snapshot.question!, 'you', 'speech')
  expect(task.snapshot.instructions.at(-1)).toEqual({
    kind: 'answer', version: task.version, text: 'you', source: 'speech', question: 'What exact text should I enter?'
  })
})

test('only explicit resume restarts interrupted or returned work and Stop is terminal', () => {
  const task = new Task('Edit.')
  task.begin()
  expect(() => task.begin()).toThrow()
  task.takeover()
  expect(() => task.record('click', 'sent')).toThrow()
  expect(() => task.finish('returned')).toThrow()
  expect(task.status).toBe('takeover')
  for (const outcome of ['failed', 'returned'] as const) {
    task.begin()
    task.finish(outcome)
    expect(task.status).toBe(outcome)
  }
  task.begin()
  task.ask('Continue?')
  const pending = task.snapshot.question!
  task.stop()
  task.stop()
  expect(() => task.answer(pending, 'Yes')).toThrow()
  expect(() => task.begin()).toThrow()
  expect(() => task.guide('Continue')).toThrow()
  expect(task.snapshot).toMatchObject({ status: 'stopped', question: null, attempt: 4 })
})
