import { afterEach, expect, test } from 'bun:test'
import { Layer, ManagedRuntime } from 'effect'
import { query } from '../src/main/agent/runtime'
import { delegatedSource } from '../src/main/agent/initialObservation'
import { Browser } from '../src/main/services/Browser'
import { Jobs } from '../src/main/services/Jobs'
import { fakeOverlay, fakePlatform } from './computer/fakes'
import { call, text } from './fakeResponses'
import { makeTestApp, useTempDirs } from './kit'
import { teamActions } from './teamKit'

const { tempDir, runtimes } = useTempDirs('tomo-handoff-')
const previous = process.env.TOMO_CONTINUOUS_OBSERVATION
afterEach(() => {
  if (previous === undefined) delete process.env.TOMO_CONTINUOUS_OBSERVATION
  else process.env.TOMO_CONTINUOUS_OBSERVATION = previous
})
const request = 'Read the current browser tab.'
const canary = 'private-panel-canary'

test('a model classification cannot switch surfaces, override an exclusion or add a read to an unrelated Auto request', () => {
  expect(delegatedSource({ content: request }, request)).toBe('browser')
  expect(delegatedSource({ content: request }, 'What is 2 + 2?')).toBeUndefined()
  expect(delegatedSource({ content: request }, 'Check the active window.', 'computer')).toBeUndefined()
  expect(delegatedSource({ content: 'What is 2 + 2?' }, request, 'browser')).toBeUndefined()
  expect(delegatedSource({ content: request, requestedMode: 'teach' }, request, 'browser')).toBeUndefined()
  expect(delegatedSource({ content: 'Do not read this page.', requestedMode: 'do' }, request, 'browser')).toBeUndefined()
  expect(delegatedSource({ content: request }, 'Open a new browser tab.', 'browser')).toBeUndefined()
  expect(delegatedSource({ content: 'Revisa el documento.', requestedMode: 'do' }, 'Revísalo.', 'computer')).toBe('computer')
})

// Jobs.send -> primary -> start_job -> new worker -> Responses. The network
// and isolated DOM are scripted. Neither the primary nor a sibling sees a read.
for (const scenario of ['normal', 'disabled', 'blocked', 'source blocked', 'source revoked', 'teach', 'switched', 'classified', 'sibling'] as const)
  test('primary panel handoff through chat and delegation: ' + scenario, async () => {
    process.env.TOMO_CONTINUOUS_OBSERVATION = scenario === 'disabled' ? '0' : '1'
    const events: unknown[] = []
    const requests: string[] = []
    const primary: string[] = []
    let reads = 0
    let next = 0
    let switchPanel: () => Promise<void>
    let revoke: () => Promise<void>
    const browser = Browser.layer(event => events.push(event), () => ({
      getType: () => 'webview', isDestroyed: () => false, on() {}, once() {}, debugger: { on() {} },
      focus: () => events.push('focus'),
      executeJavaScriptInIsolatedWorld: async (_id: number, [{ code }]: [{ code: string }]) => {
        if (code.includes('delete globalThis') || code.includes('state.changes()')) return null
        reads++
        return { observation: 'a', url: 'https://example.test/', title: '', elements: '', text: canary, scroll: { y: 0, height: 500, viewport: 500 } }
      }
    }) as unknown as Electron.WebContents)
    const app = makeTestApp({
      dir: tempDir(), browser,
      computer: { platform: fakePlatform().p, overlay: fakeOverlay().port },
      script: async function* () { throw new Error('Expected the production runtime') },
      agent: {
        query, fetch: async (url, init) => {
          if (url.endsWith('/models')) return Response.json({ data: [] })
          const body = JSON.parse(String(init?.body))
          if (body.instructions.includes('one continuous chat')) {
            primary.push(JSON.stringify(body.input))
            if (++next === 1) return call('ToolSearch', { query: 'select:mcp__team__start_job' })
            if (next === 2) {
              if (scenario === 'switched') await switchPanel()
              if (scenario === 'source revoked') await revoke()
              return call('mcp__team__start_job', scenario === 'classified'
                ? { bot: 'Scout', task: 'Revisa la página.', current_surface: 'browser' }
                : { bot: 'Scout', task: request })
            }
            if (scenario === 'sibling' && next === 3)
              return call('mcp__team__start_job', { bot: 'yourself', task: request })
          } else requests.push(JSON.stringify(body.input))
          return text('Done.')
        }
      }
    })
    const runtime = ManagedRuntime.make(Layer.mergeAll(app.jobs, app.team, app.providers, browser))
    runtimes.push(runtime)
    const t = teamActions(runtime.runPromise, app.fake.calls)
    await t.addBot({ name: 'Scout', modules: ['browser'], rules: { 'browser.read': scenario === 'blocked' ? 'block' : 'allow' } })
    const session = await t.d(d => {
      d.updateBot('tomo', { modules: ['browser'], rules: { 'browser.read': scenario === 'source blocked' ? 'block' : 'allow' } })
      return d.primarySession().id
    })
    revoke = async () => { await t.d(d => d.updateBot('tomo', { rules: { 'browser.read': 'ask' } })) }
    const panel = await runtime.runPromise(Browser)
    await runtime.runPromise(panel.attach(1))
    await runtime.runPromise(panel.setPanelSession!(1, session))
    switchPanel = async () => {
      await runtime.runPromise(panel.setPanelSession!(1, 'elsewhere'))
      await runtime.runPromise(panel.setPanelSession!(1, session))
    }
    await runtime.runPromise(Jobs.use(j => j.send({
      text: scenario === 'classified' ? 'Lee la página.' : request, attachmentIds: [],
      requestedMode: scenario === 'teach' ? 'teach' : scenario === 'classified' ? 'do' : undefined
    })))
    await t.until(t.idle)
    expect(requests.length).toBe(scenario === 'sibling' ? 2 : 1)
    const included = ['normal', 'classified', 'sibling'].includes(scenario)
    expect(requests.filter(r => r.includes(canary))).toHaveLength(included ? 1 : 0)
    expect(primary.join('')).not.toContain(canary)
    expect(reads).toBe(included ? 2 : 0)
    expect(events).toEqual([])
    expect(JSON.stringify(app.events)).not.toContain(canary)
  })

for (const change of ['none', 'window', 'display', 'focus', 'source permission', 'worker permission'] as const)
  test('desktop delegation binds the window before coordinator inference: ' + change, async () => {
    process.env.TOMO_CONTINUOUS_OBSERVATION = '1'
    const requests: string[] = []
    const screen = { x: 0, y: 0, width: 800, height: 600 }
    let window = { id: 'app', process: 'editor', title: 'Document', screen }
    let front = window
    let probes = 0
    let controls = 0
    let messages = 0
    const { p, calls } = fakePlatform({
      foreground: async () => { probes++; return window },
      actualForeground: async () => front,
      uiTree: async () => {
        controls++
        return { window, elements: [{ id: 3, type: 'Button', name: canary, ...screen }] }
      }
    })
    const task = 'Inspect the active window.'
    const app = makeTestApp({
      dir: tempDir(), computer: { platform: p, overlay: fakeOverlay().port },
      script: async function* () { throw new Error('Expected the production runtime') },
      agent: {
        query, fetch: async (url, init) => {
          if (url.endsWith('/models')) return Response.json({ data: [] })
          const body = JSON.parse(String(init?.body))
          if (body.instructions.includes('one continuous chat')) {
            if (++messages === 1) return call('ToolSearch', { query: 'select:mcp__team__start_job' })
            if (messages === 2) {
              if (change === 'window') window = { ...window, id: 'other' }
              if (change === 'display') window = { ...window, screen: { ...screen, x: -800 } }
              if (change === 'focus') front = { ...front, id: 'other' }
              return call('mcp__team__start_job', { bot: 'Scout', task, current_surface: 'computer' })
            }
          } else requests.push(JSON.stringify(body.input))
          return text('Done.')
        }
      }
    })
    const runtime = ManagedRuntime.make(Layer.mergeAll(app.jobs, app.team, app.providers))
    runtimes.push(runtime)
    const t = teamActions(runtime.runPromise, app.fake.calls)
    await t.addBot({ name: 'Scout', modules: ['computer'], rules: { 'computer.look': change === 'worker permission' ? 'block' : 'allow' } })
    await t.d(d => d.updateBot('tomo', { modules: ['computer'], rules: { 'computer.look': change === 'source permission' ? 'block' : 'allow' } }))
    await t.send(task)
    await t.until(t.idle)
    expect(requests.length).toBe(1)
    expect(requests[0]!.includes(canary)).toBe(change === 'none')
    expect(controls).toBe(change === 'none' ? 2 : 0)
    if (change === 'source permission') expect(probes).toBe(0)
    expect(calls.filter(c => c !== 'remember')).toEqual([])
  })
