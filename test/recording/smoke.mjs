// Linux only, on a disposable X11 display. This test never observes desktop input.
// After bun run build, run node test/recording/smoke.mjs <playwright-core dir>.
import { smoke } from '../smoke-kit.mjs'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
if (process.platform !== 'linux') throw new Error('Run on Linux with Xvfb')
const kit = smoke({ script: 'test/recording/smoke.mjs', name: 'tomo-demonstration', query: 'test/skills/recording-query.ts' })
// Replace only the recorder executable in the test process's environment.
// Consent, IPC, the Stop window, redaction, review and persistence are real.
writeFileSync(join(kit.work, 'python3'), `#!/bin/sh
test -n "$TOMO_OWNER_PID" || exit 1
echo '{"ready":true}'
echo '{"app":"Notes","role":"Button","label":"New note"}'
echo '{"app":"Notes","role":"Edit","label":""}'
echo '{"app":"Notes","role":"Unknown","label":""}'
exec cat >/dev/null
`, {mode: 0o700})
const {app, page} = await kit.launch({ PATH: kit.work + ':' + process.env.PATH })
try {
  page.setDefaultTimeout(8500)
  await page.waitForSelector('textarea')
  await app.evaluate(({BrowserWindow,dialog}) => {
    // Headless smoke windows are normally hidden.
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))
    win.show()
    win.focus()
    let first = true
    dialog.showMessageBox = async (_window, opts) => {
      if (opts.cancelId !== 0 || opts.defaultId !== 0 || !opts.detail.includes('clicks')) throw Error('Missing consent')
      const response = first ? 0 : 1
      first = false
      return {response}
    }
  })
  const start = async () => {
    await page.locator('[data-add-menu] > button').click()
    await page.locator('[data-add=demonstrate]').click()
  }
  const status = page.locator('[data-demonstration]')
  const review = page.locator('[data-demonstration-review]')
  const list = () => page.evaluate(() => window.api.skills.list())
  await start()
  await kit.until(() => page.evaluate(async () => (await window.api.skills.demonstrate('status')).phase === 'idle'), 'declining consent leaves the recorder idle')
  await page.locator('[data-add-menu] > button').click()
  await page.locator('[data-add=record]').click()
  kit.ok(await page.locator('[data-recording-save]').isDisabled(), 'a chat recording with no replies cannot save an empty skill')
  await page.locator('[data-recording-demonstrate]').click()
  await status.waitFor()
  await page.locator('[data-recording]').waitFor({state:'hidden'})
  await kit.until(() => review.isEnabled(), 'a manual demonstration with no chat becomes reviewable')
  kit.ok((await status.textContent()).includes('1 skipped'), 'unusable steps stay out of the draft')
  await app.evaluate(({powerMonitor}) => { powerMonitor.emit('lock-screen') })
  await kit.until(async () => (await review.textContent())?.trim() === 'Review steps', 'locking the computer stops recording')
  await page.locator('[data-demonstration-discard]').click()
  await status.waitFor({state:'hidden'})
  kit.ok(!(await list()).length, 'discard saves nothing')
  await start()
  await kit.until(() => review.isEnabled(), 'a new recording works after discard')
  await kit.until(() => app.evaluate(({webContents}) => webContents.getAllWebContents().some(w => w.getURL().startsWith('data:text/html'))), 'the indicator is visible')
  await app.evaluate(({webContents}) => {
    const indicator = webContents.getAllWebContents().find(w => w.getURL().startsWith('data:text/html'))
    if (!indicator) throw Error('Missing desktop indicator')
    for (const type of ['mouseDown','mouseUp']) indicator.sendInputEvent({type, x:100, y:20, button:'left', clickCount:1})
  })
  await kit.until(async () => (await review.textContent())?.trim() === 'Review steps', 'the native indicator stops capture')
  await review.click()
  const steps = page.locator('[data-skill-steps]')
  const captured = await steps.inputValue()
  kit.ok(captured.includes('New note') && captured.includes('[field name]') && !captured.includes('Unknown'), 'only safe steps reach review')
  kit.ok(!(await list()).length, 'review requires explicit save')
  await page.locator('[data-skill-name]').fill('Create a note')
  await steps.fill(captured.replace('[field name]', 'title'))
  await page.keyboard.press('Escape')
  await page.locator('[data-confirm-cancel]').click()
  kit.ok((await steps.inputValue()).includes('title'), 'cancelling dismissal keeps the edited steps')
  await page.locator('[data-skill-save]').click()
  await kit.until(async () => (await list()).some(s => s.name === 'Create a note' && s.steps.includes('title') && !s.sourceSessionId), 'edited demonstration saved without a conversation')
} finally {
  await app.close()
}
