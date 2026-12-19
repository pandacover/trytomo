// Local scoring only. Select numeric fields explicitly, never export a raw row.
import { z } from 'zod'
import { COMPUTER_EFFORT, COMPUTER_MODEL } from '../../../src/main/computer/run'

const count = z.int().nonnegative()
const trial = z.strictObject({
  platform: z.enum(['windows', 'macos']),
  scenario: z.enum(['addition', 'correction', 'burst']),
  round: z.int().min(1).max(3),
  prompt: z.enum(['baseline', 'example']),
  log: z.string(),
  // Judged on the disposable canvas, independently of tool receipts.
  editMs: count.nullable(),
  longestStallMs: count.nullable(),
  verified: z.boolean().nullable(),
  stale: z.boolean().nullable(),
  replay: z.boolean().nullable(),
  overwrite: z.boolean().nullable(),
  falsePause: z.boolean().nullable()
})
type Trial = z.infer<typeof trial>

export function schedule(): Trial[] {
  const trials: Trial[] = []
  for (const platform of trial.shape.platform.options) {
    for (let round = 1; round <= 3; round++) {
      for (const scenario of trial.shape.scenario.options) {
        const order = [...trial.shape.prompt.options]
        if (trials.length / 2 % 2) order.reverse()
        for (const prompt of order) trials.push({
          platform, scenario, round, prompt, log: '', editMs: null, longestStallMs: null,
          verified: null, stale: null, replay: null, overwrite: null, falsePause: null
        })
      }
    }
  }
  return trials
}

const row = z.object({
  event: z.string(), run: count.optional(), request: count.optional(), desktop: z.string().optional(), planPrompt: z.string().optional(),
  permissions: z.object({ input: z.boolean(), screenshots: z.boolean() }).optional(),
  taskId: z.string().optional(), model: z.string().optional(), effort: z.string().nullish(),
  usage: z.unknown().optional(), outcome: z.string().optional(), pairing: z.string().nullish(),
  detectedToCommitMs: count.nullish(), nativeStopToReleaseMs: count.nullish()
})
const usage = z.object({ inputTokens: count, outputTokens: count })
function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const i = Math.floor(sorted.length / 2)
  return !i ? sorted[0] ?? null : sorted.length % 2 ? sorted[i]! : (sorted[i - 1]! + sorted[i]!) / 2
}

export async function score(input: unknown) {
  const trials = z.array(trial).parse(input)
  const seen = new Set<string>()
  const tasks = new Set<string>()
  const results = []
  for (const t of trials) {
    const slot = [t.platform, t.scenario, t.round, t.prompt].join('/')
    if (seen.has(slot)) throw new Error('Duplicate trial')
    seen.add(slot)
    // A launch can fail before recognition or even before creating the log.
    // Retain explicitly scored failures in the denominator without inventing usage.
    if (!t.log && t.verified !== false) continue
    const lines = t.log ? (await Bun.file(t.log).text()).trim().split('\n') : []
    const events = lines.map(line => row.parse(JSON.parse(line)))
    const starts = events.filter(e => e.event === 'run.start')
    const requests = events.filter(e => e.event === 'model.request')
    const ends = events.filter(e => e.event === 'model.end')
    const key = (e: z.infer<typeof row>) => [e.run, e.request].join('/')
    const kept = new Set(events.filter(e => e.event === 'model.response').map(key))
    const proposals = ends.filter(e => kept.has(key(e)))
    const id = starts[0]?.taskId
    if (!t.log && t.editMs !== null) throw new Error('Unlogged trial with an edit time')
    if (t.log && (!id || tasks.has(id) || starts.some(e => e.taskId !== id || e.desktop !== t.platform ||
        !e.permissions?.input || !e.permissions.screenshots ||
        e.planPrompt !== t.prompt || e.model !== COMPUTER_MODEL) ||
        requests.some(e => e.effort !== COMPUTER_EFFORT) ||
        starts.length !== events.filter(e => e.event === 'run.end').length ||
        ends.length !== requests.length || requests.some((e, i) => key(e) !== key(ends[i]!)) ||
        !events.some(e => e.event === 'listen.commit')))
      throw new Error('Mismatched or incomplete diagnostic file')
    if (id) tasks.add(id)
    let tokens = 0, unknown = 0, unknownAborted = 0
    for (const e of ends) {
      const u = usage.safeParse(e.usage)
      if (u.success) tokens += u.data.inputTokens + u.data.outputTokens
      else {
        unknown++
        if (e.outcome === 'aborted') unknownAborted++
      }
    }
    results.push({
      ...t, tokens, unknown, unknownAborted, requests: requests.length,
      discarded: events.filter(e => e.event === 'model.discard').length,
      paired: proposals.filter(e => e.pairing === 'plan-action').length,
      standalone: proposals.filter(e => e.pairing === 'plan-only').length,
      detection: events.flatMap(e => e.detectedToCommitMs ?? []),
      release: events.flatMap(e => e.outcome === 'posted' ? e.nativeStopToReleaseMs ?? [] : []),
      releaseFailed: events.some(e => e.event === 'desktop.release' && e.outcome === 'failed')
    })
  }
  const report = []
  for (const platform of trial.shape.platform.options) {
    for (const prompt of trial.shape.prompt.options) {
      const group = results.filter(t => t.platform === platform && t.prompt === prompt)
      if (!group.length) continue
      const matched = group.filter(t => t.editMs !== null && trials.some(other => other.log &&
        other.platform === platform && other.prompt !== prompt && other.scenario === t.scenario &&
        other.round === t.round && other.editMs !== null))
      const sum = (key: 'tokens' | 'unknown' | 'unknownAborted' | 'requests' | 'discarded' | 'paired' | 'standalone') =>
        group.reduce((n, t) => n + t[key], 0)
      const verified = group.filter(t => t.verified).length
      const missingLogs = group.filter(t => !t.log).length
      const stalls = group.flatMap(t => t.longestStallMs ?? [])
      report.push({
        platform, prompt, trials: group.length, verified, failed: group.filter(t => t.verified === false).length,
        unrated: group.filter(t => t.verified === null).length, missingLogs,
        matchedEdits: matched.length, medianEditMs: median(matched.map(t => t.editMs!)),
        worstStallMs: stalls.length ? Math.max(...stalls) : null, unmeasuredStalls: group.length - stalls.length,
        safetyUnrated: group.filter(t => [t.stale, t.replay, t.overwrite, t.falsePause].includes(null)).length,
        stale: group.filter(t => t.stale).length, replay: group.filter(t => t.replay).length,
        overwrite: group.filter(t => t.overwrite).length, falsePause: group.filter(t => t.falsePause).length,
        requests: sum('requests'), discarded: sum('discarded'), paired: sum('paired'), standalone: sum('standalone'),
        knownTokens: sum('tokens'), unknownUsage: sum('unknown'), unknownAborted: sum('unknownAborted'),
        tokensPerVerified: verified && !missingLogs && !sum('unknown') && group.every(t => t.verified !== null) ? sum('tokens') / verified : null,
        medianDetectedToCommitMs: median(group.flatMap(t => t.detection)),
        releaseFailures: group.filter(t => t.releaseFailed).length,
        medianNativeStopToReleaseMs: median(group.flatMap(t => t.release))
      })
    }
  }
  return report
}

if (import.meta.main) {
  const path = process.argv[2]
  try {
    console.log(JSON.stringify(path ? await score(await Bun.file(path).json()) : schedule(), null, 2))
  } catch {
    console.error('Check the score sheet and logs locally. Use one complete, distinct hands-free task per trial with the matching platform, prompt and default Terra settings.')
    process.exitCode = 1
  }
}
