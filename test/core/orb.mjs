// bun run build && node test/core/orb.mjs <playwright-core dir>
// Use both real renderers and main IPC, but no external model, capture or native input.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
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
  const files = () => readdirSync(join(kit.data, 'attachments'))
  // Keep this run local to the disposable profile even on a desktop with a free shortcut.
  await app.evaluate(({ globalShortcut }) => { globalShortcut.register = () => false })
  const changeOrb = event => app.evaluate(({ BrowserWindow }, name) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('coreOrb=1'))
    if (name === 'close') win.destroy()
    else win.emit(name)
  }, event)
  const startDesktop = text => companion.evaluate(async text =>
    window.api.core.command({ version: 1, commandId: crypto.randomUUID(), kind: 'start', mode: 'desktop', text }), text)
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
  ok((await startDesktop('Wait for Stop')).status === 'denied', 'Point cannot hide the controls of a new desktop task')
  const attach = async () => {
    await overlay.locator('[data-point]').waitFor({ timeout: 5000 })
    await overlay.mouse.click(230, 200)
    await orb.getByText('Screen target attached').waitFor()
    ok(files().length === 2, 'Point saved one selected crop and note')
  }
  await attach()
  await button('Remove').click()
  await until(() => files().length === 0, 'Remove deletes the stored crop and note')
  await button('Point').click()
  await overlay.locator('[data-point]').waitFor()
  await overlay.reload()
  await button('Continue without Point').waitFor()
  ok(files().length === 0, 'reloading the Point overlay cancels the selection')
  await button('Point').click()
  await attach()
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('lock-screen') })
  await button('Continue without Point').waitFor()
  await until(() => files().length === 0, 'lock invalidates the pending selection')
  await button('Point').click()
  await attach()
  await send('Fill City with Paris, then fill Notes.')
  await until(async () => (await run('desktop'))?.answer.includes('Paris verified.'), 'direct edit verified')
  await orb.getByText(/Stop shortcut unavailable/).waitFor()
  const refused = await companion.evaluate(async () => {
    try { await window.api.computer.point(); return false } catch { return true }
  })
  ok(refused && await button(/^Stop Do it/).isVisible(), 'companion Point cannot hide the on-screen Stop')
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
  const waitId = await orb.evaluate(async () => (await window.api.computer.waiting()).id)
  const blocked = await companion.evaluate(async id => {
    try { await window.api.computer.approve(id, true); return false } catch { return true }
  }, waitId)
  ok(blocked && await request.isVisible() && waitId === await orb.evaluate(async () => (await window.api.computer.waiting())?.id),
    'the companion cannot approve even with the orb’s active wait ID')
  await button(/^Stop Do it/).click()
  await until(async () => (await run('desktop')).status === 'stopped', 'Stop ends the edit')
  await request.waitFor({ state: 'detached' })
  ok(await orb.evaluate(async () => await window.api.computer.waiting() === null), 'Stop cleared the pending approval')
  await until(async () => (await run('background')).status === 'complete', 'report survives Stop')
  const runs = await read()
  ok(runs.length === 3 && runs.find(r => r.sessionId === report.sessionId)?.answer.replace(/\s+/g, ' ') === 'Drafting. Reviewed. Report ready.',
    'one report, one chat, one desktop session')
  await until(() => files().length === 0, 'the selected mark survived corrections and was deleted on completion')
  const latest = async () => (await companion.evaluate(async () => (await window.api.core.snapshot()).runs)).at(-1)
  for (const loss of ['unresponsive', 'display', 'reload', 'close']) {
    const receipt = await startDesktop('Wait for Stop ' + loss)
    ok(receipt.status === 'accepted', 'new work accepted before ' + loss)
    await until(async () => (await latest())?.answer === 'Waiting.', 'desktop task started before ' + loss)
    if (loss === 'reload') await orb.reload()
    else if (loss === 'display') await app.evaluate(({ screen }) => { screen.emit('display-metrics-changed', {}, screen.getPrimaryDisplay(), ['bounds']) })
    else await changeOrb(loss)
    await until(async () => (await latest())?.status === 'stopped', loss + ' stops the desktop task')
    if (loss === 'unresponsive' || loss === 'close')
      ok((await startDesktop('Wait for Stop')).status === 'denied', 'desktop unavailable during ' + loss)
    if (loss === 'unresponsive') {
      await changeOrb('responsive')
      await until(() => orb.evaluate(() => window.api.core.retryRelease()), 'recovered controls acknowledged')
    }
    if (loss === 'reload') {
      await button(/Click to type/).waitFor()
      await until(() => orb.evaluate(() => window.api.core.retryRelease()), 'reloaded controls acknowledged')
    }
  }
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
