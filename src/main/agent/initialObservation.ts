import { decideMode } from '../computer/intent'
import type { ComputerTrace } from '../computer/trace'
import type { ToolModule } from './module'

export type InitialSource = 'browser' | 'computer'
export interface InitialProvider {
  source: InitialSource
  prepare: NonNullable<ToolModule['initialObservation']>
}

// Only the current user task may select a surface. A previous turn, a list of
// enabled modules or a forwarded attachment alone grants no such context.
function intent(task: string, selected?: InitialSource): InitialSource | undefined {
  const text = task.trim().replaceAll('’', "'")
  if (decideMode(text, 'do') === 'teach' ||
      /\b(?:new (?:browser )?(?:tab|window)|(?:do not|don't|never) (?:click|type|enter|press|select|scroll|draw|fill))\b/i.test(text) ||
      /\b(explain|example|translate|rewrite|how to|without (?:using|opening|looking|accessing)|(?:don't|do not|never|mustn't) (?:use|read|look|inspect|access|capture|view|check|open))\b/i.test(text)) return
  // Require a reference to an existing surface. Opening a new tab or merely
  // mentioning a keyboard key doesn't need the current page.
  const browser = /\b(?:the|my|this|that|current|active|open|selected) (?:browser(?: tab)?|webview|web ?page|web form|page|tab|website)\b/i.test(text)
  const desktop = /\b(?:(?:the|my|this|current|active) (?:desktop|screen)|(?:active|current|focused|open|foreground) (?:window|app|application|document))\b/i.test(text)
  if (browser && desktop) return
  if (selected) return browser && selected !== 'browser' || desktop && selected !== 'computer' ? undefined : selected
  if (browser === desktop || !/\b(click|type|enter|fill|select|draw|scroll|press|read|inspect|find|check|look|locate|change|edit|set|summarize|showing|visible|what(?:'s| is) on)\b/i.test(text)) return
  return browser ? 'browser' : 'computer'
}

export const initialSource = (task: string) => intent(task)

// The coordinator can classify intent in any language for an explicit Do it
// request. In Auto the user's own words must independently select that surface.
// A second, unrelated job on this same turn cannot inherit the first job's read.
export function delegatedSource(user: { content: string; requestedMode?: 'do' | 'teach' }, task: string, selected?: InitialSource) {
  if (user.requestedMode === 'teach' || !user.content.trim()) return
  const source = intent(user.content, user.requestedMode === 'do' ? selected : undefined)
  if (source && (!selected || selected === source) && intent(task, selected) === source) return source
}

// A one-use read. Preparation overlaps server and account startup. The source
// rechecks authority and identity after credentials are ready, just before send.
export function startObservation(provider: InitialProvider, parent: AbortSignal, trace?: ComputerTrace, budgetMs = 500) {
  const started = performance.now()
  const controller = new AbortController()
  const signal = AbortSignal.any([parent, controller.signal])
  let candidate: Awaited<ReturnType<InitialProvider['prepare']>> = null
  let used = false
  let finished = false
  let expired = false
  let captureMs: number | undefined
  const stopped = Promise.withResolvers<null>()
  const discard = () => {
    candidate?.discard?.()
    candidate = null
  }
  const stop = () => {
    stopped.resolve(null)
    discard()
  }
  const timer = setTimeout(() => { expired = true; controller.abort() }, budgetMs)
  signal.addEventListener('abort', stop, { once: true })
  const prepared = Promise.resolve().then(async () => {
    if (signal.aborted) return null
    candidate = await provider.prepare(signal)
    captureMs = performance.now() - started
    if (signal.aborted) discard()
  }).catch(() => null)
  const clear = () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
  return {
    async take() {
      if (used) return
      used = true
      let result: 'included' | 'stale' | 'unavailable' | 'timeout' = 'unavailable'
      try {
        await Promise.race([prepared, stopped.promise])
        const ready = candidate
        if (!ready || signal.aborted) return
        result = 'stale'
        const text = await Promise.race([ready.read(), stopped.promise])
        if (!text || signal.aborted) return
        result = 'included'
        candidate = null
        trace?.observation()
        return text
      } catch {
        return
      } finally {
        clear()
        finished = true
        if (expired) result = 'timeout'
        if (result !== 'included') discard()
        trace?.initial(provider.source, result, captureMs, performance.now() - started)
      }
    },
    close() {
      if (!finished) controller.abort()
      clear()
    }
  }
}
