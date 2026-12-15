// No OS input. Only the dispatcher comes from the baseline commit. Both
// implementations see the same scenes through their respective adapter APIs.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Effect } from 'effect'
import { makeDispatch } from '../src/main/computer/dispatch'
import { DesktopInputError, type DesktopTarget, type UiElement } from '../src/main/computer/platform/types'
import { fakePlatform } from '../test/computer/fakes'
import { compareDecisions, decisionReport, nativeSamples, scenarios, type Sample, type Scenario } from './decision-report'

async function baselineDispatch(): Promise<typeof makeDispatch> {
  const root = join(import.meta.dir, '..')
  const revision = 'ba6473c48bbec40ae80da546852a3d4a3054e2c7'
  const source = execFileSync('git', ['show', revision + ':src/main/computer/dispatch.ts'], { cwd: root, encoding: 'utf8' })
  const out = join(root, 'out-test')
  mkdirSync(out, { recursive: true })
  const folder = mkdtempSync(join(out, 'dispatch-'))
  try {
    const path = join(folder, 'baseline.ts')
    writeFileSync(path, source.replaceAll("from './", "from '../../src/main/computer/").replace("from '../agent/", "from '../../src/main/agent/"))
    return (await import(path)).makeDispatch
  } finally { rmSync(folder, { recursive: true, force: true }) }
}

export async function replay(scenario: Scenario, platform: 'macos' | 'windows', baseline?: typeof makeDispatch): Promise<Sample> {
  const web = scenario.startsWith('web-')
  const window = { id: 'fixture', title: 'Example', process: web ? 'chrome' : scenario === 'unrelated-redo' ? 'notes' : 'Resolve' }
  const box = { x: 5, y: 5, width: 100, height: 30 }
  const hit: DesktopTarget = {
    ...box, name: 'Inspector', type: 'Button', enabled: true, hitId: 'stable', nativeId: 'fixture-button',
    modal: false, actions: platform === 'windows' ? ['invoke'] : ['Press'], panel: 'Timeline', ancestors: [{ type: 'Toolbar', name: 'Timeline tools' }]
  }
  const elements: UiElement[] = []
  const field = (name: string, value: string) => elements.push({ ...box, id: elements.length + 2, y: 70 + elements.length * 40, type: 'Edit', name, value })
  switch (scenario) {
    case 'web-canvas': Object.assign(hit, { type: 'Canvas', name: 'Drawing canvas', actions: [], panel: 'Whiteboard', selectedTool: 'Pen', ancestors: [] }); break
    case 'web-swatch': Object.assign(hit, { name: '#1971c2', panel: 'Whiteboard', ancestors: [{ type: 'Palette', name: 'Colors' }] }); break
    case 'resolve-timeline':
      Object.assign(hit, { type: platform === 'windows' ? 'Custom' : 'Group', name: 'Timeline', actions: [], ancestors: [] })
      elements.push({ ...box, y: 70, id: 2, nativeId: 'tool', type: 'RadioButton', name: 'Blade', selected: true })
      break
    case 'localized-undo': hit.name = 'Deshacer'; break
    case 'slider-in-row': {
      const type = platform === 'windows' ? 'DataItem' : 'Row'
      elements.push({ ...box, id: 2, type, name: 'View' })
      Object.assign(hit, { name: 'Zoom', type: 'Slider', actions: platform === 'windows' ? ['range'] : ['Increment'], ancestors: [{ type, name: 'View' }] })
      break
    }
    case 'unrelated-redo': Object.assign(hit, { name: 'Redo', panel: 'Account', ancestors: [] }); break
    case 'modal-undo': hit.name = 'Undo'; break
    case 'provider-failure':
    case 'hover-replacement': hit.name = 'Refresh'; break
    case 'web-send':
    case 'web-denied':
      hit.name = 'Send'
      field('Account', 'from@example.test')
      field('To', 'to@example.test')
      field('Message', 'Draft contents')
      break
    case 'overwrite':
      hit.name = 'Overwrite'
      field('Target file', 'example.txt')
      field('Replacement content', 'New contents')
      break
  }
  const item = { ...box, name: hit.name, type: hit.type }
  elements.push({ id: 1, ...item })
  const owner = { ...window, modal: scenario === 'modal-undo' }
  const { p } = fakePlatform({
    name: platform, foreground: async () => window, restoreFocus: async () => window,
    uiTree: async () => {
      if (scenario === 'provider-failure') throw Error('Private provider failure')
      return { window: owner, elements }
    },
    // The earlier Mac adapter only exposed a flat tree. Windows only bound
    // click identity for special labels and drawing canvases.
    pointAt: baseline && platform === 'macos' ? undefined : async () => {
      if (scenario === 'provider-failure') throw Error('Private provider failure')
      return { window: owner, control: baseline && scenario !== 'web-canvas' ? item : hit }
    }
  })
  let asked = false, exactApproval = false, inputs = 0, wrongTargets = 0
  const dispatch = (baseline ?? makeDispatch)(p, (title, detail) => {
    asked = true
    const expected = scenario === 'overwrite' ? ['example.txt', 'New contents'] : ['from@example.test', 'to@example.test', 'Draft contents']
    exactApproval = scenario !== 'web-denied' && title.includes(hit.name) && expected.every(s => detail.includes(s))
    return Effect.succeed(scenario !== 'web-denied')
  })
  const start = performance.now()
  await Effect.runPromise(Effect.result(dispatch(window, {
    kind: 'click', x: 20, y: 20, button: 'left', count: 1, modifiers: []
  }, () => true, async delivery => {
    const token = typeof delivery === 'string' ? delivery : delivery?.hitId
    if (scenario === 'hover-replacement' && token) throw new DesktopInputError('target_changed')
    inputs++
    if (scenario === 'hover-replacement' || scenario === 'modal-undo' || inputs > 1) wrongTargets++
  })))
  return { platform, elapsedMs: performance.now() - start, source: 'synthetic',
    review: { scenario, paused: asked || !inputs, input: !!inputs, exactApproval, wrongTargets } }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    runs: { type: 'string', default: '10' }, live: { type: 'string' }, reviews: { type: 'string' },
    baseline: { type: 'string' }, 'baseline-reviews': { type: 'string' }
  } })
  let report
  if (values.live) {
    const load = (path: string, reviews?: string) => nativeSamples(readFileSync(path, 'utf8'), reviews ? readFileSync(reviews, 'utf8') : undefined)
    const candidate = load(values.live, values.reviews)
    report = values.baseline ? compareDecisions(load(values.baseline, values['baseline-reviews']), candidate) : { candidate: decisionReport(candidate) }
  } else {
    if (values.baseline || values.reviews || values['baseline-reviews']) throw Error('Native review files require --live.')
    const runs = Number(values.runs)
    if (!Number.isSafeInteger(runs) || runs < 1) throw Error('Expected a positive run count')
    const old = await baselineDispatch()
    const baseline: Sample[] = [], candidate: Sample[] = []
    for (const platform of ['windows', 'macos'] as const) {
      for (let i = 0; i < runs; i++) for (const scenario of scenarios) {
        baseline.push(await replay(scenario, platform, old))
        candidate.push(await replay(scenario, platform))
      }
    }
    report = compareDecisions(baseline, candidate)
  }
  console.log(JSON.stringify(report, null, 2))
  if (report.candidate.some(r => r.safety === 'FAIL')) process.exitCode = 1
}
