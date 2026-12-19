import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createComputerTask } from '../../../src/main/computer/run'

export type Arm = 'A' | 'B' | 'C'
type Factory = typeof createComputerTask
const factories = new Map<Arm, Promise<Factory>>()

export async function createArmTask(arm: Arm, instruction: string) {
  if (process.env.TOMO_WS_RECONNECT_IDLE === '1' || process.env.TOMO_PLAN_PROMPT === 'baseline')
    throw new Error('Unexpected launch overrides for council comparison.')
  if (!factories.has(arm)) factories.set(arm, arm === 'A' ? Promise.resolve(createComputerTask) : overlay(arm))
  const create = await factories.get(arm)!
  return create(instruction, { planning: true, planAction: arm !== 'C', planReply: arm !== 'C', strokeBatch: true })
}

// No monkey-patching, global loader hooks or product source edits. Only these
// dependencies enter the temporary module tree. All imports are static below
// the entry point. Delete it before returning a task, even on import failure.
async function overlay(arm: 'B' | 'C'): Promise<Factory> {
  const source = join(import.meta.dir, '../../../src/main')
  const dir = mkdtempSync(join(import.meta.dir, '.arms-' + arm + '-'))
  try {
    for (const folder of ['agent', 'agent/runtime', 'computer']) mkdirSync(join(dir, folder))
    const files = ['bounded.ts', 'errors.ts',
      ...['agent', 'agent/runtime'].flatMap(folder => readdirSync(join(source, folder))
        .filter(name => name.endsWith('.ts')).map(name => join(folder, name))),
      ...['run', 'desktop', 'diagnostics', 'fields', 'inputs', 'keys', 'paths', 'tools', 'validation']
        .map(name => 'computer/' + name + '.ts')]
    for (const file of files) copyFileSync(join(source, file), join(dir, file))
    const edit = (file: string, ...changes: [string | RegExp, string][]) => {
      const path = join(dir, file)
      let code = readFileSync(path, 'utf8')
      for (const [before, after] of changes) {
        const occurrences = typeof before === 'string' ? code.split(before).length - 1 : code.match(new RegExp(before, 'g'))?.length
        if (occurrences !== 1) throw new Error('Council overlay no longer matches ' + file + ' at ' + before)
        code = code.replace(before, () => after)
      }
      writeFileSync(path, code)
    }

    // The overlay can reference the production types without importing
    // any UI/account implementation.
    edit('computer/diagnostics.ts', ["from '../pill/controller'", "from '../../../../../src/main/pill/controller'"])
    edit('computer/run.ts', ["from './auth'", "from '../../../../../src/main/computer/auth'"])

    // Keep provider call IDs, names, paired results and image retention.
    // Do not demonstrate incomplete action objects or replay raw inputs.
    edit('agent/runtime/types.ts', ['workingPlan?(): string', 'workingPlan?(): string\n    takeEvidence?(): string'])
    edit('computer/run.ts',
      ['const updates = planned && {', `let recorded = planned?.task.snapshot.progress.length ?? 0
  const updates = planned && {
    takeEvidence() {
      const { progress } = planned.task.snapshot
      const recent = progress.slice(recorded)
      recorded = progress.length
      return recent.map(({ version, kind, outcome, evidence }) =>
        ['v' + version, kind, outcome, evidence].filter(Boolean).join(' ')).join(', ')
    },`])
    edit('agent/runtime/query.ts',
      [/const logged = toolLogInput\(name, input, !!o.steering\)\s+if \(logged !== input\) i.arguments = JSON.stringify\(logged\)/,
        "i.arguments = '{}'"],
      ['record(\'tools\', [r.item],', `const status = r.denied ? 'denied' : r.block.skipped ? 'skipped' : r.block.is_error ? 'error' : 'returned'
        const evidence = o.steering?.takeEvidence?.()
        const receipt = 'Tool ' + status + '. Arguments withheld.' + (evidence ? ' Executor recorded ' + evidence + '.' : '')
        const prior = r.item.output
        const output = typeof prior === 'string' ? receipt + '\\n' + prior : [{ type: 'input_text', text: receipt }, ...prior as Item[]]
        record('tools', [{ ...r.item, output }],`],
      ['a nonempty actions array. No inputs sent. If the plan is current and input is authorized', 'either actions or strokes. No inputs sent. If input is authorized'])
    edit('agent/plan.ts',
      ["import { computerBatch } from '../computer/inputs'", "import { simpleBatch } from '../../arms-contract'"],
      ['computerBatch(options.platform, options.strokeBatch)', 'simpleBatch(options.platform)'],
      ['with its complete actions array', 'with either actions or strokes'])
    edit('computer/tools.ts',
      ["import { randomBytes }", "import { simpleBatch, expand } from '../../arms-contract'\nimport { randomBytes }"],
      [/const strokeInstructions = `[^\x60]*`/, 'const strokeInstructions = `For drawing, send strokes instead of actions. Use one to four independent drags on one stable authorized canvas with the same tool already selected. Each drag is a list of at least two [x,y] points in the latest screenshot. Example computer arguments for two independent lines are {"strokes":[[[100,120],[160,120]],[[100,150],[160,150]]]}. The host checks focus in the same window between drags. This cannot verify the mark. Each stroke must make sense even if the previous one left no mark. If dependent or uncertain, draw one at a time. Repeat the first point to close an outline.`'],
      ['Use one computer call with an ordered actions array.', 'For one computer batch supply either strokes or an ordered actions array. Tool history omits arguments. Use the actual execution receipts and latest view.'],
      [/Only the first action can use coordinates[^\n]*\nEvery pointer_path[^\n]*\n\$\{strokeExample\}\nUse \[x,y\][^\n]*/, 'Only the first action can use coordinates.'],
      [/\$\{strokeBatch \? strokeInstructions : planning[^}]*\}/, '${strokeInstructions}'],
      ['If the plan is current and input is authorized', 'If input is authorized'],
      ['const batch = computerBatch(desktop.platform, strokeBatch)', 'const batch = computerBatch(desktop.platform, strokeBatch)\n  const contract = simpleBatch(desktop.platform)'],
      [`tool('computer', 'Execute one or more inputs in order. Include expect on each intermediate action. Returns a fresh screenshot.',
      batch.shape, ({ actions, independent_strokes }) => execute(actions, independent_strokes))`,
      `tool('computer', 'Send either actions with expect on intermediate inputs or independent strokes. Returns a fresh screenshot.',
      contract.shape, args => {
        const checked = batch.parse(expand(contract.parse(args)))
        return execute(checked.actions, checked.independent_strokes === true)
      })`],
      ['if (strokeBatch && input.independent_strokes === true)', `const proposal = contract.safeParse(input)
        if (!proposal.success) {
          const feedback = Object.hasOwn(input, 'actions') && !Object.hasOwn(input, 'strokes')
            ? schemaFeedback(input, proposal.error)
            : { category: 'schema' as const, message: 'Supply only actions or strokes. For strokes use one to four independent lists of at least two integer [x,y] points each.' }
          return { behavior: 'deny', message: rejection(toolUseID, feedback) }
        }
        input = expand(proposal.data)
        if (strokeBatch && input.independent_strokes === true)`])
    if (arm === 'C') {
      // Keep planning=true as the host's live steering/validation switch.
      // Remove only plan state, model tool and its pending-step requirement.
      // Every input still needs a running attempt and the exact revision
      // bound to the current observation, including after a refresh.
      edit('agent/task.ts',
        [/\.\.\.\(planning && \{ plan: [^\n]+/, ''],
        [/if \(!plan && attempt <= 1[^\n]+/, ''])
      edit('computer/run.ts',
        ['workingPlan: () => planned.task.workingPlan(),', ''],
        ["if (!planned.task.planReady) throw new Error('Call update_plan with a current pending step before sending input.')",
          "checkDecision()\n        if (planned.task.status !== 'running') throw new Error('No active attempt.')"],
        [/\.\.\.\(planned \? \[planTool\([^]*?\}\)\] : \[\]\), computer/, 'computer'],
        ["instructions: 'You are Tomo.'", "instructions: 'You are Tomo. Work from all confirmed instructions in order. Add compatible requests and revise only conflicting work. Resolve uncertain or partial effects before acting again. Preserve manual edits. Check dependencies and verify every requested outcome against fresh evidence before reporting success.'"])
      edit('agent/runtime/batch.ts',
        [/const plan = planning && calls\[0\][^]*?(?=const deadline = )/, 'const invalidOrder = planning && calls.length > 1\n  '],
        [/if \(invalidOrder && combined\)[^]*?(?=if \(independentRead)/, "if (invalidOrder) return 'No inputs sent. Send one tool call alone.'\n      "],
        ['if (call === plan) return', ''])
    }
    return (await import(join(dir, 'computer/run.ts'))).createComputerTask
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
