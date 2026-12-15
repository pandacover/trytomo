// bun run build && node test/computer/guided.mjs <playwright-core dir> [outDir]
import { smoke } from '../smoke-kit.mjs'

const kit = smoke({
  script: 'test/computer/guided.mjs', name: 'tomo-guidance',
  query: 'test/computer/guided-query.ts', computer: 'test/computer/e2e-platform.ts'
})
const { app, page } = await kit.launch({ CHAT_V2_LINUX_OVERLAY: '1' })
const { ok, capture, until } = kit
page.setDefaultTimeout(8000)
try {
  const composer = page.locator('.composer textarea').first()
  await composer.waitFor()
  await page.locator('.composer [data-add-menu] > button').click()
  await page.locator('[data-tools-settings]').click()
  const computer = page.getByRole('switch', { name: 'Computer', exact: true })
  if (await computer.getAttribute('aria-checked') !== 'true') await computer.click()
  await page.getByRole('switch', { name: 'Computer', checked: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.settings-card').waitFor({ state: 'detached' })
  const lesson = page.locator('[data-computer-wait="teach"]:not([inert])')
  const show = async () => {
    await composer.fill('Can you show me how to draw a cat on Excalidraw?')
    await composer.press('Enter')
    await lesson.getByText(/Press Alt\+Tab/).waitFor()
  }
  await show()
  const url = 'computer-overlay.html'
  await until(() => app.windows().some((w) => w.url().includes(url)), 'overlay started')
  const overlay = app.windows().find((w) => w.url().includes(url))
  overlay.setDefaultTimeout(8000)
  overlay.on('pageerror', (e) => kit.errors.push(String(e)))
  await overlay.getByRole('dialog', { name: 'Step 1 of 3' }).waitFor()
  ok(!(await overlay.locator('.spot').count()), 'keyboard step has no false target')
  await capture('keyboard', { url })
  await overlay.getByRole('button', { name: 'Done' }).click()
  await lesson.getByText('Click the oval tool.').waitFor()
  await overlay.locator('.spot').waitFor()
  await capture('oval', { url })
  const box = await overlay.locator('.spot').boundingBox()
  const card = await overlay.locator('.callout').boundingBox()
  ok(card.y >= box.y + box.height || card.y + card.height <= box.y || card.x >= box.x + box.width || card.x + card.width <= box.x,
    'card leaves the drawing target clear')
  const point = overlay.locator('.notch').getByRole('button', { name: 'Point' })
  const hint = overlay.locator('.hint')
  await point.click()
  await hint.waitFor()
  ok(!(await overlay.locator('.callout').isVisible()), 'Point hides inactive lesson controls')
  await overlay.keyboard.press('Escape')
  await hint.waitFor({ state: 'detached' })
  await overlay.getByRole('dialog', { name: 'Step 2 of 3' }).waitFor()
  ok((await overlay.locator('.callout p').innerText()) === 'Click the oval tool.', 'Escape returns to the same lesson step')
  await overlay.getByRole('button', { name: 'Do it for me' }).click()
  await page.getByText('Your cat is ready.', { exact: true }).first().waitFor()
  await overlay.locator('.callout').waitFor({ state: 'detached' })
  await capture('completed')
  await show()
  await lesson.getByRole('button', { name: 'Stop lesson' }).click()
  await page.getByText('Lesson stopped.', { exact: true }).first().waitFor()
  await lesson.waitFor({ state: 'detached' })
  await show()
  await point.click()
  await hint.getByRole('button', { name: 'Stop' }).click()
  await hint.waitFor({ state: 'detached' })
  await lesson.waitFor({ state: 'detached' })
  await until(async () => await page.getByText('Lesson stopped.', { exact: true }).count() === 2, 'Stop during Point ends selection and the lesson')
  ok(kit.log.filter((l) => l.startsWith('[fake-computer] click')).length === 1, 'only one desktop action across handoff and Stop')
  ok(!kit.errors.length, 'no renderer errors: ' + kit.errors.join(', '))
} finally {
  await app.close()
}
