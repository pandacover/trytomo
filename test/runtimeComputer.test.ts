import { afterEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { desktopBatch } from '../src/main/agent/runtime/batch'
import { replyHooks } from '../src/main/agent/driver'
import { createSdkMcpServer, sessionFile, tool, type Options } from '../src/main/agent/runtime'
import { calls, fakeApi, opts, run, text, toolResults } from './fakeResponses'
import { useTempDirs } from './kit'
import { disposeAll, harness } from './computer/fakes'

const { tempDir } = useTempDirs('tomo-batch-')
afterEach(disposeAll)

const desktop = (name: string, args: Record<string, unknown> = {}) => ({ name: 'mcp__computer__' + name, args })
const sharedApproval = (approved: boolean) => ({ name: 'mcp__approval__ask_approval', args: { approved } })
const browserPress = { name: 'mcp__browser__press', args: {} }
const key = (combo: string) => desktop('press_keys', { combo })
const response = (...steps: ReturnType<typeof desktop>[]) => calls(steps.map((step, i) => ({ ...step, id: 'call_' + i })), true)

const runBatch = async (plan: Response, options: Partial<Options> = {}, onApproval?: () => void) => {
  const executed: string[] = []
  const action = (name: string, details: Record<string, unknown> = {}) => {
    executed.push(name)
    return { content: [{ type: 'text' as const, text: name }], ...details }
  }
  const askApproval = () => tool('ask_approval', 'Ask', { approved: z.boolean() }, async ({ approved }) => {
    onApproval?.()
    return action(approved ? 'approved' : 'denied', { _meta: { 'tomo/replan': !approved } })
  })
  const computer = createSdkMcpServer({
    name: 'computer',
    preload: ['look_at_screen'],
    tools: [
      tool('look_at_screen', 'Look', {}, async () => action('look')),
      askApproval(),
      tool('wait', 'Wait', {}, async () => action('waited')),
      tool('press_keys', 'Press', { combo: z.string(), inspect: z.unknown().optional() }, async ({ combo }) =>
        action(combo, { isError: combo === 'error', _meta: { 'tomo/verified': combo === 'tab', 'tomo/replan': combo === 'pending' } })
      ),
      tool('click', 'Click', { x: z.number(), y: z.number() }, async () => action('clicked'))
    ]
  })
  const approval = createSdkMcpServer({ name: 'approval', tools: [askApproval()] })
  const browser = createSdkMcpServer({
    name: 'browser', tools: [tool('press', 'Press', {}, async () => action('browser press'))]
  })
  const api = fakeApi(plan, text('Review the result.'))
  const messages = await run('test', opts(api.fetch, { mcpServers: { computer, approval, browser }, ...options }))
  return { executed, requests: api.requests, results: toolResults(messages) }
}

describe('computer steps in one model response', () => {
  test('the first request includes preloaded observations and leaves other tools deferred', async () => {
    const { executed, requests } = await runBatch(response(desktop('look_at_screen')), { tools: ['ToolSearch'] })
    expect(requests[0]!.body.tools.map((t: { name: string }) => t.name)).toEqual(['ToolSearch', 'mcp__computer__look_at_screen'])
    expect(requests).toHaveLength(2)
    expect(executed).toEqual(['look'])
  })

  test('independent desktop reads can start together while approvals stay ordered', async () => {
    const started: string[] = []
    let ready!: () => void
    const both = new Promise<void>((resolve) => { ready = resolve })
    const enter = async (name: string) => {
      started.push(name)
      if (started.length === 2) ready()
      await both
      return []
    }
    const h = await harness({ windows: () => enter('windows'), search: () => enter('files') })
    const module = h.cu.module({
      sessionId: 's', messageId: 'm', signal: new AbortController().signal, step: async () => {}, attach: async () => {}
    }, { mode: h.mode })
    const api = fakeApi(response(desktop('list_windows'), desktop('find_files', { name: 'notes' })), text('Done'))
    try {
      const messages = await run('test', opts(api.fetch, {
        mcpServers: { computer: module.server },
        canUseTool: async (name, input, { signal }) => (await module.canUseTool!(name, input, signal))!
      }))
      expect(started).toEqual(['windows', 'files'])
      const results = toolResults(messages)
      expect(results.map((r) => r.tool_use_id)).toEqual(['call_0', 'call_1'])
      expect(results.every((r) => !r.is_error)).toBe(true)
    } finally {
      ready()
      await module.end?.()
    }
  }, 2000)

  test('approved and verified steps continue in order with one permission check each', async () => {
    const checked: string[] = []
    const { executed, requests } = await runBatch(response(desktop('ask_approval', { approved: true }), key('tab'), key('tab'), key('enter')), {
      canUseTool: async (_, input, { toolUseID }) => {
        checked.push(toolUseID)
        return { behavior: 'allow', updatedInput: input }
      }
    })
    expect(executed).toEqual(['approved', 'tab', 'tab', 'enter'])
    expect(checked).toEqual(['call_0', 'call_1', 'call_2', 'call_3'])
    expect(requests).toHaveLength(2)
  })

  test('denied approval records skipped calls without submitting them for execution or journaling as started', async () => {
    const dir = tempDir()
    const checked: string[] = []
    const { executed, requests, results } = await runBatch(response(desktop('ask_approval', { approved: false }), key('tab'), key('enter')), {
      sessionId: 'batch', sessionsDir: dir, persistSession: true,
      canUseTool: async (_, input, { toolUseID }) => {
        checked.push(toolUseID)
        return { behavior: 'allow', updatedInput: input }
      }
    })
    expect(executed).toEqual(['denied'])
    expect(checked).toEqual(['call_0'])
    expect(results.map((r) => r.skipped)).toEqual([undefined, true, true])
    const outputs = requests[1]!.body.input.filter((i: { type: string }) => i.type === 'function_call_output')
    expect(outputs).toHaveLength(3)
    expect(outputs[1].output).toContain('Skipped without running')
    const entries = readFileSync(sessionFile(dir, 'batch'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(entries.flatMap((e) => e.running ?? [])).toEqual(['call_0'])
    expect(entries.flatMap((e) => e.failed ?? [])).toEqual(['call_1', 'call_2'])
  })

  test('a shared approval allows verified desktop steps and a browser action in order', async () => {
    const { executed, requests } = await runBatch(response(sharedApproval(true), key('tab'), browserPress))
    expect(executed).toEqual(['approved', 'tab', 'browser press'])
    expect(requests).toHaveLength(2)
  })

  test('a denied shared approval skips both browser and desktop input', async () => {
    const { executed, results } = await runBatch(response(sharedApproval(false), browserPress, key('enter')))
    expect(executed).toEqual(['denied'])
    expect(results.map((r) => r.skipped)).toEqual([undefined, true, true])
  })

  test('stopping during a shared approval prevents queued input from reaching either tool', async () => {
    const abortController = new AbortController()
    const started: string[] = []
    await expect(runBatch(
      response(sharedApproval(true), browserPress, key('enter')),
      { abortController, onToolStart: (name) => { started.push(name) } },
      () => abortController.abort()
    )).rejects.toMatchObject({ name: 'AbortError' })
    expect(started).toEqual([sharedApproval(true).name])
  })

  test('a policy refusal, error or pending result prevents all subsequent input', async () => {
    const denied = await runBatch(response(key('tab'), key('enter')), { canUseTool: async () => ({ behavior: 'deny', message: 'No' }) })
    expect(denied.executed).toEqual([])
    expect(denied.results[1]!.skipped).toBe(true)
    for (const combo of ['error', 'pending']) {
      const { executed, results } = await runBatch(response(key(combo), key('tab'), key('enter')))
      expect(executed).toEqual([combo])
      expect(results.map((r) => r.skipped)).toEqual([undefined, true, true])
    }
  })

  test('a command outside computer use cannot release queued desktop input', () => {
    const command = { name: 'Bash', input: {}, call_id: 'a', def: undefined }
    const enter = { name: key('enter').name, input: { combo: 'enter' }, call_id: 'b', def: undefined }
    const batch = desktopBatch([command, enter])!
    batch.after(command, {})
    expect(batch.before(enter)).toContain('no verified outcome')
  })

  test('a fresh frame must reach the model before sending unverified keys', async () => {
    for (const first of ['look_at_screen', 'wait']) {
      const { results } = await runBatch(response(desktop(first), key('enter')))
      expect(results[1]!.skipped).toBe(true)
    }
  })

  test('observations after an unverified action do not release more input', async () => {
    const { executed, results } = await runBatch(response(key('right'), desktop('look_at_screen'), key('enter')))
    expect(executed).toEqual(['right', 'look'])
    expect(results[2]!.skipped).toBe(true)
  })

  test('a queued click cannot use a screenshot the model has not seen, even after local verification', async () => {
    for (const first of [key('tab'), desktop('look_at_screen'), desktop('wait'), desktop('ask_approval', { approved: true }), sharedApproval(true)]) {
      const inspect = { x: 3, y: 4, width: 12, height: 20 }
      for (const next of [desktop('click', { x: 3, y: 4 }), desktop('press_keys', { combo: 'enter', inspect })]) {
        const { executed, results } = await runBatch(response(first, next))
        expect(executed).toHaveLength(1)
        expect(results[1]!.skipped).toBe(true)
        expect(JSON.stringify(results[1]!.content)).toContain('pixels')
      }
    }
  })

  test('a worker correction reaches the model before the next queued action', async () => {
    const messages = ['Pause to choose another account.']
    const { executed, requests } = await runBatch(response(key('tab'), key('enter')), { hooks: replyHooks(null, () => messages.shift() ?? null) })
    expect(executed).toEqual(['tab'])
    expect(JSON.stringify(requests[1]!.body.input).match(/Pause to choose another account/g)).toHaveLength(1)
  })

  test('a correction arriving during a card blocks the approved action too', async () => {
    const messages: string[] = []
    const { executed, results, requests } = await runBatch(response(key('tab'), key('enter')), {
      canUseTool: async () => {
        messages.push('Use a different document.')
        return { behavior: 'allow' }
      },
      beforeDesktopAction: () => messages.shift() ?? null
    })
    expect(executed).toEqual([])
    expect(results.map((r) => r.skipped)).toEqual([true, true])
    expect(JSON.stringify(requests[1]!.body.input).match(/Use a different document/g)).toHaveLength(1)
  })
})

describe('adaptive computer reasoning', () => {
  const model = 'gpt-6.3-astra'
  for (const [combo, expected] of [['tab', 'low'], ['pending', 'high'], ['error', 'high'], ['left', 'medium']] as const) {
    test('uses the observed tool outcome for the next request after ' + combo, async () => {
      const { requests } = await runBatch(response(key(combo)), { model, effort: 'medium', adaptiveCeiling: 'high' })
      expect(requests.map(r => r.body.reasoning.effort)).toEqual(['medium', expected])
    })
  }
  test('keeps a manual level and respects the supported levels, preference and model', async () => {
    for (const options of [
      { model, effort: 'medium' },
      { model, effort: 'medium', adaptiveCeiling: 'high', supportedEfforts: ['medium', 'high'] },
      { model: 'gpt-6.2-sol', effort: 'medium', adaptiveCeiling: 'high' }
    ] satisfies Partial<Options>[]) {
      const { requests } = await runBatch(response(key('tab')), options)
      expect(requests.map(r => r.body.reasoning.effort)).toEqual(['medium', 'medium'])
    }
    const { requests } = await runBatch(response(key('error')), { model, effort: 'low', adaptiveCeiling: 'low' })
    expect(requests.map(r => r.body.reasoning.effort)).toEqual(['low', 'low'])
  })
})
