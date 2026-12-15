import { expect, test } from 'bun:test'
import { Layer, ManagedRuntime } from 'effect'
import { Agent } from '../src/main/agent/driver'
import { query } from '../src/main/agent/runtime'
import { Chat } from '../src/main/services/Chat'
import { Team } from '../src/main/services/Team'
import { workerAdjustment, workerSummary } from '../src/renderer/src/lib/workerSettings'
import type { Effort } from '../src/shared/models'
import { fakeOverlay, fakePlatform } from './computer/fakes'
import { call, text } from './fakeResponses'
import { makeTestApp, useTempDirs } from './kit'
import { teamActions } from './teamKit'

const { tempDir, runtimes } = useTempDirs('tomo-worker-model-')
const primaryModel = 'gpt-6.2-sol'

// Real team tools and Responses serialization. Only the network and desktop are fake.
const setup = async (bot: 'yourself' | 'Scout', explicit: Effort | null, dir = tempDir()) => {
  const requests: Array<{ model: string; reasoning?: { effort: Effort }; prompt_cache_key: string }> = []
  let count = 0
  const app = makeTestApp({
    dir,
    computer: { platform: fakePlatform().p, overlay: fakeOverlay().port },
    script: async function* () { throw new Error('Expected the real runtime') },
    agent: {
      query,
      fetch: async (url, init) => {
        if (url.endsWith('/models')) return Response.json({ data: [
          { id: primaryModel, supported_reasoning_efforts: ['low', 'high'] },
          { id: 'scout-model', supported_reasoning_efforts: ['high', 'xhigh'] },
          { id: 'fixed', supported_reasoning_efforts: [] },
          { id: 'fast', supported_reasoning_efforts: ['none', 'medium'] }
        ] })
        const body = JSON.parse(String(init?.body))
        if (body.instructions.includes('one continuous chat')) {
          if (++count === 1) return call('ToolSearch', { query: 'select:mcp__team__start_job' })
          if (count === 2) return call('mcp__team__start_job', { bot, task: 'Open the calendar' })
          return text('Understood.')
        }
        requests.push(body)
        return text('Calendar open.')
      }
    }
  })
  const runtime = ManagedRuntime.make(Layer.mergeAll(app.jobs, app.team, app.providers))
  runtimes.push(runtime)
  const t = teamActions(runtime.runPromise, app.fake.calls)
  const agent = await runtime.runPromise(Agent)
  await agent.models({ kind: 'login' })
  const team = await runtime.runPromise(Team)
  const existing = await t.d((d) => d.listJobs()[0])
  if (!existing) {
    if (bot === 'Scout') await t.addBot({ name: bot, model: 'scout-model', effort: 'max', modules: ['computer'] })
    await t.d((d) => {
      d.updateBot('tomo', { modules: ['computer'], model: primaryModel, effort: 'high' })
      d.updateSession(d.primarySession().id, { effort: explicit })
    })
    await t.send('Open the calendar')
    await t.until(t.idle)
  } else count = 2
  const job = await t.d((d) => d.listJobs()[0]!)
  const detail = async () => (await runtime.runPromise(team.detail(job.id))).bots[0]!
  const threadId = (await detail()).threadId!
  const check = async (model: string, effort: Effort | null, label: string) => {
    const sent = requests.at(-1)!
    expect(sent.model).toBe(model)
    expect(sent.reasoning).toEqual(effort ? { effort } : undefined)
    const run = (await detail()).worker!.lastRun!
    expect(run.model).toBe(sent.model)
    expect(run.effort).toBe(sent.reasoning?.effort ?? null)
    expect(workerSummary(run)).toBe(label)
    return workerAdjustment(run)
  }
  return { ...t, detail, threadId, requests, runtime, check, agent, dir }
}

test('self-handoff copies a deliberate choice, resolves unsupported levels, and records the actual request', async () => {
  const t = await setup('yourself', 'max')
  expect((await t.detail()).worker).toMatchObject({ model: primaryModel, effort: 'max' })
  expect(await t.check(primaryModel, 'high', 'gpt-6.2-sol · High effort')).toContain('Max is unavailable')
  // A later model list or a change of bot defaults must not rewrite what was sent.
  t.agent.resetModels()
  await t.d((d) => d.updateBot('tomo', { model: 'fast', effort: 'medium' }))
  expect(await t.check(primaryModel, 'high', 'gpt-6.2-sol · High effort')).toContain('Max is unavailable')
})

test('automatic self-handoff explains the computer adjustment', async () => {
  const t = await setup('yourself', null)
  expect(await t.check(primaryModel, 'low', 'gpt-6.2-sol · Low effort')).toContain('Auto reduced High to Low')
})

test('a different bot uses its own settings, applies the computer cap before model support, and keeps overrides on restart', async () => {
  const t = await setup('Scout', 'low')
  const why = await t.check('scout-model', 'high', 'scout-model · High effort')
  expect(why).toContain('Auto reduced Max to Medium')
  expect(why).toContain('Medium is unavailable')
  const id = t.threadId
  const assistantId = await t.d((d) => {
    expect(d.getSession(id)).toMatchObject({ model: null, effort: null })
    d.updateSession(id, { model: 'fixed', effort: 'high' })
    const reply = d.activeLeaf(d.getSession(id)!)
    d.setStatus(reply, 'interrupted', null)
    return reply
  })
  await t.runtime.dispose()
  const next = await setup('Scout', 'low', t.dir)
  expect((await next.detail()).worker).toMatchObject({ model: 'fixed', effort: 'high', lastRun: { model: 'scout-model', effort: 'high' } })
  const chat = await next.runtime.runPromise(Chat)
  await next.runtime.runPromise(chat.continue({ sessionId: id, assistantId }))
  await next.until(next.idle)
  expect(await next.check('fixed', null, 'fixed · No effort parameter')).toContain('no selectable reasoning')
  expect(next.requests[0]!.prompt_cache_key).toBe(t.requests[0]!.prompt_cache_key)

  await next.d((d) => d.updateSession(id, { model: 'fast', effort: 'none' }))
  await next.runtime.runPromise(chat.queue({ sessionId: id, text: 'Check again', from: 'tomo', post: { kind: 'message', to: null, state: null } }))
  await next.until(next.idle)
  expect(await next.check('fast', 'none', 'fast · Reasoning off')).toBe('')
  await next.d((d) => d.updateSession(id, { model: null, effort: null }))
  await next.runtime.runPromise(chat.queue({ sessionId: id, text: 'One more time', from: 'tomo', post: { kind: 'message', to: null, state: null } }))
  await next.until(next.idle)
  expect(await next.check('scout-model', 'high', 'scout-model · High effort')).toBe(why)
})
