// bun run build && node test/groups/smoke.mjs <playwright-core dir> [outDir]
import { smoke } from '../smoke-kit.mjs'

const kit = smoke({ script: 'test/groups/smoke.mjs', name: 'tomo-groups-smoke', query: 'test/groups/smoke-query.ts' })
const { ok, until, capture, errors } = kit
const { app, page } = await kit.launch()
const composer = page.locator('.composer textarea')
const roster = page.locator('[data-roster-group="Studio"]')
const authors = page.locator('[data-reply-author]')
const highlights = () => page.evaluate(() => [...(CSS.highlights.get('group-mention') ?? [])].map((r) => {
  const text = r.startContainer?.textContent ?? document.querySelector('.composer textarea').value
  return text.slice(r.startOffset, r.endOffset)
}))
const send = async (text) => {
  await composer.fill(text)
  await composer.press('Enter')
}
const mode = async (name) => {
  await page.locator('[data-group-mode] > button').click()
  await page.getByRole('option').filter({ hasText: name }).click()
}
const answered = (count) => until(async () => (await authors.count()) === count &&
  (await page.locator('.prose-chat').allTextContents()).filter((s) => s.includes('Review the button label')).length === count &&
  !await page.locator('[data-group-stop]').isVisible(), `${count} replies visible and settled`)

page.setDefaultTimeout(6000)
try {
  await composer.waitFor({ timeout: 15000 })
  await page.evaluate(() => window.api.bots.create({ name: 'Copy Desk', avatar: 'tint:red' }))
  await page.reload()
  await page.locator('[data-new-group]').click()
  await page.locator('#group-title').fill('Studio')
  ok(await page.locator('[data-group-save]').isDisabled(), 'a single bot cannot form a group')
  await page.locator('[data-group-member="Copy Desk"]').click()
  await page.locator('[data-group-limits]').click()
  await page.locator('#group-limit').fill('2')
  await capture('create')
  await page.locator('[data-group-save]').click()
  await roster.waitFor()
  await send('What makes a clear call to action?')
  await answered(1)
  ok((await authors.first().innerText()).includes('Tomo'), 'lead answered directly')
  await composer.fill('Check with @Tomo, @Copy Desk or someone@Tomo.example')
  await until(async () => (await highlights()).join('|') === '@Tomo|@Copy Desk', 'inline mentions highlighted in the editor')
  await composer.fill('@')
  await until(async () => !(await highlights()).length, 'deleting names removes draft highlights')
  await page.locator('[data-mention="Copy Desk"]').click()
  await composer.press('End')
  await page.keyboard.insertText(' Suggest a shorter label.')
  await until(async () => (await highlights()).join() === '@Copy Desk', 'picker highlights the full name while drafting')
  await composer.press('Enter')
  await answered(2)
  ok((await authors.last().innerText()).includes('Copy Desk'), 'mention with a space selected the other bot')
  await until(async () => (await highlights()).sort().join('|') === '@Copy Desk|@Tomo', 'sent and Markdown mentions highlighted, excluding code and links')
  await composer.fill('Thanks, @Copy Desk!')
  await capture('mentions')
  await composer.fill('')

  await mode('Roundtable')
  await send('Compare these directions')
  await answered(4)
  ok(new Set((await authors.allTextContents()).slice(-2)).size === 2, 'roundtable produced two different authors')
  await mode('Collaborate')
  await send('Revise the final copy together')
  await answered(6)
  ok(!(await page.locator('[data-chat]').innerText()).includes('<turn>'), 'routing decisions stay out of the chat')
  await capture('discussion')
  await page.locator('[data-group-continue]').click()
  await answered(8)

  await mode('Direct')
  await send('Pause here')
  await page.locator('[data-group-stop]').click()
  await until(async () => !(await page.locator('[data-group-stop]').isVisible()), 'stop leaves the composer available')
  await page.reload()
  await roster.click()
  await page.locator('[data-group-edit]').waitFor()
  ok((await authors.count()) >= 8, 'history survived reload')
  await page.locator('[data-new-topic]').click()
  await authors.first().waitFor({ state: 'hidden' })
  await send('A fresh design')
  await page.locator('[data-topic]').last().waitFor()
  await page.locator('[data-group-edit]').click()
  await page.locator('[data-group-archive]').click()
  await roster.waitFor({ state: 'hidden' })
  await page.locator('[data-group-archived]').click()
  await page.locator('[data-group-restore]').click()
  await roster.waitFor()
  await page.evaluate(async () => {
    let bots = await window.api.bots.list()
    while (bots.length < 12) bots = await window.api.bots.create({ name: 'Member ' + bots.length, avatar: 'tint:frog' })
    for (const n of [4, 12]) {
      await window.api.groups.create({
        title: 'Team of ' + n, memberIds: bots.slice(0, n).map((b) => b.id), leadId: bots[0].id,
        mode: 'direct', maxReplies: 6, timeoutSeconds: 180, maxCost: null
      })
    }
  })
  await page.reload()
  for (const n of [4, 12]) {
    const row = page.locator(`[data-roster-group="Team of ${n}"]`)
    await row.click()
    await page.locator('[data-group-header]').getByText('Team of ' + n, { exact: true }).waitFor()
    for (const parent of [row, page.locator('[data-group-header]')]) {
      const visible = await parent.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return [...el.querySelectorAll('[data-group-avatar] > span')].filter((avatar) => {
          const a = avatar.getBoundingClientRect()
          return a.width > 0 && a.height > 0 && a.left >= box.left && a.right <= box.right && a.top >= box.top && a.bottom <= box.bottom
        }).length
      })
      ok(visible === n, `all ${n} avatars fit inside the group icon`)
    }
  }
  ok(errors.length === 0, 'no renderer errors ' + errors.join(' | '))
} catch (error) {
  await capture('failure')
  throw error
} finally {
  await app.close()
}
