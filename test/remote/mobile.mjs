// The web app on phones and tablets: the built app (hidden, a seeded data folder, a scripted model)
// with remote access on, and a touch device paired with it. Every screen it can reach must fit the
// screen and be usable by a finger:
// - nothing wider than the screen unless it scrolls inside its own box;
// - every control in an open menu, sheet or dialog can be scrolled to and is what a tap there hits;
// - one tap opens a bot (no hover-reveal in the stylesheets that would make an iPhone want two);
// - menus open as sheets on a phone, and a tap on the scrim closes them without pressing what's under;
// - a long press shows a control's tooltip without pressing it;
// - Safari's missing APIs (requestIdleCallback) don't break the page.
// Captures each screen to <outDir>: 390×844 and 360×740 phones, a phone on its side (844×390), and a
// tablet (768×1024).
//
//   bun run build
//   node test/remote/mobile.mjs <playwright-core dir> [outDir]
//
// TOMO_BROWSER=<path> picks the Chromium-family browser (Edge or Chrome is found by default);
// TOMO_ENGINE=webkit runs Playwright's WebKit instead (`playwright-core install webkit` first), the
// engine an iPhone's Safari is. TOMO_MOBILE_DEBUG=1 prints Playwright's call log when a step fails.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { smoke } from '../smoke-kit.mjs'
import { checkMobileGroups } from './mobile-groups.mjs'

const port = 18000 + Math.floor(Math.random() * 1000)
const kit = smoke({
  script: 'test/remote/mobile.mjs',
  name: 'tomo-mobile',
  query: 'test/remote/mobile-query.ts',
  config: { titleModel: '', memoryModel: '', remotePort: port, remoteUrls: [`http://127.0.0.1:${port}/`] },
  wait: 15_000,
  soft: true
})
const { pw, data, outDir, ok, sleep, until } = kit
kit.bun('seeding', 'test/remote/mobile-seed.ts', join(data, 'chat.db'))
const { app } = await kit.launch({ OPENAI_API_KEY: 'sk-test' })

const webkit = process.env.TOMO_ENGINE === 'webkit'
const browserPath =
  process.env.TOMO_BROWSER ??
  ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync)
const browser = webkit ? await pw.webkit.launch({ headless: true }) : await pw.chromium.launch({ executablePath: browserPath, headless: true })
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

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
      if (s.visibility === 'hidden' || Number(s.opacity) === 0 || (s.position === 'fixed' && r.right <= 0)) continue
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

/**
 * Every control in what's open over the page (a sheet, a dialog, Settings): scrolled to, it must be
 * on screen and be what a tap on it hits. A dialog that runs off the screen's edges, or a control
 * a sheet or a header covers, fails here.
 */
const unreachable = (page) =>
  page.evaluate(() => {
    // The topmost layer only: what lies under a dialog's scrim is meant to be out of reach.
    const sheets = [...document.querySelectorAll('[data-sheet]')]
    const top = sheets.length ? sheets : [...document.querySelectorAll('.modal-card')].slice(-1)
    const roots = top.length ? top : [...document.querySelectorAll('[role="dialog"][aria-label="Settings"] section')]
    const bad = []
    const name = (el) => `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('placeholder') ?? '').trim().slice(0, 28)}"`
    for (const root of roots) {
      for (const el of root.querySelectorAll('button, input, textarea, select, a[href], [role="option"], [role="menuitem"]')) {
        if (el.closest('[inert], [aria-hidden="true"]') || el.matches('.sr-only, input[type="file"]') || !el.getClientRects().length) continue
        const s = getComputedStyle(el)
        if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) continue
        el.scrollIntoView({ block: 'center', inline: 'nearest' })
        const b = el.getBoundingClientRect()
        if (b.width < 2 || b.height < 2) continue
        const x = b.left + b.width / 2
        const y = b.top + b.height / 2
        if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) {
          bad.push(`${name(el)} off screen at ${Math.round(x)},${Math.round(y)}`)
          continue
        }
        const hit = document.elementFromPoint(x, y)
        if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) bad.push(`${name(el)} covered by ${hit ? name(hit) : 'nothing'}`)
      }
    }
    return [...new Set(bad)].slice(0, 8)
  })

/**
 * Hover rules that show something (display or visibility) outside @media (hover: hover). On an
 * iPhone the first tap on such an element goes to the hover, and pressing takes a second tap.
 */
const hoverReveals = (page) =>
  page.evaluate(() => {
    const out = []
    const walk = (rules, gated) => {
      for (const r of rules) {
        if (r instanceof CSSMediaRule) walk(r.cssRules, gated || /hover:\s*hover/.test(r.conditionText ?? r.media.mediaText))
        else if (r.cssRules?.length && !(r instanceof CSSStyleRule)) walk(r.cssRules, gated)
        else if (r instanceof CSSStyleRule) {
          if (r.cssRules?.length) walk(r.cssRules, gated)
          if (gated || !/:hover/.test(r.selectorText)) continue
          const d = r.style.getPropertyValue('display')
          const v = r.style.getPropertyValue('visibility')
          if ((d && d !== 'none') || v === 'visible') out.push(r.selectorText)
        }
      }
    }
    for (const sheet of document.styleSheets) {
      try {
        walk(sheet.cssRules, false)
      } catch {
        // A sheet from elsewhere can't be read.
      }
    }
    return out
  })

/** A press held still on `selector`, by touch (Chromium's touch events: WebKit has no way to send them). */
const longPress = async (page, selector, ms = 800) => {
  const cdp = await page.context().newCDPSession(page)
  const b = await page.locator(selector).first().boundingBox()
  const pt = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] })
  await sleep(ms)
  const shown = await page.evaluate(() => document.getElementById('app-tooltip')?.dataset.open === 'true')
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await sleep(300)
  await cdp.detach()
  return shown
}

// Headless Chromium has touch input but no OS keyboard. Exercise the same visual viewport
// events as a keyboard sliding up and panning the page, without changing the layout viewport.
const aboveKeyboard = (page, selectors) =>
  page.evaluate(async (selectors) => {
    const vv = visualViewport
    const frame = () => new Promise(requestAnimationFrame)
    const active = document.activeElement
    const low = innerHeight < 500 ? 180 : 360
    try {
      for (const progress of [0.5, 1, 0.75, 1]) {
        const gap = Math.round((innerHeight - low) * progress)
        const top = Math.round(gap / 4)
        const height = innerHeight - gap
        Object.defineProperties(vv, { height: { configurable: true, value: height }, offsetTop: { configurable: true, value: top } })
        vv.dispatchEvent(new Event('resize'))
        await frame()
        await frame()
        if (document.activeElement !== active) return false
        for (const selector of selectors) {
          const el = document.querySelector(selector)
          const r = el.getBoundingClientRect()
          if (r.top < top || r.bottom > top + height + 1 || !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) return false
        }
      }
      return true
    } finally {
      delete vv.height
      delete vv.offsetTop
      vv.dispatchEvent(new Event('resize'))
      await frame()
      await frame()
    }
  }, selectors)

try {
  const win = await app.firstWindow()
  await win.waitForSelector('textarea', { timeout: 20_000 })
  const base = `http://127.0.0.1:${port}`
  await until(async () => (await fetch(`${base}/api/ping`)).status === 401, 'the app listens on the remote port')
  const code = JSON.parse(readFileSync(join(data, 'remote.json'), 'utf8')).code

  for (const [w, h] of [
    [390, 844],
    [360, 740],
    [844, 390],
    [768, 1024]
  ]) {
    const phone = w <= 640
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, ...(webkit ? { userAgent: IPHONE } : {}) })
    // Safari has no requestIdleCallback: the first phone runs without it in Chromium too.
    if (w === 390 && !webkit) await ctx.addInitScript(() => delete window.requestIdleCallback)
    const page = await ctx.newPage()
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.goto(`${base}/pair?code=${code}`)
    await page.waitForSelector('textarea', { timeout: 20_000 })
    const shot = async (name) => {
      await sleep(450)
      await page.screenshot({ path: join(outDir, `${w}-${name}.png`) })
      const bad = [...(await overflow(page)), ...(await unreachable(page))]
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
    /** A menu opened on a phone is a sheet; a tap on its scrim closes it, and only it. */
    const sheetCloses = async (what, selector) => {
      if (!phone) return page.keyboard.press('Escape')
      if (!ok((await page.locator(`${selector}[data-sheet]`).count()) === 1, `${w}px ${what} opens as a sheet`)) return page.keyboard.press('Escape')
      const view = page.locator('[data-roster-bot][aria-current="page"]').first()
      const title = await view.textContent().catch(() => null)
      const side = await page.locator('aside.side[inert]').count()
      // Right over the sidebar's button: a tap that went through would open the sidebar.
      const b = await page.locator('[data-sidebar-toggle]').first().boundingBox()
      await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2)
      await sleep(700)
      ok((await page.locator(selector).count()) === 0 && (await page.locator('.sheet-scrim').count()) === 0, `${w}px a tap on the scrim closes ${what}`)
      ok((await view.textContent().catch(() => null)) === title && !(await page.locator('[role=dialog][aria-modal=true]').count()) && (await page.locator('aside.side[inert]').count()) === side, `${w}px that tap pressed nothing under the scrim`)
    }
    const send = async (text, wait) => {
      await page.locator('textarea').fill(text)
      await page.locator('button:has(.sr-only:text("Send"))').tap()
      if (wait) await page.getByText(wait, { exact: false }).first().waitFor({ timeout: 15_000 })
    }

    if (w === 390) {
      const reveals = await hoverReveals(page)
      ok(reveals.length === 0, `no hover rule reveals something outside @media (hover: hover)${reveals.length ? `: ${reveals.join(' | ')}` : ''}`)
    }

    await step('home', async () => {})
    await step('sidebar', openSidebar)
    await step('direct-chat', async () => {
      await page.tap('[data-roster-bot="Scout"]')
      await page.getByText('Booking link', { exact: false }).first().waitFor({ timeout: 5000 })
      if (phone) ok((await page.locator('aside.side[inert]').count()) === 1, `${w}px opening a bot closes the sidebar`)
    })
    await step('chat-scrolled', () => page.evaluate(() => document.querySelector('.thread')?.scrollBy(0, 4000)))
    await step('panel', () => page.tap('[data-panel-toggle]'))
    await page.tap('[data-panel-toggle]').catch(() => {})
    await sleep(400)
    await step('composer-add', () => page.tap('[data-add-menu] > button'))
    await sheetCloses('the add and tools menu', '[role=dialog][aria-label="Add and tools"]')
    await step('model-picker', () => page.tap('[data-model-picker] > button'))
    await sheetCloses('the model and reasoning menu', '[role=dialog][aria-label="Model and reasoning"]')
    if (phone && !webkit) {
      ok(await longPress(page, '[data-panel-toggle]'), `${w}px a long press shows a control's tooltip`)
      ok((await page.locator('[data-panel-toggle][aria-pressed=false]').count()) === 1, `${w}px and doesn't press it`)
      // Pinch-zoomed in, the app keeps its size (the visible part shrinks, the page doesn't).
      const cdp = await page.context().newCDPSession(page)
      const before = await page.evaluate(() => document.getElementById('app').getBoundingClientRect().height)
      await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 })
      await sleep(400)
      const zoomed = await page.evaluate(() => ({ h: document.getElementById('app').offsetHeight, kb: 'keyboard' in document.documentElement.dataset, scale: visualViewport.scale }))
      await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
      await sleep(300)
      await cdp.detach()
      ok(zoomed.scale < 1.5 || (Math.abs(zoomed.h - before) <= 1 && !zoomed.kb), `${w}px pinch-zoom leaves the app's size alone (${Math.round(before)} → ${zoomed.h} at ×${zoomed.scale}${zoomed.kb ? ', keyboard set' : ''})`)
    }
    if (phone) {
      // A phone's Return starts a new line; the send button sends.
      await page.locator('textarea').fill('first line')
      await page.locator('textarea').press('Enter')
      ok((await page.locator('textarea').inputValue()) === 'first line\n', `${w}px Return in the composer starts a new line on a phone`)
    }
    await step('composer-typed', () => page.fill('textarea', 'A longer message from the phone, long enough to wrap onto two or three lines in the composer box.'))
    const long = 'A longer message from the phone, long enough to wrap onto two or three lines in the composer box.'
    await step('reply', () => send(long, 'Echo: A longer message'))
    await step('edit', async () => {
      await page.locator('[data-user-text]', { hasText: long }).last().scrollIntoViewIfNeeded()
      await page.locator('[aria-label^="Edit"]').last().tap()
      await sleep(300)
      const fit = await page.locator('textarea[aria-label="Edit message"]').evaluate((el) => el.clientHeight >= el.scrollHeight - 1 && el.value.length > 0)
      ok(fit, `${w}px editing a long message shows all of it`)
      if (!webkit && (phone || h < 500)) {
        ok(await aboveKeyboard(page, ['textarea[aria-label="Edit message"]', '[data-edit-actions] button:last-child']), `${w}px keyboard keeps the editor and Send reachable`)
      }
    })
    await page.getByRole('button', { name: 'Cancel', exact: true }).tap().catch(() => {})
    if (!webkit && (w === 390 || w === 844)) {
      await step('draft-attachments', async () => {
        await page.tap('[data-add-menu] > button')
        const chooser = page.waitForEvent('filechooser')
        await page.tap('[data-add="attach"]')
        await (await chooser).setFiles(Array.from({ length: 5 }, (_, i) => ({
          name: `itinerary for the Lisbon trip ${i}.txt`, mimeType: 'text/plain', buffer: Buffer.from('Lisbon')
        })))
        const remove = page.locator('.composer button[aria-label^="Remove itinerary"]')
        await remove.nth(4).waitFor()
        const field = page.locator('.composer textarea')
        await field.tap()
        await field.fill('A line of notes\n'.repeat(12))
        ok(await aboveKeyboard(page, ['.composer textarea', '.composer .toolbar > button:last-child', '.composer button[aria-label^="Remove itinerary"]']), `${w}px attachments and a long draft stay above the keyboard`)
        await field.fill('')
        for (let i = 0; i < 5; i++) await remove.first().tap()
        ok((await remove.count()) === 0, `${w}px all attachments can be removed by touch`)
      })
    }
    if (w === 390 || w === 844) {
      await step('ask', () => send('pick a layout', 'Which layout'))
      await step('ask-picked', async () => {
        await page.locator('[data-option="One table"]').tap()
        ok((await page.locator('[data-option="One table"][aria-checked=true]').count()) === 1, `${w}px one tap picks an option`)
      })
      await page.locator('[data-ask-send]').tap()
      await page.getByText('Tool said: The user chose', { exact: false }).first().waitFor({ timeout: 10_000 }).catch(() => ok(false, `${w}px the ask's answer went`))
      await step('wide', () => send('wide', 'three options'))
      const table = await page.evaluate(() => {
        const t = [...document.querySelectorAll('.prose-chat table')].at(-1)
        return t ? { scrolls: t.scrollWidth > t.clientWidth, fits: t.getBoundingClientRect().right <= innerWidth } : null
      })
      ok(!!table && table.fits, `${w}px a wide table stays inside the screen, scrolling in itself${table?.scrolls ? ' (it scrolls)' : ''}`)
    }
    await step('find', async () => {
      await openSidebar()
      await page.getByRole('button', { name: 'Search' }).tap()
      await page.keyboard.type('Scout')
    })
    await page.keyboard.press('Escape')
    await sleep(300)
    await step('settings', async () => {
      await openSidebar()
      await page.locator('button[aria-label^="Settings"]').first().tap()
      await page.locator('[role=dialog][aria-label=Settings]').waitFor()
    })
    if (!phone) {
      // The phone's own Close and Back stay away when the list and the section sit side by side.
      const extra = await page.evaluate(() =>
        [...document.querySelectorAll('nav[aria-label="Settings sections"] .icon-btn[aria-label="Close settings"], [data-settings-back]')].filter((el) => el.getClientRects().length && getComputedStyle(el).display !== 'none').length
      )
      ok(extra === 0, `${w}px Settings shows the phone's Close and Back only on a phone (${extra} shown beside its list)`)
    }
    const section = async (name) => {
      const nav = page.locator('nav[aria-label="Settings sections"]')
      if (!(await nav.isVisible())) await page.tap('[data-settings-back]')
      await nav.getByRole('button', { name, exact: true }).tap()
    }
    const sections = await page.locator('nav[aria-label="Settings sections"] .settings-link').allTextContents()
    for (const s of sections.map((t) => t.trim()).filter(Boolean)) {
      await step(`settings-${s.toLowerCase().replace(/\W+/g, '-')}`, () => section(s))
    }
    if (phone) {
      await step('settings-memory-confirm', async () => {
        await section('Memory')
        const fact = page.getByLabel('Add a fact', { exact: true })
        await fact.tap()
        await fact.fill(`My travel notes are at https://example.com/${'destinations/'.repeat(5)}${w}`)
        await page.locator('#settings-memory').getByRole('button', { name: 'Add', exact: true }).tap()
        const record = page.locator('#settings-memory .fact.group').first()
        await record.getByRole('button', { name: 'Forget this for good' }).tap()
        await record.getByRole('button', { name: 'Delete', exact: true }).waitFor()
      })
      await step('settings-connections-add', async () => {
        await section('Connections')
        ok(await page.locator('[data-settings-scroller]').evaluate((el) => el.scrollTop === 0), `${w}px a section opens at its own top`)
        await page.getByRole('button', { name: 'Add a server' }).tap()
        await page.locator('#mcp-name').waitFor()
      })
      await step('settings-model-picker', async () => {
        await section('Model')
        await page.locator('#settings-model [data-model-picker] button').first().tap()
      })
      ok((await page.locator('[role=listbox][data-sheet]').count()) === 1, `${w}px a model list inside Settings opens as a sheet`)
      await page.touchscreen.tap(20, 120)
      await sleep(700)
      ok((await page.locator('[role=dialog][aria-label=Settings]').count()) === 1, `${w}px and its scrim closes only the list`)
      await step('skill-template', async () => {
        await section('Skills')
        await page.locator('[data-skill-template]').first().tap()
        await page.locator('[data-skill-review]').waitFor()
        ok(!(await page.locator('[data-skill-name]:focus').count()), `${w}px reviewing a skill keeps the keyboard closed`)
      })
      await step('skill-editor-short', async () => {
        await page.tap('[data-skill-steps]')
        await page.setViewportSize({ width: w, height: 300 })
        await page.tap('[data-skill-steps]')
        const fits = await page.locator('[data-skill-steps]').evaluate((field) =>
          document.activeElement === field && parseFloat(getComputedStyle(field).fontSize) >= 16 &&
          field.getBoundingClientRect().bottom <= document.querySelector('[data-skill-bot]').getBoundingClientRect().top)
        ok(fits, `${w}px the editor accepts a tap without overlapping the bot picker above a keyboard`)
      })
      await page.setViewportSize({ width: w, height: h })
      await step('skill-review', async () => {
        await page.locator('[data-skill-review]').getByRole('button', { name: 'Discard' }).tap()
        await page.locator('[data-skill-review]').waitFor({ state: 'detached' })
        await page.getByRole('button', { name: 'New skill' }).tap()
        await page.locator('[data-skill-review]').waitFor()
      })
      await step('skill-bot-picker', async () => {
        await page.locator('[data-skill-bot] [aria-haspopup=listbox]').tap()
        await page.locator('[role=listbox][data-sheet]').waitFor()
      })
      await page.locator('[role=listbox][data-sheet] [role=option]').nth(1).tap()
      ok((await page.locator('[data-skill-review]').isVisible()) && !(await page.locator('[role=listbox][data-sheet]').count()) &&
        !(await page.locator('[data-skill-bot]').innerText()).includes('Every bot'), `${w}px picking a bot closes the sheet and keeps the skill open`)
    }
    ok(errors.length === 0, `${w}px no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`)
    await ctx.close()
  }
  if (!webkit) await checkMobileGroups({ browser, base, code, ok })
} finally {
  await browser.close().catch(() => {})
  await app.close().catch(() => {})
}
console.log(kit.failed ? 'MOBILE CHECK FAILED' : 'mobile check passed')
process.exit(kit.failed ? 1 : 0)
