// Run one fresh primary chat → delegated worker → primary report trial.
// Only --live uses the signed-in ChatGPT plan. Quit Tomo before live runs.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { delegationResult } from '../test/browser/delegationResult'

const [, , mode, model, arm, output, workload = 'form'] = process.argv
if (!['--live', '--scripted'].includes(mode!) || !['terra', 'astra'].includes(model!) ||
    !['phase1', 'off', 'on'].includes(arm!) || !output || existsSync(output) ||
    !['form', 'import', 'dialog', 'move', 'animation', 'loading'].includes(workload))
  throw Error('Use --live|--scripted terra|astra phase1|off|on NEW_OUTPUT.jsonl [form|import|dialog|move|animation|loading]')

const dir = mkdtempSync(join(tmpdir(), 'tomo-delegation-'))
try {
  const plugins: Bun.BunPlugin[] = []
  const loaded = new Set<string>()
  if (arm === 'phase1') {
    const archive = join(dir, 'source.tar')
    execFileSync('git', ['archive', '--output', archive, '616d57704136ab3de76a553251af005bfabfb187', 'src'])
    execFileSync('tar', ['-xf', archive, '-C', dir])
    plugins.push({ name: 'phase1', setup(build) {
      build.onLoad({ filter: /[\\/]src[\\/](main|shared|preload)[\\/].*\.ts$/ }, ({ path }) => {
        const source = relative(process.cwd(), path).split(sep).join('/')
        if (!source.startsWith('src/')) return
        loaded.add(source)
        return { contents: readFileSync(join(dir, source), 'utf8'), loader: 'ts' }
      })
    } })
  }
  const bundle = async (entry: string, define?: Record<string, string>) => {
    const built = await Bun.build({
      entrypoints: [entry], target: 'node', format: 'cjs', external: ['electron'], plugins, define
    })
    if (!built.success) throw new AggregateError(built.logs)
    return built.outputs[0]!.text()
  }
  const preload = await bundle('src/preload/index.ts')
  const path = join(dir, 'trial.cjs')
  await Bun.write(path, await bundle('test/browser/delegation.ts', { PRELOAD: JSON.stringify(preload) }))
  if (arm === 'phase1') {
    for (const file of ['preload/index', 'main/ipc', 'main/agent/driver', 'main/agent/runtime/query',
      'main/services/Browser', 'main/services/Chat', 'main/services/Team', 'main/services/Jobs'])
      if (!loaded.has('src/' + file + '.ts')) throw Error('Missing Phase 1 source for ' + file)
  }
  const child = spawn(require('electron'), [path, mode!.slice(2), model!, arm!, workload], { stdio: ['ignore', 'pipe', 'inherit'] })
  const done = new Promise(resolve => child.once('close', resolve))
  let saved = false
  for await (const line of createInterface({ input: child.stdout })) {
    if (!line.startsWith('trial ')) continue
    const row = delegationResult.parse(JSON.parse(line.slice(6)))
    writeFileSync(output, JSON.stringify(row) + '\n', { flag: 'wx', mode: 0o600 })
    saved = true
    console.log(mode, model, arm, workload, row.status, row.review.success, row.calls, Math.round(row.totalMs))
  }
  if (await done !== 0 || !saved) throw Error('Incomplete benchmark. Keep any recorded attempts.')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
