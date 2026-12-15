// Production Electron smoke test. Seed a pre-bot database and use a scripted model.
// bun run build && node test/bots/smoke.mjs <playwright-core dir> [outDir]
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { smoke } from '../smoke-kit.mjs'

const kit = smoke({
  script: 'test/bots/smoke.mjs',
  name: 'tomo-bots-smoke',
  query: 'test/bots/smoke-query.ts',
  config: { titleModel: 'gpt-6-luna', memoryModel: '', systemPrompt: 'Old global instructions.', effort: 'high' }
})
const { data, errors, ok, sleep, until, capture } = kit
kit.bun('seeding', 'test/bots/seed-old-db.ts', join(data, 'chat.db'))

const ROLLOVER_GAP_MS = 15_000
const { app, page } = await kit.launch({ CHAT_V2_ROLLOVER_GAP_MS: String(ROLLOVER_GAP_MS), CHAT_V2_ROLLOVER_BUDGET: '100' })

const composer = page.locator('.composer textarea').first()
const send = async (text) => {
  await composer.fill(text)
  await composer.press('Enter')
}
const click = (selector) => page.locator(selector).first().evaluate((el) => el.click())
const replies = () => page.locator('[data-reply-scope]:not([data-post])')
const lastReply = () => replies().last()
const reportAligned = async () => {
  const report = page.locator('[data-post="report"]').last()
  const [card, body, reply, box] = await Promise.all([
    report.boundingBox(), report.locator('.prose-chat').boundingBox(),
    lastReply().locator('.prose-chat').first().boundingBox(), page.locator('.composer').boundingBox()
  ])
  return card.x === box.x && card.width === box.width && body.x === reply.x && body.width === reply.width
}
const dividers = () => page.locator('[data-topic]').count()
const wallpaper = () => page.locator('.workspace').evaluate((el) => {
  const { backgroundImage, backgroundColor, opacity } = getComputedStyle(el, '::before')
  return { image: backgroundImage, color: backgroundColor, opacity: Number(opacity) }
})
const centered = () => page.locator('.composer').evaluate((el) => {
  const box = el.getBoundingClientRect()
  return Math.abs(box.y + box.height / 2 - innerHeight / 2) < 2
})
const settings = async (name) => {
  await page.keyboard.press('Control+,')
  await page.locator('nav[aria-label="Settings sections"]').getByRole('button', { name, exact: true }).evaluate((el) => el.click())
}
const closeSettings = async () => {
  await page.keyboard.press('Escape')
  await page.locator('.settings-card').waitFor({ state: 'detached' })
}
page.setDefaultTimeout(6000)
try {
  await composer.waitFor({ timeout: 15000 })
  await page.locator('[data-primary-entry].on').waitFor()
  ok(await centered(), 'a new chat centers the composer')
  ok((await page.locator('[data-roster-bot]').count()) === 1 && !(await page.locator('[data-row^="chat:"], [data-bot-preview]').count()), 'only saved bots in the sidebar')
  for (const [menu, contents] of [['add-menu', '[data-tools-settings]'], ['model-picker', '[data-effort-list]']]) {
    const button = '.composer [data-' + menu + '] > button'
    await click(button)
    await page.locator(contents).waitFor()
    ok((await page.locator('.composer [data-column]').count()) === 2, menu + ' shows both columns')
    await click(button)
    await page.locator(contents).waitFor({ state: 'detached' })
  }
  await settings('Bots')
  ok((await page.locator('textarea[aria-label="Instructions"]').inputValue()) === 'Old global instructions.', 'original instructions survive migration')
  await click('[data-add-bot]')
  await page.locator('[data-bot-pick="New bot"]').waitFor()
  await page.locator('#bot-name').fill('Scout')
  await click('[data-tint="frog"]')
  await page.locator('[data-roster-bot="Scout"] [data-doodle="Frog"]').waitFor()
  await capture('profile')
  await closeSettings()
  await click('[data-roster-bot="Scout"]')
  await page.locator('[data-roster-bot="Scout"].on').waitFor()
  const empty = await wallpaper()
  ok(empty.opacity > 0 && empty.opacity < .5, 'the reading overlay is already visible in a new chat')
  await send('test direct chat')
  await until(async () => (await lastReply().innerText()).includes('That is all for now.'), 'direct reply finished')
  const populated = await wallpaper()
  ok(populated.image === empty.image && populated.opacity === empty.opacity, 'the first exchange keeps the same background and overlay')
  ok((await page.locator('[data-reply-author]').first().innerText()).includes('Scout'), 'the selected bot replied')
  await composer.fill('a private draft')
  await click('[data-primary-entry]')
  await until(async () => (await composer.inputValue()) === '' && await centered(), 'the primary chat stays separate')
  await click('aside .search')
  await page.getByPlaceholder('Search bots').fill('sco')
  await page.keyboard.press('Enter')
  await until(async () => (await composer.inputValue()) === 'a private draft', 'search restores the bot and its draft')
  await composer.fill('')
  await click('[data-new-topic]')
  await until(centered, 'new topic stays with Scout')
  await send('second topic')
  await until(async () => (await dividers()) === 1 && (await lastReply().innerText()).includes('That is all for now.'), 'direct chat has a topic boundary')
  await click('[data-primary-entry]')
  await until(centered, 'back with Tomo')
  await send('make a page about cats')
  await until(async () => (await lastReply().innerText()).includes('The cat page is ready.'), 'the delegated task reports back', 15000)
  const repeated = page.locator('[data-repeat-report]')
  await repeated.waitFor()
  ok(!(await repeated.evaluate((el) => el.open)), 'the report of the visible self-assigned reply starts collapsed')
  await click('[data-repeat-report] summary')
  await until(reportAligned, 'report text aligns with the reply and its edges match the composer')
  await click('[data-report-artifact]')
  await page.locator('[data-panel-tab="artifact:cats"]').waitFor()
  await capture('report')
  await until(reportAligned, 'report and composer stay aligned beside the artifact panel')
  await click('[data-panel-close="artifact:cats"]')
  await page.keyboard.press('Control+n')
  await until(centered, 'new primary topic')
  await send('What came before?')
  await until(async () => (await lastReply().innerText()).includes('This is a fresh start.'), 'new topic starts a fresh model session')
  // Tomo starting afresh by itself: once its chat is past the budget and the prompt cache has gone
  // cold, the next reply is a fresh session handed the summary and the last turns. Nothing shows.
  const shownCount = () => page.locator('.msg').count()
  let n = await replies().count()
  await send('Tell me about otters')
  await until(async () => (await replies().count()) === n + 1 && (await lastReply().innerText()).includes('That is all for now.'), 'after the dividers, Tomo answers')
  await send('What came before?')
  await until(async () => (await lastReply().innerText()).includes('I remember what came before.'), 'within the gap, Tomo carries on its session')
  const shown = await shownCount()
  n = await replies().count()
  await sleep(ROLLOVER_GAP_MS + 1500)
  await send('What came before?')
  await until(
    async () => (await replies().count()) === n + 1 && (await lastReply().innerText()).includes('This is a fresh start. I was handed the chat so far (summary: yes, last turns: yes).'),
    'after the gap, past the budget, the reply starts fresh with the summary and the last turns carried'
  )
  ok((await shownCount()) === shown + 2, 'nothing but the turn and its reply shows')
  ok((await dividers()) === 1, 'no divider for it')
  await sleep(400)
  await capture('5d-rollover')
  await page.reload()
  await composer.waitFor({ timeout: 15_000 })
  await until(async () => (await shownCount()) === shown + 2 && (await dividers()) === 1, 'nor after a reload')
  await settings('Appearance')
  await click('#settings-appearance [role="radio"]:nth-child(2)')
  await click('input[name=background][value=coast]')
  await click('#settings-appearance .sec-head button')
  await closeSettings()
  await page.reload()
  await composer.waitFor()
  ok((await wallpaper()).image.includes('coast-night'), 'scene and theme survive font reset and reload')
  await settings('Appearance')
  await click('input[name=background][value=custom-solid]')
  await page.getByLabel('Solid color hex code').fill('#114477')
  const solid = await wallpaper()
  ok(solid.image === 'none' && solid.color === 'rgb(17, 68, 119)', 'a solid color replaces all artwork')
  await click('input[name=background][value=custom-gradient]')
  await page.getByLabel('Start color hex code').fill('aa7733')
  await page.getByLabel('End color hex code').fill('#9933aa')
  await click('#settings-appearance .sec-head button')
  await closeSettings()
  await page.reload()
  await composer.waitFor()
  const gradient = await wallpaper()
  ok(gradient.image === 'linear-gradient(135deg, rgb(170, 119, 51), rgb(153, 51, 170))', 'custom gradient survives font reset and reload')
  await page.keyboard.press('Control+n')
  await until(centered, 'new topic after selecting a gradient')
  const fresh = await wallpaper()
  ok(fresh.image === gradient.image && fresh.opacity === gradient.opacity, 'a new topic keeps the gradient and overlay')
  await click('[data-roster-bot="Scout"]')
  await until(async () => (await lastReply().innerText()).includes('second topic'), 'direct chat survives reload')
  await capture('night')
  ok(errors.length === 0, 'no renderer errors ' + errors.join(' | '))
} finally {
  await app.close()
}

const db = new DatabaseSync(join(data, 'chat.db'))
ok(db.prepare('select count(*) as n from jobs').get().n === 6, 'all five legacy jobs and one delegated task')
ok(db.prepare("select count(*) as n from sessions where kind = 'shared' and job_id is null and bot_id is not null").get().n === 1, 'one direct conversation')
const rolled = db.prepare(`select content, via_session_id from messages where post_kind = 'rollover'`).all()
ok(rolled.length === 1 && rolled[0].via_session_id === null, 'one automatic boundary, not shown in the conversation')
ok(
  rolled[0].content.includes('<summary>\nThe user asked about a jammed printer, a cat page and otters.\n</summary>') && rolled[0].content.includes('<user>\nTell me about otters\n</user>'),
  'carrying the summary and the last turns'
)
const own = db.prepare(`select s.kind, s.bot_id from sessions s join jobs j on j.id = s.job_id where j.title = 'Cat page' and s.kind = 'worker'`).all()
ok(own.length === 1 && own[0].bot_id === 'tomo', "the cat page was made in Tomo's own thread on its job")
ok(db.prepare(`select instructions, effort from bots where is_primary = 1`).get().effort === 'high', "Tomo's effort came from Settings")
db.close()
