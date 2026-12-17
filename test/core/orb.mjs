// bun run build && node test/core/orb.mjs <playwright-core dir>
// Use both real renderers and main IPC, but no external model, capture or native input.
import { smoke } from '../smoke-kit.mjs'

const fixture = 'test/core/orb-fixture.ts'
const kit = smoke({ script: 'test/core/orb.mjs', name: 'tomo-core-orb', query: fixture, computer: fixture })
const { ok, until } = kit
const { app } = await kit.launch({ TOMO_CORE_PHASE1: '1', CHAT_V2_LINUX_OVERLAY: '1' })
const windowFor = part => app.windows().find(w => w.url().includes(part))
try {
  const mainWindow = () => app.windows().find(w => w.url().includes('index.html') && !w.url().includes('coreOrb=1'))
  await until(() => windowFor('coreOrb=1') && mainWindow(), 'orb launched alongside the companion')
  const orb = windowFor('coreOrb=1')
  const companion = mainWindow()
  orb.on('pageerror', e => kit.errors.push(String(e)))
  orb.setDefaultTimeout(8000)
  const button = name => orb.getByRole('button', { name, exact: typeof name === 'string' })
  const open = () => button(/Click to type/).click()
  const send = async text => {
    const draft = orb.getByRole('textbox', { name: 'Message Tomo' })
    await draft.fill(text)
    await draft.press('Enter')
  }
  const read = () => orb.evaluate(async () => (await window.api.core.snapshot()).runs)
  const run = async kind => (await read()).find(r => r.kind === kind)
  await companion.evaluate(async () => {
    const bot = (await window.api.bots.list()).find(b => b.isPrimary)
    await window.api.bots.update(bot.id, { modules: ['computer'] })
  })
  await open()
  await button('Background').click()
  await send('Draft a report from the supplied figures.')
  await until(async () => (await run('background'))?.answer.includes('Drafting.'), 'report starts')
  await open()
  await button('Point').click()
  await until(() => windowFor('computer-overlay.html'), 'Point opens')
  const overlay = windowFor('computer-overlay.html')
  await overlay.locator('[data-point]').waitFor({ timeout: 5000 })
  await overlay.mouse.click(230, 200)
  await orb.getByText('Screen target attached').waitFor()
  await send('Fill City with Paris, then fill Notes.')
  await until(async () => (await run('desktop'))?.answer.includes('Paris verified.'), 'direct edit verified')
  const first = await run('desktop')
  await open()
  await button('Chat').click()
  await send('What is the capital of Portugal?')
  await orb.getByText('Lisbon.', { exact: true }).waitFor()
  const report = await run('background')
  ok(report.status === 'running' && report.answer.includes('Reviewed.'), 'background work advanced during the edit')
  await button(/^Correct Fill City/).click()
  await send('Use Lyon instead.')
  await until(async () => (await run('desktop'))?.answer.includes('Lyon verified.'), 'correction verified')
  const corrected = await run('desktop')
  ok(first.sessionId === corrected.sessionId && corrected.revision === first.revision + 1, 'correction targets the original edit')
  const request = orb.getByRole('alertdialog', { name: 'Overwrite shared Notes?' })
  await request.waitFor()
  const privateRequest = await companion.evaluate(async () =>
    (await window.api.computer.waiting()) === null && (await window.api.computer.snapshot()).waiting === null)
  ok(privateRequest && await companion.getByText('Overwrite shared Notes?').count() === 0, 'approval visible only to the orb')
  await button(/^Stop Do it/).click()
  await until(async () => (await run('desktop')).status === 'stopped', 'Stop ends the edit')
  await request.waitFor({ state: 'detached' })
  ok(await orb.evaluate(async () => await window.api.computer.waiting() === null), 'Stop cleared the pending approval')
  await until(async () => (await run('background')).status === 'complete', 'report survives Stop')
  const runs = await read()
  ok(runs.length === 3 && runs.find(r => r.sessionId === report.sessionId)?.answer.replace(/\s+/g, ' ') === 'Drafting. Reviewed. Report ready.',
    'one report, one chat, one desktop session')
  ok(kit.log.filter(line => line.startsWith('[orb-edit]')).join('|') === '[orb-edit] City Paris|[orb-edit] City Lyon',
    'only City changed, exactly twice')
  ok(!kit.errors.length, 'no renderer errors: ' + kit.errors.join(', '))
} catch (e) {
  const orb = windowFor('coreOrb=1')
  if (orb) console.error(await orb.locator('body').innerText(), await orb.evaluate(() => window.api.core.snapshot()))
  throw e
} finally {
  await app.close()
}
