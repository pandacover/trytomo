// bun run build && node test/groups/features.mjs <playwright-core dir> [outDir]
import { smoke } from '../smoke-kit.mjs'

const kit = smoke({
  script: 'test/groups/features.mjs', name: 'tomo-group-features', query: 'test/groups/features-query.ts',
  computer: 'test/computer/e2e-platform.ts', config: { memoryModel: 'gpt-6-luna', titleModel: '' }
})
const { ok, capture, errors, until } = kit
const { app, page } = await kit.launch()
page.setDefaultTimeout(7000)
const el = (name) => page.locator('[data-' + name + ']')
const tab = (name) => el('group-section=' + name).click()
const send = async (text) => {
  const composer = page.locator('.composer textarea')
  await composer.fill(text)
  await composer.press('Enter')
}
try {
  await page.locator('.composer textarea').waitFor({ timeout: 15000 })
  const id = await page.evaluate(async () => {
    const api = window.api
    await api.memory.add('Prefers plain language.')
    const bots = await api.bots.create({ name: 'Editor', avatar: 'tint:red', modules: ['computer'] })
    const view = await api.groups.create({ title: 'Review team', leadId: bots[0].id, memberIds: bots.map((b) => b.id),
      mode: 'roundtable', maxReplies: 6, maxCost: null, timeoutSeconds: 120 })
    return view.session.id
  })
  await page.reload()
  await el('roster-group').first().click()
  await el('group-edit').click()
  await el('group-role=Editor').fill('Review the copy')
  await el('group-save').click()
  await el('group-panel').click()
  await el('group-details').getByText('Review the copy').waitFor()
  await tab('memory')
  await el('group-note').fill('A warm palette')
  await el('group-note-save').click()
  await el('group-note-edit').click()
  await el('group-note').fill('A cooler palette')
  await el('group-note-save').click()
  await el('group-note-history').click()
  await el('group-note-restore').first().click()
  await el('group-note-history').click()
  await el('group-share').click()
  await el('group-fact').check()
  await el('group-share-save').click()
  await el('group-suggestions').click()
  const memory = () => page.evaluate((id) => window.api.groups.memory(id), id)
  await until(async () => {
    const m = await memory()
    return m.notes[0]?.body === 'A warm palette' && m.sharedFactIds.length === 1 && m.suggestionsEnabled
  }, 'role, note revision, shared fact and opt-in saved')
  await send('The launch page should use large headings. Review the layout.')
  await el('group-accept').waitFor()
  ok((await memory()).notes.length === 1, 'suggestions stay out of saved memory until reviewed')
  await capture('memory')
  await el('group-accept').click()
  await until(async () => (await memory()).notes.length === 2, 'approved suggestion saved')
  await tab('skills')
  await el('group-learn').click()
  await el('skill-save').click()
  await el('group-use').click()
  await el('group-skill-chip').waitFor()
  await send('How does that work?')
  await until(async () => (await page.getByText('Read the introduction before the links.', { exact: true }).count()) === 2, 'both members used the selected workflow')
  await el('group-skill-update').click()
  ok((await el('skill-steps').inputValue()).includes('contrast again'), 'a correction produces an updated draft')
  await el('skill-save').click()
  await el('skill-review').waitFor({ state: 'hidden' })
  await capture('skills')
  const saved = await page.evaluate(() => window.api.skills.list())
  ok(saved.length === 1 && saved[0].groupId === id && saved[0].uses === 1, 'updating a group workflow preserves its identity and usage')
  await tab('activity')
  await page.locator('[data-add-menu] > button').click()
  await el('group-operator=Editor').click()
  await el('group-computer-mode=teach').click()
  await page.keyboard.press('Escape')
  await el('group-computer').waitFor()
  await send('Guide me through the display settings.')
  const wait = page.locator('[data-computer-wait="teach"]:not([inert])')
  await wait.waitFor()
  await el('group-review').waitFor()
  await until(async () => await page.locator('[data-roster-bot=Editor][data-presence=waiting]').isVisible() &&
    (await el('group-details').innerText()).includes('1 turn ·'), 'the operator is waiting and the first reply is counted')
  await capture('lesson')
  await wait.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByText('Finished the lesson.', { exact: true }).waitFor()
  ok(!await el('group-computer').isVisible(), 'computer access ends after the message')
  await page.locator('[data-add-menu] > button').click()
  await el('add=record').click()
  await send('Review the footer labels.')
  await el('recording-save').click()
  await el('skill-review').waitFor()
  ok((await el('skill-bot').innerText()).includes('Review team'), 'manual recording defaults to this group')
  await page.keyboard.press('Escape')
  ok(!errors.length, 'no renderer errors ' + errors.join(' | '))
} catch (e) {
  console.error(errors, kit.log.slice(-5))
  await capture('failure')
  throw e
} finally {
  await app.close()
}
