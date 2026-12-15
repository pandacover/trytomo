// After bun run build: node test/models/worker.mjs <playwright-core dir>
import { createServer } from 'node:http'
import { smoke } from '../smoke-kit.mjs'

const kit = smoke({
  script: 'test/models/worker.mjs', name: 'tomo-worker-model', computer: 'test/computer/e2e-platform.ts',
  config: { auth: 'apiKey', effort: 'high', defaultModel: 'test-sol', titleModel: '', memoryModel: '' }
})
const workers = []
let turn = 0
const server = createServer(async (req, res) => {
  if (req.url === '/v1/models') {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify({ data: [
      { id: 'test-sol', supported_reasoning_efforts: ['low', 'high'] },
      { id: 'test-astra', supported_reasoning_efforts: ['medium', 'max'] }
    ] }))
  }
  if (req.url !== '/v1/responses') return res.writeHead(404).end()
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw)
  const primary = body.instructions.includes('one continuous chat')
  if (!primary) workers.push(body)
  const step = primary ? ++turn : 0
  const tool = step === 1 ? ['ToolSearch', { query: 'select:mcp__team__start_job' }]
    : step === 2 ? ['mcp__team__start_job', { bot: 'yourself', task: 'Check calendar' }] : null
  res.setHeader('Content-Type', 'text/event-stream')
  const emit = (event) => res.write('data: ' + JSON.stringify(event) + '\n\n')
  const output = []
  if (tool) {
    const item = { type: 'function_call', id: 'fc_' + turn, call_id: 'call_' + turn, name: tool[0], arguments: JSON.stringify(tool[1]), status: 'completed' }
    output.push(item)
    emit({ type: 'response.output_item.done', output_index: 0, item })
  } else emit({ type: 'response.output_text.delta', delta: 'Done.' })
  emit({ type: 'response.completed', response: { id: 'test', status: 'completed', output } })
  res.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
try {
  const { page } = await kit.launch({ OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1' })
  page.setDefaultTimeout(8000)
  const input = page.locator('.composer textarea')
  await input.waitFor()
  await page.evaluate(() => window.api.bots.update('tomo', { modules: ['computer'] }))
  await page.locator('[data-model-picker] button').first().click()
  await page.locator('[data-effort-list]').getByText('High', { exact: true }).last().click()
  const primary = () => page.evaluate(async () => (await window.api.jobs.primary()).session)
  await kit.until(async () => (await primary()).effort === 'high', 'explicit composer choice saved even at the bot default')
  await page.locator('[data-model-picker] button').first().click()
  await page.getByText('Auto for jobs').click()
  await kit.until(async () => (await primary()).effort === null, 'primary Auto restored')
  const send = async (value) => { await input.fill(value); await input.press('Enter') }
  await send('Check calendar')
  await page.locator('[data-activity-source=job]').first().click()
  await page.locator('[data-job-details]').click()
  const shown = page.locator('[data-worker-request]')
  const matches = async (index) => {
    const sent = workers[index]
    return sent && (await shown.innerText()).toLowerCase().includes(sent.model + ' · ' + sent.reasoning.effort + ' effort')
  }
  await kit.until(() => matches(0), 'job details match the automatic worker request')
  await page.getByText(/Auto reduced High to Low/).waitFor()
  await page.getByLabel('Model for this job').selectOption('test-astra')
  await page.getByLabel('Reasoning effort').selectOption('max')
  const worker = () => page.evaluate(async () => (await window.api.sessions.list()).find((s) => s.kind === 'worker'))
  await kit.until(async () => (await worker()).effort === 'max', 'per-job settings saved')
  kit.ok(await matches(0), 'editing the next request preserves the previous one')
  await send('Check again')
  await kit.until(() => matches(1), 'job details update with the new request')
  kit.ok(workers[1].model === 'test-astra' && workers[1].reasoning.effort === 'max', 'both overrides reached the provider')
  await page.getByLabel('Reasoning effort').selectOption('')
  await page.getByLabel('Model for this job').selectOption('')
  await kit.until(async () => { const w = await worker(); return !w.model && !w.effort }, 'worker defaults restored')
  kit.ok(kit.errors.length === 0, 'no renderer errors')
} finally {
  server.close()
  await kit.app?.close()
}
