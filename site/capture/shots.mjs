// Run from the repo root after building the desktop app. See site/README.md.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { here, launch, sleep } from './lib.mjs'

const [pwDir, outDir, theme = 'light'] = process.argv.slice(2)
if (!pwDir || !outDir) throw new Error('usage: node site/capture/shots.mjs <playwright-core dir> <outDir> [light|dark]')
const s = await launch({ repo: resolve(here, '../..'), pwDir, outDir })
const { win } = s
win.setDefaultTimeout(8000)
const composer = win.locator('.composer textarea')
const send = async (text) => {
  await composer.fill(text)
  await composer.press('Enter')
}
const click = (selector) => win.locator(selector).first().click()
const shot = async (name) => {
  await win.mouse.move(2, 2)
  await sleep(600)
  await s.capture(`${name}-${theme}`)
}

try {
  await win.evaluate(async () => {
    const api = window.api
    await api.settings.update({ elevenLabsKey: 'sk_test', sttProvider: 'elevenlabs' })
    await api.bots.create({ name: 'Scout', avatar: 'tint:frog', instructions: 'Research places on the web and compare them using recent reviews.', model: 'gpt-6.2-sol', modules: ['browser'] })
    await api.bots.create({ name: 'Otto', avatar: 'tint:blue', instructions: 'Help with files, apps and desktop settings.', model: 'gpt-6-luna', modules: ['computer'] })
    const bots = await api.bots.create({ name: 'Quill', avatar: 'tint:warm', instructions: 'Write and edit invitations, emails and short stories.', model: 'gpt-6.2-sol', modules: [] })
    await api.groups.create({ title: 'Writing club', memberIds: bots.filter(b => b.name !== 'Otto').map(b => b.id),
      leadId: bots[0].id, mode: 'roundtable', maxReplies: 6, timeoutSeconds: 180, maxCost: null })
  })
  await s.theme(theme)
  // Keep the demo's avatar art in sync with the renderer.
  if (theme === 'light') {
    const dir = join(here, '../static')
    copyFileSync(join(here, '../../src/renderer/public/tomo.svg'), join(dir, 'tomo.svg'))
    for (const name of ['Scout', 'Otto', 'Quill']) {
      const svg = await win.locator(`[data-roster-bot="${name}"] svg[data-doodle]`).evaluate(el => {
        const icon = el.cloneNode(true)
        icon.removeAttribute('class')
        return new XMLSerializer().serializeToString(icon)
      })
      writeFileSync(join(dir, name.toLowerCase() + '.svg'), svg)
    }
  }
  await click('[data-roster-group]')
  await send('Which café would you pick for our writing club on Saturday?')
  await win.locator('[data-reply-author]').nth(2).waitFor()
  await win.locator('[data-group-stop]').waitFor({ state: 'hidden' })
  await shot('group')
  await click('[data-roster-bot="Scout"]')
  await send('Find three quiet cafés near me with good Wi-Fi and make a comparison card.')
  const card = win.getByText('Café comparison').first()
  await card.waitFor()
  await click('[data-panel-tab="browser"] [role=tab]')
  await shot('browser')
  await card.click()
  await shot('artifact')
  await click('[data-panel-close="artifact:cafe-comparison"]')
  await click('[data-panel-close="browser"]')
  await shot('chat')
  await win.keyboard.press('Control+m')
  await sleep(1300)
  await shot('voice')
  await win.keyboard.press('Escape')
  await sleep(400)

  const { chromium } = createRequire(import.meta.url)(resolve(pwDir))
  const browser = await chromium.launch({ executablePath: process.env.TOMO_BROWSER })
  try {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme })
    const { code } = JSON.parse(readFileSync(join(s.data, 'remote.json'), 'utf8'))
    await phone.goto(`${s.base}/pair?code=${code}`)
    await phone.waitForSelector('textarea')
    await phone.tap('[data-sidebar-toggle]')
    await phone.tap('[data-roster-bot="Scout"]')
    await phone.getByText('Café comparison').first().waitFor()
    await sleep(600)
    await phone.screenshot({ path: join(outDir, `phone-${theme}.png`) })
  } finally {
    await browser.close()
  }
  await win.keyboard.press('Control+,')
  await win.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Bots' }).click()
  await click('[data-bot-pick="Scout"]')
  await shot('bots')
  await win.keyboard.press('Escape')
  await click('[data-roster-bot="Otto"]')
  await send('Delete the old installers in my Downloads folder.')
  const approval = win.locator('[data-computer-wait="approval"]:not([inert])')
  await approval.waitFor()
  await shot('approval')
  await approval.getByRole('button', { name: /Deny/ }).click()
  await win.getByText('Left them alone.').waitFor()
  await click('[data-new-topic]')
  await send('Show me how to turn on Night light.')
  await win.locator('[data-computer-wait="teach"]:not([inert])').waitFor()
  await shot('teach')
} catch (error) {
  console.error(error, await win.locator('body').innerText(), s.log.slice(-12))
  await shot('failure')
  process.exitCode = 1
} finally {
  console.log('page errors:', s.errors)
  await s.close()
}
