// The web app on phones: the built app (hidden, a seeded data folder, a scripted model) with remote
// access on, and a phone paired with it. Every screen it can reach (home, sidebar, a job with wide
// content, job menu, find, settings and each of its sections, the composer's menus) must fit the
// screen: nothing wider than the phone unless it scrolls inside its own box, and tap targets that
// work. Captures each screen to <outDir> at 390×844 and 360×740.
//
//   bun run build
//   node test/remote/mobile.mjs <playwright-core dir> [outDir]
//
// TOMO_MOBILE_DEBUG=1 prints Playwright's call log when a step fails.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { smoke } from '../smoke-kit.mjs'

const port = 18000 + Math.floor(Math.random() * 1000)
const kit = smoke({
  script: 'test/remote/mobile.mjs',
  name: 'tomo-mobile',
  query: 'test/remote/smoke-query.ts',
  config: { titleModel: '', memoryModel: '', remotePort: port, remoteUrls: [`http://127.0.0.1:${port}/`] },
  wait: 15_000,
  soft: true
})
const { pw, data, outDir, ok, sleep, until } = kit
kit.bun('seeding', 'test/remote/mobile-seed.ts', join(data, 'chat.db'))
const { app } = await kit.launch({ OPENAI_API_KEY: 'sk-test' })

const browserPath =
  process.env.TOMO_BROWSER ??
  ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync)
const browser = await pw.chromium.launch({ executablePath: browserPath, headless: true })

/** What sticks out past the screen's sides without a scrolling box of its own to hold it. */
const overflow = (page) =>
  page.evaluate(() => {
    const W = innerWidth
    const out = []
    if (document.documentElement.scrollWidth > W + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth}px)`)
    const clipped = (el) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p)
        if (/(auto|scroll|hidden|clip)/.test(s.overflowX)) {
          const r = p.getBoundingClientRect()
          if (r.right <= W + 1 && r.left >= -1) return true
        }
      }
      return false
    }
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height) continue
      const s = getComputedStyle(el)
      if (s.visibility === 'hidden' || Number(s.opacity) === 0 || s.position === 'fixed' && r.right <= 0) continue
      if ((r.right > W + 1 || r.left < -1) && !clipped(el) && !el.closest('[inert]')) {
        out.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : ''} ${Math.round(r.left)}..${Math.round(r.right)}`)
      }
    }
    // A box that clips or scrolls its content sideways, unless that is its job: a table, code, a
    // line cut short with an ellipsis, a field, a strip of chips meant to scroll.
    for (const el of document.querySelectorAll('body *')) {
      if (el.scrollWidth <= el.clientWidth + 1 || el.closest('[inert]')) continue
      const s = getComputedStyle(el)
      if (!/(auto|scroll|hidden|clip)/.test(s.overflowX) || s.textOverflow === 'ellipsis' || s.display === 'none') continue
      if (el.matches('.sr-only, table, pre, pre *, code, textarea, input, select, .code-block *, [data-hscroll], [data-hscroll] *') || el.closest('.truncate, [class*=line-clamp]')) continue
      if (!el.getBoundingClientRect().width) continue
      const name = `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 4).join('.') : ''}`
      const over = [...el.querySelectorAll('*')].find((c) => c.getBoundingClientRect().right > el.getBoundingClientRect().right + 1)
      out.push(`${name} clips ${el.scrollWidth - el.clientWidth}px sideways${over ? ` (${over.tagName.toLowerCase()} "${(over.textContent ?? '').trim().slice(0, 24)}")` : ''}`)
    }
    return [...new Set(out)].slice(0, 12)
  })

try {
  const win = await app.firstWindow()
  await win.waitForSelector('textarea', { timeout: 20_000 })
  const base = `http://127.0.0.1:${port}`
  await until(async () => (await fetch(`${base}/api/ping`)).status === 401, 'the app listens on the remote port')
  const code = JSON.parse(readFileSync(join(data, 'remote.json'), 'utf8')).code

  for (const [w, h] of [[390, 844], [360, 740]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.goto(`${base}/pair?code=${code}`)
    await page.waitForSelector('textarea', { timeout: 20_000 })
    const shot = async (name) => {
      await sleep(450)
      await page.screenshot({ path: join(outDir, `${w}-${name}.png`) })
      const bad = await overflow(page)
      ok(bad.length === 0, `${w}px ${name} fits the screen${bad.length ? `: ${bad.join('; ')}` : ''}`)
    }
    const step = async (name, f) => {
      try {
        await f()
        await shot(name)
      } catch (e) {
        const why = String(e).split('\n')
        const hint = process.env.TOMO_MOBILE_DEBUG ? why.slice(1, 14).join(' | ') : why.filter((l) => /intercepts|not visible|outside|not stable/.test(l)).at(-1)
        ok(false, `${w}px ${name}: ${why[0]}${hint ? ` (${hint.trim()})` : ''}`)
      }
    }
    const openSidebar = async () => {
      if (await page.locator('aside.side[inert]').count()) await page.tap('[data-sidebar-toggle]')
      await sleep(400)
    }

    await step('home', async () => {})
    await step('sidebar', openSidebar)
    await step('job', async () => {
      await page.locator('aside.side').getByText('Plan the Lisbon trip', { exact: false }).first().waitFor()
      await page.getByText('Plan the Lisbon trip', { exact: false }).first().tap()
      await page.getByText('Booking link').waitFor()
    })
    await step('job-scrolled', () => page.evaluate(() => document.querySelector('[data-chat-scroll], .chat-scroll, main [class*=overflow-y-auto]')?.scrollBy(0, 4000)))
    await step('job-menu', async () => {
      await page.tap('[data-job-menu-trigger]')
    })
    await page.keyboard.press('Escape')
    await step('job-details', () => page.tap('[data-jobcard-toggle]'))
    await step('panel', () => page.tap('[data-panel-toggle]'))
    await page.tap('[data-panel-toggle]').catch(() => {})
    await step('composer-add', () => page.tap('[data-add-menu] button[aria-label="Add"]'))
    await page.keyboard.press('Escape')
    await step('composer-typed', async () => {
      await page.fill('textarea', 'A longer message from the phone, long enough to wrap onto two or three lines in the composer box.')
    })
    await step('reply', async () => {
      await page.keyboard.press('Enter')
      await page.getByText('Echo: A longer message').first().waitFor()
    })
    await step('find', async () => {
      await openSidebar()
      await page.getByRole('button', { name: 'Search' }).tap()
      await page.keyboard.type('Lisbon')
    })
    await page.keyboard.press('Escape')
    await sleep(300)
    await step('settings', async () => {
      await openSidebar()
      await page.locator('button[aria-label^="Settings"]').first().tap()
      await page.locator('[role=dialog][aria-label=Settings]').waitFor()
    })
    const sections = await page.locator('nav[aria-label="Settings sections"] button').allTextContents().catch(() => [])
    for (const s of sections.map((t) => t.trim()).filter(Boolean)) {
      await step(`settings-${s.toLowerCase().replace(/\W+/g, '-')}`, async () => {
        const nav = page.locator('nav[aria-label="Settings sections"]')
        if (!(await nav.isVisible())) await page.tap('[data-settings-back]')
        await nav.getByRole('button', { name: s, exact: true }).tap()
      })
    }
    ok(errors.length === 0, `${w}px no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`)
    await ctx.close()
  }
} finally {
  await browser.close().catch(() => {})
  await app.close().catch(() => {})
}
console.log(kit.failed ? 'MOBILE CHECK FAILED' : 'mobile check passed')
process.exit(kit.failed ? 1 : 0)
