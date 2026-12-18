import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { QueryDiagnostic } from '../agent/runtime'
import { expectation, unknownVerification, verification, type Action, type Expectation, type Verification } from './desktop'
import type { Permissions } from './tools'

export const diagnosticsRoot = () =>
  join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'tomo-computer', 'runs')

type RunEvent = QueryDiagnostic
  | { event: 'run.start'; instruction: string; model: string; permissions: Permissions; desktop: string }
  | { event: 'desktop.ready' | 'desktop.close' }
  | { event: 'desktop.wait'; callId: string; actionIndex: number; kind: Action['kind']; durationMs: number; outcome: 'returned' | 'failed' }
  | { event: 'desktop.verify'; callId: string; actionIndex: number; expected: string[]; result: Verification; durationMs: number }
  | { event: 'run.stop'; reason: string }
  | { event: 'run.end'; outcome: 'returned' | 'failed' | 'stopped' | 'takeover' | 'timeout' | 'revised' | 'paused' | 'waiting'; error?: string }

export const message = (error: unknown) => error instanceof Error ? error.message : String(error)

// API errors can quote a rejected key. Never serialize transport objects or headers.
const redact = (text: string) => text
  .replace(/"token":"[0-9a-f]{24}"/g, '"token":"[hidden]"')
  .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer [hidden]')
  .replace(/\bsk-[\w*-]{8,}/g, '[key hidden]')

export async function createDiagnostics(desktop: string, root = diagnosticsRoot()) {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(root, new Date().toISOString().replace(/:/g, '-') + '-'))
  const file = join(directory, 'events.jsonl')
  const started = performance.now()
  let pending = Promise.resolve()
  let warned = false
  let frame = 0
  let turn = 0
  let request = 0
  let requestedAt = 0
  let lastEvent: RunEvent['event'] | undefined
  let lastAt = 0
  const tools = new Map<string, number>()

  // Preserve order without making desktop dispatch or Stop wait for disk I/O.
  const enqueue = (write: () => Promise<void>) => {
    pending = pending.then(write).catch(() => {
      if (!warned) console.warn('Some diagnostics could not be saved. The run will continue.')
      warned = true
    })
  }

  function record(event: RunEvent) {
    const elapsedMs = Math.round(performance.now() - started)
    let durationMs: number | undefined
    let entry: object = event
    if (event.event === 'run.stop') entry = { ...event, lastEvent, sinceLastEventMs: elapsedMs - lastAt }
    lastAt = elapsedMs
    lastEvent = event.event
    if (event.event === 'model.start') {
      turn = event.turn
      requestedAt = elapsedMs
    }
    if (event.event === 'model.request') {
      request++
      requestedAt = elapsedMs
    }
    if (event.event === 'model.stream' || event.event === 'model.response' || event.event === 'model.retry' || event.event === 'model.error')
      durationMs = elapsedMs - requestedAt
    if (event.event === 'tool.start') tools.set(event.callId, elapsedMs)
    if (event.event === 'tool.result') {
      const start = tools.get(event.callId)
      if (start !== undefined) durationMs = elapsedMs - start
      tools.delete(event.callId)
      const content = typeof event.content === 'string' ? event.content : event.content.map(block => {
        if (block.type === 'text') return block.text
        if (block.type !== 'image') return '[document omitted]'
        const { data, media_type } = block.source
        const name = String(++frame).padStart(3, '0') + (media_type === 'image/png' ? '.png' : '.jpg')
        enqueue(() => writeFile(join(directory, name), data, { encoding: 'base64', mode: 0o600, flag: 'wx' }))
        return { screenshot: name }
      })
      entry = { ...event, content }
    }
    const line = JSON.stringify({
      at: new Date().toISOString(), elapsedMs, turn, request: event.event === 'model.start' ? undefined : request, durationMs, ...entry
    }, (_, v) => typeof v === 'string' ? redact(v) : v)
    enqueue(() => appendFile(file, line + '\n', { mode: 0o600 }))
  }

  function recordVerification(callId: string, actionIndex: number, check: Expectation | undefined, raw: Verification, durationMs: number) {
    const expected = expectation.keyof().options.filter(key => check?.[key] !== undefined)
    const parsed = verification.safeParse(raw)
    record({
      event: 'desktop.verify', callId, actionIndex, expected, durationMs,
      result: parsed.success ? parsed.data : unknownVerification()
    })
  }

  return { directory, desktop, record, recordVerification, flush: () => pending }
}

export type Diagnostics = Awaited<ReturnType<typeof createDiagnostics>>
