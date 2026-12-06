// Usage, end to end in the built app, hidden (CHAT_V2_HEADLESS=1), on a scripted model
// (smoke-query.ts): a reply in Tomo's own thread on a job it handed itself, paused at the plan's
// usage limit with its work kept, the sidebar row and its popover saying so, Continue now (and the
// report back once, when done), Cancel on a second pause, the job's use on its title and in
// Settings › Usage, in light and dark. Captures go to <outDir>.
//
//   bun run build
//   node test/usage/smoke.mjs <playwright-core dir> [outDir]
import { smoke } from '../smoke-kit.mjs'

const { outDir, errors, ok, sleep, until, capture, setTheme, launch } = smoke({ script: 'test/usage/smoke.mjs', name: 'tomo-usage-smoke', query: 'test/usage/smoke-query.ts' })
const { app, page } = await launch()
await page.waitForSelector('textarea')
const composer = page.locator('textarea').first()
const send = async (text) => {
  await composer.fill(text)
  await composer.press('Enter')
}
const lastReply = () => page.locator('[data-reply-scope]').last()
const pauseCard = page.locator('[data-limit-pause]')
const meterRow = page.locator('[data-usage-meter]')

try {
  // A ChatGPT sign-in has no meter to show: the row says Settings until a reply pauses.
  await page.locator('aside').getByRole('button', { name: 'Settings' }).first().waitFor({ timeout: 15_000 })
  ok((await meterRow.count()) === 0, 'no usage line while nothing is paused')

  // Work Tomo hands itself runs into the limit in its own thread on the job, and pauses with its work saved.
  await send('Write the long report')
  await until(async () => (await lastReply().innerText()).includes("I'm on it."), 'Tomo hands the write-up to itself')
  // The job opens on Tomo's own thread on it, where the reply is paused.
  const jobRow = page.locator('aside [data-row^="chat:"]', { hasText: 'Long write-up' })
  await until(async () => (await jobRow.count()) === 1, 'the job is in the sidebar')
  await jobRow.locator('button').first().click()
  await until(async () => (await page.locator('[data-chat-title]').count()) === 1 && (await page.locator('[data-chat-title]').innerText()) === 'Long write-up', "it opens on Tomo's own thread")
  await pauseCard.waitFor()
  ok((await pauseCard.innerText()).includes('Paused at your usage limit'), 'the reply pauses at the usage limit')
  ok((await lastReply().innerText()).includes('Part one.'), 'with its work so far kept')
  await until(async () => (await meterRow.count()) === 1 && (await meterRow.innerText()).includes('Paused'), 'the sidebar says a reply is paused')
  await meterRow.hover()
  const pop = page.getByRole('tooltip').filter({ hasText: 'paused at a limit' })
  await pop.waitFor()
  ok((await pop.innerText()).includes('A reply is paused at a limit'), 'its popover says when it continues')
  await capture('paused-light')
  await page.mouse.move(800, 400)
  // Continue now: it goes on from where it stopped.
  await pauseCard.getByRole('button', { name: 'Continue now' }).click()
  await until(async () => (await lastReply().innerText()).includes('Part two.'), 'Continue now runs the rest', 20_000)
  await until(async () => (await pauseCard.count()) === 0, 'and the pause card goes')
  ok((await lastReply().innerText()).split('Part one.').length === 2, 'the continuation does not repeat the first part')
  await until(async () => (await meterRow.count()) === 0, 'and the sidebar line with it')

  // A second pause, cancelled: the reply stays stopped with Continue and Retry.
  await send('Hit the limit again')
  await pauseCard.waitFor()
  await pauseCard.getByRole('button', { name: 'Cancel' }).click()
  await until(async () => (await pauseCard.count()) === 0, 'Cancel ends the pause')
  ok((await lastReply().innerText()).includes('Stopped.') && (await lastReply().getByRole('button', { name: 'Continue' }).count()) === 1, 'the reply stays stopped, with Continue')

  // The job's title says what the job used.
  const jobTitle = (await page.locator('[data-chat-title]').innerText()).trim()
  await page.locator('[data-chat-title]').hover()
  const titleTip = page.locator('.app-tooltip')
  await until(async () => (await titleTip.count()) > 0 && /^Used .*tokens · \$[\d.]+$/.test((await titleTip.first().innerText()).trim()), "the job title's tooltip gives the job's use")
  console.log(`   tooltip: ${await titleTip.first().innerText()}`)
  await capture('job-title-light')
  await page.mouse.move(800, 300)
  // In Tomo's chat the report came back once, when the write-up was done; the pause didn't report.
  await page.locator('[data-primary-entry]').click()
  await until(async () => (await page.locator('[data-post="report"]').count()) === 1, "the finished write-up's report is in Tomo's chat")
  ok((await page.locator('[data-post="report"]').innerText()).includes('Part two.') && !(await page.locator('[data-post="report"]').innerText()).includes('stopped'), 'once, with the finished work')
  await jobRow.locator('button').first().click()
  await until(async () => (await page.locator('[data-chat-title]').count()) === 1, 'back on the job')

  // Settings › Usage.
  const openUsage = async () => {
    await page.keyboard.press('Control+,')
    await page.locator('nav[aria-label="Settings sections"]').getByRole('button', { name: 'Usage' }).click()
    await usage.waitFor()
  }
  const usage = page.locator('#settings-usage')
  await openUsage()
  const text = await usage.innerText()
  ok(text.includes("OpenAI doesn't report plan limits to apps"), 'Settings › Usage says where a plan’s usage is shown')
  // The open thread is on the job: its use.
  await until(async () => (await usage.locator('[data-usage-job]').count()) === 1, 'Settings › Usage shows the current job')
  ok((await usage.locator('[data-usage-job]').innerText()).includes(jobTitle), 'the one open')
  ok(/tokens · \$[\d.]+ over \d+ repl/.test(await usage.locator('[data-usage-job]').innerText()), 'with its tokens and cost')
  await capture('settings-usage-light')
  await page.keyboard.press('Escape')
  await usage.waitFor({ state: 'detached' })
  await setTheme('Dark')
  await sleep(300)
  await capture('paused-cancelled-dark')
  await openUsage()
  await sleep(400)
  await capture('settings-usage-dark')
  await page.keyboard.press('Escape')
  ok(errors.length === 0, `no errors in the page${errors.length ? `: ${errors.join(' | ')}` : ''}`)
} finally {
  await app.close()
}
console.log(`Usage smoke passed. Captures in ${outDir}`)
