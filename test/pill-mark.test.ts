import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../gui/mark.js', import.meta.url), 'utf8')
const original = 'M6 6.5L12 12.5L12 25.5L6 19.5ZM13 6.5L19 12.5L19 21.3L13 15.3ZM20 6.5L26 12.5L26 17.2L20 11.1Z'

function renderer(reduced = false) {
  let now = 0
  let path = ''
  let rests = 0
  const frames = new Set<(now: number) => void>()
  const update: (levels: number[] | null) => void = runInNewContext(source + '\nanimateMark(path, reduced, onRest)', {
    path: { setAttribute(_: string, value: string) { path = value } },
    reduced: { matches: reduced },
    onRest() { rests++ },
    performance: { now: () => now },
    requestAnimationFrame(fn: (now: number) => void) { frames.add(fn); return 1 }
  })
  return {
    update,
    step(ms: number) {
      now += ms
      const scheduled = [...frames]
      frames.clear()
      for (const draw of scheduled) draw(now)
      return { path, rests, pending: frames.size }
    }
  }
}

test('the original three faces split into six sound-reactive bars and rejoin exactly', () => {
  const { update, step } = renderer()
  update(null)
  expect(step(50)).toEqual({ path: original, pending: 0, rests: 0 })
  update([0])
  const midway = step(120).path
  const quiet = step(120).path
  expect(midway.match(/M/g)).toHaveLength(6)
  expect(midway).not.toBe(quiet)
  update([0, .2, .1, .4, .6, 1])
  const loud = step(240).path
  expect(loud.match(/M/g)).toHaveLength(6)
  expect(loud).not.toBe(quiet)
  update(null)
  const returning = step(120).path
  expect(returning).not.toBe(loud)
  expect(returning).not.toBe(original)
  expect(step(120)).toEqual({ path: original, pending: 0, rests: 1 })
})

test('a quick release reverses partway and a new hold interrupts the return', () => {
  const { update, step } = renderer()
  update([.5])
  step(100)
  update(null)
  step(50)
  update([.2])
  expect(step(100).rests).toBe(0)
  update(null)
  expect(step(160)).toEqual({ path: original, pending: 0, rests: 1 })
})

test('reduced motion displays current levels without interpolating between frames', () => {
  const { update, step } = renderer(true)
  update([.1])
  const quiet = step(16)
  expect(quiet.pending).toBe(0)
  update([.9])
  const loud = step(16)
  expect(loud.pending).toBe(0)
  expect(loud.path).not.toBe(quiet.path)
  update(null)
  expect(step(16)).toEqual({ path: original, pending: 0, rests: 1 })
})
