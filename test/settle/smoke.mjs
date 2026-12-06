// Smoke test of settling quiet jobs, in the built app, hidden (CHAT_V2_HEADLESS=1), with a scripted
// model (smoke-query.ts): Tomo starts three jobs; they are aged two hours in chat.db (one left with
// news unread); Settled's Finish N finishes only the quiet ones, after a confirm; then, the third
// read, "tidy up my jobs" has Tomo finish it with finish_quiet_jobs. Captures go to <outDir>.
//
//   bun run build
//   node test/settle/smoke.mjs <playwright-core dir> [outDir]
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { smoke } from '../smoke-kit.mjs'

const kit = smoke({ script: 'test/settle/smoke.mjs', name: 'tomo-settle-smoke', query: 'test/settle/smoke-query.ts', wait: 15_000 })
const { data, ok, sleep, until, capture } = kit
const launch = async () => {
  const { app, page } = await kit.launch({ OPENAI_API_KEY: 'sk-test' })
  await page.waitForSelector('textarea', { timeout: 30_000 })
  await sleep(600)
  return { app, page }
}
const statuses = () => {
  const db = new DatabaseSync(join(data, 'chat.db'))
  const rows = db.prepare('select title, status from jobs order by title').all()
  db.close()
  return Object.fromEntries(rows.map((r) => [r.title, r.status]))
}

let { app, page } = await launch()
const say = async (text) => {
  await page.locator('textarea').first().fill(text)
  await page.locator('textarea').first().press('Enter')
}
await say('start the jobs')
await until(async () => (await page.locator('.msg').allTextContents()).join(' ').includes('Started three jobs'), 'Tomo starts three jobs')
await sleep(3000)
await app.close()

// Two hours on. Gamma's thread has news the user hasn't seen.
const db = new DatabaseSync(join(data, 'chat.db'))
const old = Date.now() - 2 * 60 * 60 * 1000
db.prepare('update jobs set created_at = ?, updated_at = ?').run(old, old)
db.prepare('update sessions set updated_at = ?, activity_at = ?, read_at = ? where job_id is not null').run(old, old, old + 1)
db.prepare("update sessions set activity_at = ?, read_at = ? where job_id = (select id from jobs where title = 'Gamma job')").run(old + 10, old)
db.close()
ok(Object.values(statuses()).every((s) => s === 'open'), 'all three are open')

;({ app, page } = await launch())
const finish = page.locator('[data-settle]')
await until(() => finish.count().then((n) => n === 1), 'Settled offers to finish the quiet jobs')
ok((await finish.textContent()).trim() === 'Finish 2', `only the two quiet ones (${(await finish.textContent()).trim()})`)
for (const t of ['light', 'dark']) {
  await page.evaluate((t) => (document.documentElement.dataset.theme = t), t)
  const box = await page.locator('[data-section=settled]').boundingBox()
  const clip = { x: 0, y: Math.round(box.y - 40), width: Math.round(box.x + box.width + 12), height: Math.round(box.height + 60) }
  await capture(`settled-${t}`, { clip })
}
await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
await finish.click()
await until(() => page.locator('[data-confirm]').count().then((n) => n === 1), 'it asks first')
const body = await page.locator('[data-confirm]').textContent()
ok(body.includes('Alpha job') && body.includes('Beta job') && !body.includes('Gamma job'), 'naming the jobs it would finish')
await capture('confirm')
await page.locator('[data-confirm] button', { hasText: 'Finish 2' }).click()
await until(() => Promise.resolve(statuses()['Alpha job'] === 'done' && statuses()['Beta job'] === 'done'), 'confirmed, both are finished')
ok(statuses()['Gamma job'] === 'open', 'the one with unread news stays open')
await until(() => finish.count().then((n) => n === 0), 'and the button goes')

// Gamma read (it sits with the jobs that need you, for its news): Tomo settles it when asked.
await page.locator('[data-section=main] button', { hasText: 'Gamma job' }).first().click()
await sleep(800)
await page.locator('[data-primary-entry]').click()
await until(async () => (await page.locator('[data-primary-entry].on').count()) === 1, "back in Tomo's chat")
await say('please tidy up my jobs')
await until(() => Promise.resolve(statuses()['Gamma job'] === 'done'), 'asked to tidy up, Tomo finishes the last one')
await app.close()
console.log('settle smoke passed')
