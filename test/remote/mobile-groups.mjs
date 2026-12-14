// Exercise the phone drawer and group tools, then rotate to a tablet with the drawer pinned.
// Chromium headless does not raise a software keyboard. Send the viewport changes that a
// keyboard produces while keeping the layout viewport and the touch input path intact.
export const checkMobileGroups = async ({ browser, base, code, ok }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true })
  try {
    const page = await ctx.newPage()
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(`${base}/pair?code=${code}`)
    await page.tap('[data-sidebar-toggle]')
    await page.tap('[data-new-group]')
    await page.tap('#group-title')
    await page.keyboard.type('Mobile studio')
    await page.tap('[data-group-member="Scout"]')
    await page.tap('[data-group-lead="Scout"]')
    await page.getByRole('radio', { name: 'Roundtable' }).tap()
    ok(await page.locator('#group-title').isVisible(), 'choosing a group mode leaves the editor open')
    await page.tap('[data-group-limits]')
    await page.locator('#group-limit').waitFor()
    await page.tap('[data-group-save]')
    await page.locator('#group-title').waitFor({ state: 'detached' })
    await page.tap('[data-group-panel]')
    await page.tap('[data-group-section="memory"]')
    await page.tap('[data-group-note]')
    await page.keyboard.type('Keep the summary short.')
    const keyboard = await page.evaluate(async () => {
      const vv = visualViewport
      const app = document.getElementById('app')
      const scene = () => getComputedStyle(document.querySelector('.workspace'), '::before').height
      const before = scene()
      const resize = async (height, offsetTop) => {
        Object.defineProperties(vv, {
          height: { configurable: true, value: height },
          offsetTop: { configurable: true, value: offsetTop }
        })
        vv.dispatchEvent(new Event('resize'))
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      }
      try {
        await resize(220, 50)
        const note = document.querySelector('[data-group-note]').getBoundingClientRect()
        const open = document.documentElement.hasAttribute('data-keyboard') && scene() === before &&
          app.offsetHeight === 220 && note.top >= 50 && note.bottom <= 270
        // A temporarily hidden viewport and a stale pan on dismissal must not flash a blank page.
        await resize(0, 0)
        const held = app.offsetHeight === 220
        await resize(innerHeight, 50)
        return open && held && !document.documentElement.hasAttribute('data-keyboard') &&
          app.offsetHeight === innerHeight && app.getBoundingClientRect().top === 0
      } finally {
        delete vv.height
        delete vv.offsetTop
        vv.dispatchEvent(new Event('resize'))
      }
    })
    ok(keyboard, 'a keyboard resize keeps the note visible and the backdrop stable, then restores the app bar')
    await page.tap('[data-group-note-save]')
    await page.tap('[data-group-note-edit]')
    await page.keyboard.type(' Updated.')
    await page.tap('[data-group-note-save]')
    await page.tap('[data-group-note-history]')
    await page.tap('[data-group-section="skills"]')
    await page.setViewportSize({ width: 768, height: 1024 })
    await page.tap('[data-sidebar-toggle]')
    await page.locator('aside.side:not([inert])').waitFor()
    await page.tap('[data-group-section="activity"]')
    const fits = await page.locator('[data-group-details]').evaluate((panel) => panel.scrollWidth <= panel.clientWidth + 1)
    ok(fits, 'the tablet sidebar leaves all group sections reachable')
    await page.tap('[data-group-section="members"]')
    await page.tap('[data-panel-toggle]')
    await page.tap('[data-group-edit]')
    await page.tap('[data-group-archive]')
    await page.tap('[data-group-archived]')
    await page.tap('[data-group-restore="Mobile studio"]')
    await page.locator('[data-group-header]').waitFor()
    ok(!errors.length, `group creation, notes, archive and restore completed without page errors ${errors.join(' ')}`)
  } finally {
    await ctx.close()
  }
}
