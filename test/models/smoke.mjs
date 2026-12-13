// After bun run build: node test/models/smoke.mjs <playwright-core dir>
import { createServer } from 'node:http'
import { smoke } from '../smoke-kit.mjs'

const kit = smoke({ script: 'test/models/smoke.mjs', name: 'tomo-models', config: { auth: 'apiKey', titleModel: '', memoryModel: '' } })
const data = Array.from({ length: 36 }, (_, i) => ({ id: 'gpt-demo-' + i }))
data.push({ id: 'gpt-4o-transcribe' })
let offline = false
let sent
const server = createServer(async (req, res) => {
  if (req.headers.authorization !== 'Bearer test-key') return res.writeHead(401).end()
  if (req.url === '/v1/responses') {
    let body = ''
    for await (const chunk of req) body += chunk
    sent = JSON.parse(body)
    res.setHeader('Content-Type', 'text/event-stream')
    res.write('data: {"type":"response.output_text.delta","delta":"OK"}\n\n')
    return res.end('data: {"type":"response.completed","response":{"id":"test","status":"completed","output":[]}}\n\n')
  }
  if (offline || req.url !== '/v1/models') return res.writeHead(503).end()
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ data }))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
try {
  const { page } = await kit.launch({ OPENAI_API_KEY: 'test-key', OPENAI_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1' })
  page.setDefaultTimeout(8000)
  await page.waitForSelector('textarea')
  const model = page.locator('[data-model-picker] [aria-haspopup=listbox]')
  const effort = page.locator('[data-effort-picker] [aria-haspopup=listbox]')
  const primary = () => page.evaluate(async () => (await window.api.bots.list()).find((b) => b.isPrimary))
  const menu = page.getByRole('listbox')
  await model.click()
  await kit.until(async () => (await menu.getByRole('option').count()) === 36, 'shows all chat models from the endpoint')
  kit.ok(await menu.evaluate((el) => el.scrollHeight > el.clientHeight), 'long model lists scroll')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await kit.until(async () => (await primary()).model === 'gpt-demo-0', 'keyboard selection saves the exact id')
  data.push({ id: 'future-model', display_name: 'Future Model', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'xhigh' }] })
  await model.click()
  await menu.getByText('Future Model').click()
  await effort.click()
  kit.ok((await menu.getByRole('option').count()) === 2, 'uses the new model’s advertised efforts')
  await menu.getByText('Extra high', { exact: true }).click()
  await kit.until(async () => (await primary()).effort === 'xhigh', 'effort saves on the primary bot')
  await page.reload()
  await page.waitForSelector('textarea')
  await kit.until(async () => (await model.innerText()).includes('Future Model') && (await effort.innerText()).includes('Extra high'), 'selections survive reload')
  const input = page.locator('.composer textarea')
  await input.fill('Hello')
  await input.press('Enter')
  await kit.until(() => sent?.model === 'future-model' && sent.reasoning?.effort === 'xhigh', 'the actual Responses request uses the selected model and effort')
  offline = true
  await model.click()
  await menu.getByText(/Couldn’t refresh/).waitFor({ state: 'attached' })
  kit.ok((await menu.getByRole('option').count()) === 37, 'last successful choices survive an outage')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+,')
  const nav = page.locator('nav[aria-label="Settings sections"]')
  await nav.getByRole('button', { name: 'Bots', exact: true }).click()
  const bots = page.locator('#settings-bots')
  await kit.until(async () => (await bots.locator(model).innerText()).includes('Future Model') && (await bots.locator(effort).innerText()).includes('Extra high'), 'bot settings reflect both composer choices')
  await nav.getByRole('button', { name: 'Model', exact: true }).click()
  await page.locator('#settings-model').locator(model).click()
  kit.ok((await menu.getByRole('option').count()) === 38, 'small model uses the same list plus None')
  kit.ok(kit.errors.length === 0, 'no renderer errors')
} finally {
  server.close()
  await kit.app?.close()
}
