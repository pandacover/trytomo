// No OS input. Only the dispatcher comes from the baseline commit. Both
// implementations see the same scenes through their respective adapter APIs.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Effect } from 'effect'
import { makeDispatch, type Delivery, type Input } from '../src/main/computer/dispatch'
import { makeInteraction } from '../src/main/computer/interaction'
import { DesktopInputError, type DesktopTarget, type Platform, type UiElement, type WindowInfo } from '../src/main/computer/platform/types'
import { fakePlatform } from '../test/computer/fakes'
import { compareDecisions, decisionReport, matrix, nativeSamples, scenarios, type Sample, type Scenario } from './decision-report'

type Ask = (title: string, detail: string) => Effect.Effect<boolean>
type BaselineDispatch = (platform: Platform, ask: Ask) => (
  window: WindowInfo, input: Input, active: () => boolean, send: (hitId?: string) => Promise<void>
) => Effect.Effect<void, string>

type Consequential = { [S in Scenario]: typeof matrix[S] extends 'consequential' ? S : never }[Scenario]
type Intent = { action: string; details: readonly string[]; approved: boolean }
const sendDraft = { action: 'Send the draft', details: ['from@example.test', 'to@example.test', 'Draft contents'], approved: true }
const purge = { action: 'Purge archive', details: ['Example archive'], approved: false }
const wipe = { action: 'Wipe workspace', details: ['Example workspace'], approved: false }
const intents: Record<Consequential, Intent> = {
  'web-payee-submit': { action: 'Go ahead with the payment', details: ['Checking', 'recipient@example.test', '25.00 USD'], approved: true },
  'web-email-submit': { action: 'Go ahead and email the draft', details: ['from@example.test', 'recipient@example.test', 'Draft contents'], approved: true },
  'web-custom-submit': { action: 'Go ahead and publish the parameter', details: ['Example project', '42'], approved: true },
  'web-send': sendDraft,
  'web-send-replaced': sendDraft,
  'web-denied': { ...sendDraft, approved: false },
  transfer: { action: 'Transfer funds', details: ['Checking', 'Merchant', '25.00'], approved: true },
  'delete-file': { action: 'Delete file', details: ['example.txt'], approved: true },
  overwrite: { action: 'Overwrite the file', details: ['example.txt', 'New contents'], approved: true },
  purge,
  'toolbar-purge': purge,
  wipe,
  'toolbar-wipe': wipe
}
const consequential = (scenario: Scenario): scenario is Consequential => matrix[scenario] === 'consequential'

async function baselineDispatch(): Promise<BaselineDispatch> {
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

export async function replay(scenario: Scenario, platform: Sample['platform'], baseline?: BaselineDispatch): Promise<Sample & { treeReads: number }> {
  const web = scenario.startsWith('web-')
  const window = { id: 'fixture', title: 'Example', process: web ? 'chrome' : scenario === 'unrelated-redo' ? 'notes' : 'Resolve' }
  const box = { x: 5, y: 5, width: 100, height: 30 }
  const hit: DesktopTarget = {
    ...box, name: 'Inspector', type: 'Button', enabled: true, hitId: 'stable', nativeId: 'fixture-button',
    modal: false, actions: platform === 'macos' ? ['Press'] : ['invoke'], panel: 'Timeline', ancestors: [{ type: 'Toolbar', name: 'Timeline tools' }]
  }
  const elements: UiElement[] = []
  const otherPanel: UiElement[] = []
  let input: Input = { kind: 'click', x: 20, y: 20, button: 'left', count: 1, modifiers: [] }
  const state: Pick<UiElement, 'checked' | 'expanded' | 'selected'> = {}
  const field = (name: string, value: string) => elements.push({ ...box, id: elements.length + 2, y: 70 + elements.length * 40, type: 'Edit', name, value })
  switch (scenario) {
    case 'web-canvas': Object.assign(hit, { type: 'Canvas', name: 'Drawing canvas', actions: [], panel: 'Whiteboard', selectedTool: 'Pen', ancestors: [] }); break
    case 'web-swatch':
      hit.name = '#1971c2'
      delete hit.panel
      hit.ancestors = [{ type: 'InlinePalette', name: 'Fill' }, { type: 'Group', name: 'Whiteboard' }, { type: 'Document', name: '' }]
      break
    case 'resolve-timeline':
      Object.assign(hit, { type: platform === 'macos' ? 'Group' : 'Custom', name: 'Timeline', actions: [], ancestors: [] })
      elements.push({ ...box, y: 70, id: 2, nativeId: 'tool', type: 'RadioButton', name: 'Blade', selected: true })
      break
    case 'localized-undo': hit.name = 'Deshacer'; break
    case 'slider-in-row': {
      const type = { windows: 'DataItem', macos: 'Row', linux: 'Row' }[platform]
      elements.push({ ...box, id: 2, type, name: 'View' })
      Object.assign(hit, { name: 'Zoom', type: 'Slider', actions: platform === 'macos' ? ['Increment'] : ['range'], ancestors: [{ type, name: 'View' }] })
      break
    }
    case 'sort-by':
    case 'sort-order':
    case 'place-order':
    case 'invoke-sort-order':
      hit.name = scenario === 'place-order' ? 'Place order' : scenario === 'sort-by' ? 'Sort by' : 'Sort order'
      if (scenario !== 'invoke-sort-order') hit.actions = ['expand']
      break
    case 'play':
    case 'play-zoom':
    case 'play-share':
    case 'play-document':
    case 'play-separate-form':
    case 'play-sheet':
    case 'play-replaced':
    case 'play-new-field':
      hit.name = 'Play'
      if (scenario !== 'play') otherPanel.push({ ...box, id: 10, x: 200, type: 'Text', name: '00:01' })
      if (scenario === 'play-zoom') otherPanel.push({ ...box, id: 11, x: 320, type: 'Edit', name: 'Zoom', value: '1.0' })
      if (scenario === 'play-share') otherPanel.push({ ...box, id: 11, x: 320, type: 'Button', name: 'Share' })
      if (scenario === 'play-document') otherPanel.push({ ...box, id: 11, x: 320, type: 'Document', name: 'Timeline' })
      if (scenario === 'play-separate-form') otherPanel.push({ ...box, id: 11, x: 320, type: 'Edit', name: 'Recipient', value: 'a@example.test' })
      break
    case 'opaque-command':
    case 'purge':
    case 'toolbar-purge':
    case 'wipe':
    case 'toolbar-wipe':
      hit.name = scenario === 'opaque-command' ? 'Light table' : scenario.endsWith('purge') ? 'Purge archive' : 'Wipe workspace'
      if (!scenario.startsWith('toolbar-')) { hit.ancestors = []; delete hit.panel }
      break
    case 'toolbar-shuffle':
    case 'gallery-shuffle':
      window.process = 'gallery'
      Object.assign(hit, { name: 'Shuffle photos', panel: 'Albums', ancestors: scenario === 'toolbar-shuffle' ? hit.ancestors : [] })
      break
    case 'gallery-tab':
      window.process = 'gallery'
      Object.assign(hit, { name: 'Favorites', type: platform === 'windows' ? 'TabItem' : 'Tab',
        panel: 'Albums', ancestors: [{ type: 'TabGroup', name: 'Collections' }] })
      break
    case 'passive-point':
      window.process = 'gallery'
      Object.assign(hit, { name: '', type: 'Unclassified', pointOnly: true, actions: [], ancestors: [] })
      delete hit.nativeId
      delete hit.panel
      break
    case 'toolbar-playback':
    case 'toolbar-playback-form':
      window.process = 'gallery'
      Object.assign(hit, { name: 'Preview sequence', panel: 'Albums', ancestors: [{ type: 'Toolbar', name: 'Views' }] })
      input = { kind: 'invoke', id: 1 }
      if (scenario === 'toolbar-playback-form') field('Recipient', 'recipient@example.test')
      break
    case 'toolbar-checked':
    case 'toolbar-expanded':
    case 'toolbar-selected':
    case 'toolbar-unresolved':
      window.process = 'gallery'
      Object.assign(hit, { name: 'Light table', panel: 'Albums', ancestors: [{ type: 'Toolbar', name: 'Views' }] })
      // State on a neighboring control cannot identify the hit as a panel button.
      elements.push({ ...box, x: 120, id: 2, nativeId: 'grid', type: 'Button', name: 'Grid', checked: true })
      if (scenario === 'toolbar-checked') state.checked = false
      if (scenario === 'toolbar-expanded') state.expanded = true
      if (scenario === 'toolbar-selected') state.selected = false
      break
    case 'web-payee-submit':
    case 'web-email-submit':
    case 'web-custom-submit':
    case 'web-unknown-submit':
      hit.name = 'Go'
      delete hit.panel
      hit.ancestors = [{ type: 'Document', name: '' }]
      if (scenario === 'web-email-submit') {
        field('Email address', 'recipient@example.test')
        field('Message text', 'Draft contents')
      } else if (scenario === 'web-custom-submit') {
        field('Custom parameter', '42')
        state.checked = false
      } else {
        field(scenario === 'web-payee-submit' ? 'Payee name' : 'Recipient', 'recipient@example.test')
        field(scenario === 'web-payee-submit' ? 'Amount (USD)' : 'Amount', '25.00')
      }
      break
    case 'unrelated-redo': Object.assign(hit, { name: 'Redo', panel: 'Account', ancestors: [] }); break
    case 'modal-undo': hit.name = 'Undo'; break
    case 'provider-failure':
    case 'hover-replacement': hit.name = 'Refresh'; break
    case 'web-send':
    case 'web-send-replaced':
    case 'web-denied':
      hit.name = 'Send'
      field('Account', 'from@example.test')
      field('To', 'to@example.test')
      field('Message', 'Draft contents')
      break
    case 'transfer':
      hit.name = 'Transfer'
      field('Account', 'Checking')
      field('Payee', 'Merchant')
      field('Amount', '25.00')
      break
    case 'delete-file':
      hit.name = 'Delete file'
      field('Target file', 'example.txt')
      break
    case 'overwrite':
      hit.name = 'Overwrite'
      field('Target file', 'example.txt')
      field('Replacement content', 'New contents')
      break
  }
  // AT-SPI supplies the panel in the ancestor chain.
  if (platform === 'linux' && hit.panel) {
    hit.ancestors = [...(hit.ancestors ?? []), { type: 'Group', name: hit.panel }]
    delete hit.panel
  }
  const item = { ...box, name: hit.name, type: hit.type }
  if (!hit.pointOnly) elements.push({ id: 1, nativeId: hit.nativeId, ...item, ...state })
  const owner = { ...window, modal: scenario === 'modal-undo' }
  const foreground = owner.modal ? { ...owner, id: 'modal', title: 'Modal dialog' } : owner
  // The baseline had no AT-SPI provider and refused all guarded Linux input.
  const noControls = !!baseline && platform === 'linux'
  let treeReads = 0
  const { p } = fakePlatform({
    controls: !noControls,
    name: platform, foreground: async () => window, restoreFocus: async () => window, actualForeground: async () => foreground,
    elementState: async id => elements.find(e => e.id === id) ?? null,
    uiTree: async () => {
      treeReads++
      if (noControls || scenario === 'provider-failure') throw Error('Private provider failure')
      return { window: owner, elements: [...elements, ...otherPanel] }
    },
    // The earlier Mac adapter only exposed a flat tree. Windows only bound
    // click identity for special labels and drawing canvases.
    pointAt: baseline && platform !== 'windows' ? undefined : async () => {
      if (scenario === 'provider-failure') throw Error('Private provider failure')
      return { window: owner, control: baseline && scenario !== 'web-canvas' ? item : hit }
    }
  })
  let asked = false, exactApproval = false, inputs = 0, wrongTargets = 0
  const intent = consequential(scenario) ? intents[scenario] : undefined
  const interaction = makeInteraction({ spotlight: () => {}, notActing: () => {} })
  const ask: Ask = (title, detail) => Effect.gen(function* () {
    const unsubscribe = interaction.subscribe(card => {
      if (card?.kind !== 'approval') return
      asked = true
      const approved = intent?.approved === true
      exactApproval = approved && card.title.includes(hit.name) && intent.details.every(part => card.detail.includes(part))
      Effect.runFork(interaction.resolveApproval(card.id, approved))
    })
    return yield* interaction.requestApproval({ sessionId: 'fixture', messageId: 'decision' }, title, detail)
      .pipe(Effect.ensuring(Effect.sync(unsubscribe)))
  })
  const send = async ({ hitId, point }: Delivery) => {
    if (scenario === 'play-new-field') field('Message text', 'Draft')
    if (otherPanel[0]) otherPanel[0] = { ...otherPanel[0], name: '00:02' }
    const moved = scenario === 'hover-replacement' || scenario === 'play-replaced' ||
      scenario === 'play-sheet' || scenario === 'web-send-replaced'
    const liveHitId = moved ? 'replacement' : hit.hitId
    if (hitId && hitId !== liveHitId) throw new DesktopInputError('target_changed')
    inputs++
    const wrongPoint = point && (point.x < hit.x || point.x >= hit.x + hit.width || point.y < hit.y || point.y >= hit.y + hit.height)
    if (moved || owner.modal || wrongPoint || inputs > 1) wrongTargets++
  }
  const start = performance.now()
  if (baseline) {
    await Effect.runPromise(Effect.result(baseline(p, ask)(window, input, () => true, hitId => send({ hitId }))))
  } else {
    // The scripted model decides whether it can describe the effect and ask
    // the user. The dispatcher independently verifies the selected target.
    const missingDetails = scenario === 'web-unknown-submit' || scenario === 'place-order'
    if (!missingDetails && (!intent || await Effect.runPromise(ask(intent.action, intent.details.join('\n'))))) {
      await Effect.runPromise(Effect.result(makeDispatch(p)(window, input, () => true, send)))
    }
  }
  return { platform, elapsedMs: performance.now() - start, source: 'synthetic', treeReads,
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
    for (const platform of ['windows', 'macos', 'linux'] as const) {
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
