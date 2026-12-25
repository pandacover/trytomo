import { createReadStream } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { nativeCommand, nativeFailure } from './native-failure'

type Row = Record<string, any>
type Item = {
  ms: number
  category: 'run' | 'voice' | 'model' | 'screen' | 'input' | 'check'
  title: string
  detail?: string
  reset?: boolean
  image?: string
  before?: string
  size?: number[]
  bounds?: number[]
  paths?: number[][][]
}

const filename = (name: unknown) => typeof name === 'string' && /^\d+\.(png|jpg)$/.test(name) ? name : undefined
const words = (value: unknown) => typeof value === 'string' ? value.replaceAll('_', ' ') : ''
const duration = (ms: unknown) => typeof ms === 'number' ? Math.round(ms) + ' ms' : ''
const joinText = (...values: unknown[]) => values.filter(Boolean).join(' · ')

// Rebuilds can read incomplete or edited logs. Keep the same vocabulary as
// the native transport and never fall back to a helper's error message.
function nativeFailureItem(row: Row): Item {
  const item: Item = { ms: row.elapsedMs, category: 'check', title: 'Native failure' }
  const failure = nativeFailure.safeParse(row)
  if (!failure.success) return item
  const f = failure.data
  const command = nativeCommand.safeParse(row.command)
  const stroke = row.stroke === 'first' || row.stroke === 'next' || row.stroke === 'last' ? row.stroke + ' stroke' : ''
  if (f.stage !== 'command' || f.reason !== 'failed') item.title = joinText(item.title, words(f.stage), words(f.reason))
  item.detail = joinText(
    Number.isSafeInteger(row.request) && row.request > 0 && 'Request ' + row.request,
    row.resumed === true && 'Resumed',
    Number.isSafeInteger(row.proposalRequest) && row.proposalRequest > 0 && 'Proposed on request ' + row.proposalRequest,
    Number.isSafeInteger(row.actionIndex) && row.actionIndex > 0 && 'Action ' + row.actionIndex,
    command.success && (command.data === 'waitForUpdate' ? 'wait for update' : words(command.data)), stroke,
    f.activeMatchesFrame === true ? 'Original window active' : f.activeMatchesFrame === false ? 'Active window changed' : '',
    f.focusRoot && 'Focus root ' + f.focusRoot,
    f.baselineStage && 'Baseline ' + words(f.baselineStage), words(f.baselineDetail),
    f.recheckStage && 'Recheck ' + words(f.recheckStage), words(f.recheckDetail),
    f.pathIndex != null && 'Path ' + (f.pathIndex + 1),
    f.sampleIndex != null && 'Sample ' + (f.sampleIndex + 1),
    f.moves != null && 'Moves ' + f.moves, f.downs != null && 'Button downs ' + f.downs,
    f.completedPaths != null && 'Completed paths ' + f.completedPaths,
    f.release && 'Release ' + words(f.release)
  )
  return item
}

// Project just the evidence displayed in the replay. No arbitrary model output,
// tool payloads, error strings, file paths or raw JSON lines enter the page.
function project(row: Row): Item | undefined {
  const ms = row.elapsedMs
  const revision = row.version ? 'v' + row.version : ''
  const request = row.request ? 'Request ' + row.request : ''
  const time = duration(row.durationMs)
  const timing = (label: string, value: unknown) => typeof value === 'number' && label + ' ' + duration(value)
  const item = (category: Item['category'], title: string, detail?: string): Item => ({ ms, category, title, detail })
  switch (row.event) {
    case 'session.start': return item('run', 'Session started', joinText(row.desktop, row.input ? 'Input enabled' : 'Observation only'))
    case 'session.end': return item('run', 'Session ' + row.outcome)
    case 'run.start': return { ...item('run', 'Run ' + row.run, joinText(row.desktopMode, row.model, revision)), reset: true }
    case 'run.end': return item('run', 'Run ' + row.outcome)
    case 'run.stop': return item('run', 'Stopped', words(row.source))
    case 'task.pause': case 'task.resume': case 'task.stop': case 'task.takeover': case 'task.question':
      return item('run', 'Task ' + row.event.slice(5), joinText(revision, row.origin))
    case 'entry.error': return item('check', 'Entry error', words(row.stage))
    case 'listen.pause': return item('voice', 'Voice paused', words(row.origin))
    case 'listen.start': return item('voice', 'Listening', row.backend)
    case 'listen.end': return item('voice', 'Listening ended', words(row.reason))
    case 'listen.submit': case 'entry.submit':
      return item('voice', joinText(row.source === 'typed' ? 'Typed' : 'Spoken', row.kind, revision), row.text)
    case 'listen.detected': case 'voice.partial': case 'listen.commit': case 'voice.final':
      return item('voice', row.event === 'listen.detected' || row.event === 'voice.partial' ? 'Speech detected' :
        row.control ? 'Voice control' : 'Transcript finalized',
        row.onsetToEventMs != null ? duration(row.onsetToEventMs) + ' from estimated onset' : 'Onset unavailable')
    case 'app.launch': return item('input', 'Launch ' + row.outcome, joinText(row.phase, time))
    case 'model.request': return item('model', joinText(request, revision),
      joinText(row.model, row.revisionSource && 'Updated by ' + row.revisionSource, filename(row.latestObservation),
        timing('Auth', row.authMs), timing('Connect', row.connectMs), timing('Prewarm lead', row.prewarmLeadMs),
        timing('Prepare', row.prepareMs), timing('Serialize', row.serializeMs)))
    case 'decision.invalidate': return item('model', 'Decision invalidated', joinText(row.source, revision))
    case 'model.steer': return item('model', 'Steering ' + row.phase, revision)
    case 'model.discard': return item('model', 'Decision discarded', joinText(request, row.reason))
    case 'model.retry': return item('model', 'Retrying request')
    case 'model.end':
      if (row.outcome !== 'completed') return item('model', 'Request ' + row.outcome, joinText(request, time))
      return
    case 'model.response': return item('model', row.summary || 'Model response',
      joinText(request, time, revision, row.revisionSource === 'visual' ? 'Screen changed' :
        row.revisionSource === 'guidance' ? 'New guidance' : '', filename(row.latestObservation), row.incomplete && 'Incomplete'))
    case 'guidance.race': return item('model', 'Pending actions · ' + row.outcome,
      joinText(row.verdict && 'Luna chose ' + row.verdict, row.pending + ' pending', time))
    case 'computer.validation':
      if (row.status === 'rejected') return item('check', 'Proposal rejected', joinText(words(row.category), words(row.reason)))
      return
    case 'desktop.reference':
      return item('check', 'Pre-edit reference', joinText(filename(row.sourceScreenshot),
        Number.isSafeInteger(row.sourceVersion) && 'From v' + row.sourceVersion, revision))
    case 'visual.preflight':
      return item('check', row.outcome === 'refresh' ? 'Refreshing before input' : 'Retaining decision',
        ['tooltip', 'status', 'minor', 'unsettled'].includes(row.reason) ? row.reason : '')
    case 'desktop.edit': {
      const evidence = row.evidence
      const changed = (value: unknown, label: string) => Number.isSafeInteger(value) && value + ' ' + label
      const protectedAreas = Array.isArray(evidence?.preserve) && evidence.preserve.some((r: Row) => r?.changed > 0)
      return item('check', row.status === 'compared' ? 'Visual comparison' : 'Visual comparison unavailable',
        joinText(request, time, changed(evidence?.changed, 'pixels changed'),
          !evidence?.wholeView && changed(evidence?.outside, 'outside targets'), protectedAreas && 'Protected area changed'))
    }
    case 'desktop.click_check': return item('check', row.matches ? 'Click target matched' : 'Click withheld', time)
    case 'desktop.native_failure': return nativeFailureItem(row)
    case 'desktop.action': return item('input', joinText(words(row.kind), row.outcome), joinText(revision, words(row.evidence)))
    case 'desktop.verify': return item('check', 'Check ' + row.result?.outcome, joinText(words(row.result?.reason), time))
    case 'desktop.access_lost': return item('check', 'Desktop access lost')
    case 'tool.result':
      if (row.status !== 'ok') return item('check', 'Tool ' + row.status, time)
      return
    case 'desktop.pointer': {
      const paths = row.paths.map((path: Row) => path.points.map(({ x, y }: Row) => [x, y]))
      const first = paths[0]?.[0], last = paths.at(-1)?.at(-1)
      const location = first && first.join(', ') + (first === last ? '' : ' → ' + last.join(', '))
      return { ...item('input', joinText(row.resumed && 'Resumed', words(row.kind), 'dispatched'),
        joinText(location, row.button, row.direction, row.stroke, '#' + row.actionIndex)),
        image: filename(row.latestObservation), size: [row.width, row.height], paths }
    }
    case 'desktop.observe': {
      const change = row.visualChange
      const box = change?.bounds
      const delta = change?.status === 'compared' ? change.changedPercent + '% changed (sampled)'
        : change?.status === 'geometry' ? 'Dimensions changed' : change?.status === 'undecodable' ? 'Comparison unavailable' : ''
      return { ...item('screen', joinText('Screenshot', row.source), joinText(revision, filename(row.screenshot), delta)),
        image: filename(row.screenshot), before: filename(change?.previousScreenshot), size: [row.width, row.height],
        bounds: box && [box.x, box.y, box.width, box.height] }
    }
  }
}

export async function writeReplay(directory: string) {
  const timeline: Item[] = []
  const onsets = new Set<string>()
  let skipped = 0
  const stream = createReadStream(join(directory, 'events.jsonl'), 'utf8')
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      if (!Number.isFinite(row.elapsedMs)) { skipped++; continue }
      const item = project(row)
      if (Number.isFinite(row.acousticOnsetMs)) {
        const key = row.entryId != null ? 'entry-' + row.entryId : row.listenId + '-' + row.voiceTurn
        if (!onsets.has(key)) {
          onsets.add(key)
          timeline.push({ ms: row.acousticOnsetMs, category: 'voice', title: 'Estimated speech onset', detail: 'Microphone energy' })
        }
      }
      if (item) timeline.push(item)
    } catch { skipped++ } // A terminated host can leave an incomplete last line.
  }
  timeline.sort((a, b) => a.ms - b.ms)
  const template = await readFile(join(import.meta.dir, 'replay.html'), 'utf8')
  const json = JSON.stringify({ timeline, skipped }).replaceAll('<', '\\u003c')
  const path = join(directory, 'replay.html')
  const temporary = path + '.' + randomUUID()
  try {
    await writeFile(temporary, template.replaceAll('REPLAY_NONCE', randomUUID()).replace('<!--DATA-->', () => json), { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
  return path
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Usage: bun run replay <diagnostics-directory>')
  console.log(await writeReplay(resolve(process.argv[2]!)))
}
