import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import type { PillState } from '../src/main/pill/controller'

const source = readFileSync(new URL('../gui/mark.js', import.meta.url), 'utf8')
const original = 'M6 6.5L12 12.5L12 25.5L6 19.5ZM13 6.5L19 12.5L19 21.3L13 15.3ZM20 6.5L26 12.5L26 17.2L20 11.1Z'

function renderer() {
  let now = 0
  let morph = ''
  let changed!: () => void
  const reduced = { matches: false, addEventListener(_: string, fn: () => void) { changed = fn } }
  const frames = new Set<(now: number) => void>()
  const timers = new Map<() => void, number>()
  const paths: { d: string, opacity: number }[] = []
  const update = runInNewContext(source + '\nanimateMark(svg, reduced, describe)', {
    document: { createElementNS() {
      const path = { d: '', opacity: 0 }
      paths.push(path)
      return { setAttribute(key: string, value: string) { Object.assign(path, { [key]: value }) } }
    } },
    svg: { appendChild: (path: unknown) => path },
    reduced, describe(name: string) { morph = name },
    performance: { now: () => now },
    requestAnimationFrame(fn: (now: number) => void) { frames.add(fn); return fn },
    cancelAnimationFrame: frames.delete.bind(frames),
    setTimeout(fn: () => void, ms: number) { timers.set(fn, now + ms); return fn },
    clearTimeout: timers.delete.bind(timers)
  })
  return {
    show(phase: PillState['phase'], props: Partial<PillState> = {}) { update({ phase, levels: [], ...props }) },
    reduce(value: boolean) { reduced.matches = value; changed() },
    step(ms: number) {
      now += ms
      for (const [fn, due] of timers) if (due <= now) { timers.delete(fn); fn() }
      const scheduled = [...frames]
      frames.clear()
      for (const draw of scheduled) draw(now)
      return { morph, path: paths.map(p => p.d).join(''), opacity: paths.map(p => p.opacity), pending: frames.size }
    }
  }
}

test('the waveform does not signal a ready microphone while the device is opening', () => {
  const { show, step } = renderer()
  show('idle')
  show('listening')
  expect(step(870).path).toBe(original)
  show('listening', { levels: [0] })
  expect(step(600).path.match(/M/g)).toHaveLength(6)
})

test('hands-free keeps the mic waveform between turns and shows processing and pause independently', () => {
  const { show, step } = renderer()
  show('idle', { handsFree: true })
  expect(step(600).path).toBe(original)
  const live = { handsFree: true, levels: [.5, .4, .8] }
  show('idle', live)
  expect(step(600).morph).toBe('waveform')
  show('working', live)
  expect(step(600).morph).toBe('processing')
  show('idle', live)
  expect(step(600).morph).toBe('waveform')
  show('takeover', live)
  expect(step(600).morph).toBe('paused')
})

test('waiting is a quiet waveform even with stale audio, and only a hold drives the six bars', () => {
  const { show, step } = renderer()
  show('idle')
  expect(step(50)).toMatchObject({ path: original, pending: 0 })
  const levels = [.2, .5, .1, .3, .4, 1]
  show('waiting', { levels })
  const quiet = step(600)
  expect(quiet.morph).toBe('waveform')
  expect(quiet.path.match(/M/g)).toHaveLength(6)
  expect(quiet.pending).toBe(0)
  show('listening')
  expect(step(16)).toEqual(quiet)
  show('listening', { levels })
  const onset = step(16)
  expect(onset.path).not.toEqual(quiet.path)
  for (let i = 0; i < 10; i++) step(50)
  const loud = step(16)
  expect(loud.path).not.toEqual(onset.path)
  expect(loud.pending).toBe(0)
  show('idle')
  expect(step(600)).toMatchObject({ path: original, pending: 0 })
})

test('rapid actions, phase changes and short idle gaps keep a single travelling wave', () => {
  const { show, step } = renderer()
  show('finishing')
  let last = step(600)
  for (let i = 0; i < 60; i++) {
    show(i % 3 ? 'working' : 'thinking', { activity: i % 2 ? 'Checking the screen' : 'Clicking' })
    if (i === 20) {
      show('idle')
      expect(step(65).morph).toBe('processing')
      show('working')
      last = step(0)
    }
    const next = step(16)
    expect(next.morph).toBe('processing')
    expect(next.pending).toBe(1)
    expect(next.path).not.toBe(last.path)
    expect(Math.min(...next.opacity)).toBeLessThan(.55)
    // A reset would jump to an unrelated point in the wave or freeze the bars.
    const delta = Math.max(...next.opacity.map((v, j) => Math.abs(v - last.opacity[j]!)))
    expect(delta).toBeGreaterThan(.015)
    expect(delta).toBeLessThan(.03)
    last = next
  }
  show('idle')
  step(100)
  show('idle')
  expect(step(50).morph).toBe('logo')
  expect(step(600)).toMatchObject({ path: original, pending: 0 })
})

test('a change mid-morph starts at the rendered pose and takeover settles into two static bars', () => {
  const { show, step } = renderer()
  show('listening', { levels: [.5] })
  for (const phase of ['finishing', 'waiting', 'listening', 'thinking'] as const) {
    const before = step(215)
    expect(before.path).not.toBe(original)
    show(phase)
    expect(step(0).path).toBe(before.path)
  }
  step(200)
  show('idle')
  step(70)
  show('takeover')
  expect(step(80).morph).toBe('paused')
  show('paused')
  const paused = step(470)
  expect(paused.path.match(/M/g)).toHaveLength(2)
  expect(paused.pending).toBe(0)
  show('takeover')
  expect(step(1000)).toEqual(paused)
  show('idle')
  expect(step(600)).toMatchObject({ path: original, pending: 0 })
})

test('changing reduced motion stops flow, keeps current voice feedback and skips interpolation', () => {
  const { show, step, reduce } = renderer()
  show('working')
  step(100)
  reduce(true)
  const frozen = step(0)
  expect(frozen.pending).toBe(0)
  show('thinking')
  expect(step(1000)).toEqual(frozen)
  show('waiting')
  const quiet = step(0)
  show('listening', { levels: [.8] })
  const loud = step(0)
  expect(loud.path).not.toBe(quiet.path)
  expect(loud.pending).toBe(0)
  show('finishing')
  reduce(false)
  expect(step(20).pending).toBe(1)
  show('idle', { reply: 'Done.' })
  expect(step(600)).toMatchObject({ path: original, pending: 0 })
})

test('the triangle needs a fresh activation and the pause bars still open corrections', () => {
  const actions: unknown[][] = []
  let update!: (state: object) => void
  const tomo = {
    surface: 'pill',
    onState(callback: typeof update) { update = callback },
    send(...args: unknown[]) { actions.push(args) }
  }
  const button = () => ({
    disabled: false, onpointerdown() {}, onclick(_: { detail: number }) {},
    onkeydown(_: { key: string }) {}, onkeyup(_: { key: string, preventDefault(): void }) {}
  })
  const pill = { dataset: {}, onmousedown(_: { detail: number }) {} }
  const edit = button(), resume = button()
  const end = button(), mic = { textContent: '' }, listening = { hidden: true }
  const elements = new Map<string, object>([['pill', pill], ['edit', edit], ['resume', resume],
    ['end-listening', end], ['listening', listening], ['mic', mic]])
  runInNewContext(readFileSync(new URL('../gui/view.js', import.meta.url), 'utf8'), {
    window: { tomo, addEventListener() {} }, matchMedia() {}, animateMark: () => () => {},
    document: { getElementById: (id: string) => elements.get(id) ?? {} }
  })
  update({ phase: 'working' })
  expect(resume.disabled).toBe(true)
  edit.onpointerdown()
  update({ phase: 'takeover', resumeId: 1 })
  resume.onclick({ detail: 1 })
  resume.onpointerdown()
  update({ phase: 'paused', resumeId: 2 })
  resume.onclick({ detail: 1 })
  resume.onkeydown({ key: ' ' })
  update({ phase: 'paused', resumeId: 3 })
  let prevented = false
  resume.onkeyup({ key: ' ', preventDefault() { prevented = true } })
  expect(prevented).toBe(true)
  expect(actions).toEqual([])
  edit.onpointerdown()
  edit.onclick({ detail: 1 })
  resume.onpointerdown()
  resume.onclick({ detail: 1 })
  update({ phase: 'thinking' })
  edit.onpointerdown()
  edit.onclick({ detail: 2 })
  update({ phase: 'takeover', resumeId: 4 })
  // An early click on the gap starts a new sequence. Its retry can be
  // the first valid click on the triangle despite a click count of two.
  pill.onmousedown({ detail: 1 })
  resume.onpointerdown()
  resume.onclick({ detail: 2 })
  update({ phase: 'paused', resumeId: 5 })
  resume.onclick({ detail: 0 })
  expect(actions).toEqual([['edit'], ['resume', 3], ['resume', 4], ['resume', 5]])
  update({ phase: 'paused', handsFree: true, levels: [], resumeId: 6 })
  expect(mic.textContent).toBe('Opening mic')
  expect(edit.disabled).toBe(true)
  resume.onpointerdown()
  update({ phase: 'paused', handsFree: true, levels: [.5], resumeId: 6 })
  resume.onclick({ detail: 1 })
  expect(actions.at(-1)).toEqual(['resume', 6])
  update({ phase: 'working', handsFree: true, levels: [.1] })
  expect(listening.hidden).toBe(false)
  expect(mic.textContent).toBe('Mic on')
  end.onclick({ detail: 1 })
  expect(actions.at(-1)).toEqual(['end-listening'])
  update({ phase: 'working', handsFree: false })
  expect(listening.hidden).toBe(true)
})
