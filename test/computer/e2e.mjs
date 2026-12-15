// Drive the hidden app with a scripted model and a fake desktop. Card captures go to <outDir>.
//   bun run build
//   node test/computer/e2e.mjs <playwright-core dir> <outDir>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { smoke } from '../smoke-kit.mjs'

const kit = smoke({ script: 'test/computer/e2e.mjs', name: 'chat-v2-computer-e2e', query: 'test/computer/e2e-query.ts', computer: 'test/computer/e2e-platform.ts' })
const { data, outDir, ok, sleep, until, capture } = kit
const { app, page } = await kit.launch({ CHAT_V2_LINUX_OVERLAY: '1' })
const fake = (prefix) => kit.log.filter((l) => l.startsWith(`[fake-computer] ${prefix}`))
const shortcutHeld = () => app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+Escape'))
await page.waitForSelector('textarea')
const composer = page.locator('textarea').first()
const send = async (text) => {
  await composer.fill(text)
  await composer.press('Enter')
}
const lastReply = () => page.locator('[data-reply-scope]').last()

try {
  // Computer use is Tomo's (Settings › Bots), not a switch of the chat: the composer's tools open it there.
  await page.locator('.composer [data-add-menu] > button').click()
  await page.locator('[data-tools-settings]').click()
  await page.locator('[data-bot]').waitFor()
  await page.getByRole('switch', { name: 'Computer' }).click()
  await page.getByRole('switch', { name: 'Computer', checked: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.settings-card').waitFor({ state: 'detached' })
  await page.locator('.composer [data-add-menu] > button').click()
  await page.getByRole('group', { name: 'Computer mode' }).getByRole('button', { name: 'Show me' }).click()
  await page.locator('.composer [data-add-menu] > button').click()
  await page.getByRole('group', { name: 'Computer mode' }).getByRole('button', { name: 'Auto' }).click()

  // Point before any computer reply: the overlay window is made for it, and its page still hears Point.
  ok(!app.windows().some((w) => w.url().includes('computer-overlay.html')), 'no overlay window before computer use has run')
  await page.locator('[data-add-menu] > button').click()
  await page.locator('[data-add=point]').click()
  await until(() => app.windows().some((w) => w.url().includes('computer-overlay.html')), 'Point makes the overlay window')
  const early = app.windows().find((w) => w.url().includes('computer-overlay.html'))
  await early.locator('[data-point]').waitFor({ timeout: 5000 })
  ok(true, 'and its freshly loaded page shows Point')
  await early.keyboard.press('Escape')
  await until(async () => (await early.locator('[data-point]').count()) === 0, 'Esc ends it')
  // The overlay must never receive private chat broadcasts.
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('computer-overlay.html'))
    const send = w.webContents.send.bind(w.webContents)
    globalThis.overlayGot = []
    w.webContents.send = (channel, ...args) => {
      globalThis.overlayGot.push(channel)
      return send(channel, ...args)
    }
  })

  // Continue in the job thread where the computer tools run.
  await send('Hand the computer tests to yourself')
  await until(async () => (await page.locator('[data-post="report"]').count()) === 1, 'Tomo hands the work to itself, and its own thread reports back')
  const jobRow = page.locator('[data-activity-source="job"]', { hasText: 'Computer tests' })
  await until(async () => (await jobRow.count()) === 1, 'the job is in the conversation')
  await jobRow.first().click()
  await until(async () => (await page.locator('[data-chat-title]').count()) === 1 && (await page.locator('[data-chat-title]').innerText()) === 'Computer tests', "the job opens on Tomo's own thread")

  // Hold inference so first feedback must come from the app, before the first token.
  await composer.fill('Give me a slow reply')
  const started = performance.now()
  await composer.press('Enter')
  const planning = 'Planning the next step'
  await until(async () => (await lastReply().innerText()).includes(planning), 'chat shows planning during slow inference')
  const chatMs = performance.now() - started
  await until(async () => (await early.locator('.notch').innerText()).includes(planning), 'the overlay shows the same planning state')
  console.log(`First feedback from send (60 ms polling): chat ${Math.round(chatMs)} ms, notch ${Math.round(performance.now() - started)} ms`)
  await until(async () => (await lastReply().innerText()).includes('Ready now.') && (await early.locator('.notch').count()) === 0, 'completion clears the activity')

  await send('Delete the old files in Downloads')
  // A card that is over folds away for a moment, inert meanwhile: only a live one counts.
  const card = page.locator('[data-computer-wait="approval"]:not([inert])')
  await card.waitFor()
  ok((await card.innerText()).includes('Delete 3 files from Downloads'), 'the approval shows in the chat with its title')
  ok(await shortcutHeld(), 'the Stop shortcut is held while a computer reply runs')
  await sleep(1200)
  await capture('approval')
  await card.getByRole('button', { name: /Approve/ }).click()
  await until(async () => (await lastReply().innerText()).includes('Deleted them.'), 'Approve lets the reply go on')
  ok(fake('click').length === 1, 'the click went to the fake platform')
  await until(async () => !(await shortcutHeld()), 'the Stop shortcut is let go after the reply')

  await send('Delete them again')
  await card.waitFor()
  // An Esc something else used (cancelling a recording, closing a panel) leaves the approval alone.
  await page.evaluate(() => addEventListener('keydown', (e) => e.key === 'Escape' && e.preventDefault(), { capture: true, once: true }))
  await page.keyboard.press('Escape')
  await sleep(200)
  ok((await card.count()) === 1, 'an Esc another handler used does not deny')
  await page.keyboard.press('Escape')
  await until(async () => (await lastReply().innerText()).includes('Left them alone.'), 'Esc denies')

  await send('And once more')
  await card.waitFor()
  await page.keyboard.press('Control+Enter')
  await sleep(150)
  ok((await card.count()) === 1, 'Ctrl+Enter right away does nothing')
  await sleep(700)
  await composer.press('Control+Enter')
  await sleep(150)
  ok((await card.count()) === 1, 'Ctrl+Enter in the composer leaves an armed approval alone')
  await card.focus()
  await page.keyboard.press('Control+Enter')
  await until(async () => (await lastReply().innerText()).includes('Deleted them.'), 'Ctrl+Enter on the armed card approves')

  await send('Show me how to turn on night light')
  const step = page.locator('[data-computer-wait="teach"]:not([inert])')
  await step.waitFor()
  ok(/Step 1 of 3/i.test(await step.innerText()), 'the Show-me step shows in the chat')
  await sleep(1200)
  await capture('show-me')
  const overlay = app.windows().find((w) => w.url().includes('computer-overlay.html'))
  ok(!!overlay, 'the overlay window exists')
  await capture('overlay', { url: 'computer-overlay.html' })
  // Simulate the pointer to verify that only the overlay's controls take clicks.
  await app.evaluate(({ BrowserWindow, screen }) => {
    globalThis.e2ePointer = { x: -99999, y: -99999 }
    screen.getCursorScreenPoint = () => globalThis.e2ePointer
    const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('computer-overlay.html'))
    const ignore = w.setIgnoreMouseEvents.bind(w)
    globalThis.e2eClickThrough = true
    w.setIgnoreMouseEvents = (on, o) => {
      globalThis.e2eClickThrough = on
      ignore(on, o)
    }
  })
  const takes = async () => !(await app.evaluate(() => globalThis.e2eClickThrough))
  const lets = () => app.evaluate(() => globalThis.e2eClickThrough)
  // Windows drops a click on a window that can't be activated.
  ok(
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('computer-overlay.html')).isFocusable()),
    'the overlay can be activated, so Windows keeps a click on it'
  )
  const pointAt = async (box) =>
    app.evaluate(({ BrowserWindow }, box) => {
      const b = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('computer-overlay.html')).getBounds()
      globalThis.e2ePointer = box ? { x: Math.round(b.x + box.x + box.width / 2), y: Math.round(b.y + box.y + box.height / 2) } : { x: b.x + 5, y: b.y + 500 }
    }, box)
  const done = overlay.getByRole('button', { name: 'Done' })
  await pointAt(null)
  await sleep(200)
  ok(await lets(), 'the overlay lets clicks through while the pointer is off the callout')
  await pointAt(await done.boundingBox())
  await until(takes, 'the overlay takes the mouse with the pointer on Done', 2000)
  await pointAt(null)
  await until(lets, 'and lets it go when the pointer leaves', 2000)

  // The callout can be dragged aside, and stays there for the next step.
  const callout = overlay.locator('.callout')
  const from = await callout.boundingBox()
  await overlay.mouse.move(from.x + 40, from.y + 12)
  await overlay.mouse.down()
  await overlay.mouse.move(from.x + 240, from.y + 162, { steps: 6 })
  await overlay.mouse.up()
  const moved = await callout.boundingBox()
  ok(Math.abs(moved.x - from.x - 200) < 2 && Math.abs(moved.y - from.y - 150) < 2, `dragging moves the callout (by ${Math.round(moved.x - from.x)}, ${Math.round(moved.y - from.y)})`)
  await pointAt(await done.boundingBox())
  await until(takes, 'the overlay takes the mouse where the callout now is', 2000)

  // The notch: the chat window isn't focused (it is hidden here), so it says what's happening.
  const notch = overlay.locator('.notch')
  await until(async () => (await notch.count()) === 1 && (await notch.innerText()).includes('Your turn'), 'the notch waits for the user without repeating the lesson')
  await capture('overlay-notch', { url: 'computer-overlay.html' })

  // A delayed handoff phrase cannot follow the lesson to another step or become a new message.
  await composer.fill('Just do it for me')
  await done.click()
  await until(async () => /Step 2 of 3/i.test(await step.innerText()), "the overlay's Done ends the step")
  await composer.press('Enter')
  ok((await composer.inputValue()) === 'Just do it for me' && /Step 2 of 3/i.test(await step.innerText()), 'an outdated lesson answer stays in the draft')
  await composer.fill('')
  await until(async () => (await overlay.locator('.callout p').innerText()) === 'Click Night light', 'the next step shows on the overlay')
  // A hidden window runs the new callout's 6 px rise only as captures force frames.
  await capture('overlay-step-2', { url: 'computer-overlay.html' })
  const next = await callout.boundingBox()
  ok(Math.abs(next.x - moved.x) < 2 && Math.abs(next.y - moved.y) < 2, `the next step keeps the place the callout was dragged to (${JSON.stringify(moved)} vs ${JSON.stringify(next)})`)
  await step.getByRole('button', { name: 'Done' }).click()
  await until(async () => /Step 3 of 3/i.test(await step.innerText()), "the chat's Done ends the step")
  const before = await page.locator('[data-user-text]').count()
  await send('There is no switch for it')
  await until(async () => (await lastReply().innerText()).includes('Night light is on.'), 'a typed message answers the step')
  await until(lets, 'the overlay is click-through again once the steps are over', 2000)
  await until(async () => (await notch.count()) === 0, 'and the notch goes with the reply')
  await sleep(300)
  ok((await lastReply().innerText()).split('Night light is on.').length === 2, 'the reply shows its last line once')
  ok((await page.locator('[data-user-text]').count()) === before, 'the typed answer is not a new message')
  await lastReply().getByText(/Computer/).first().click()
  ok((await lastReply().innerText()).includes('You said “There is no switch for it”'), 'the step line keeps what was typed')
  await capture('show-me-done')

  // The callout's other answers: "Can't find it" (the model asks again), then "Do it for me".
  const calloutSays = async (text) => (await overlay.locator('.callout p').count()) === 1 && (await overlay.locator('.callout p').innerText()) === text
  const clicksBefore = fake('click').length
  await send('Show me how to change the scale')
  await step.waitFor()
  await until(() => calloutSays('Click Scale'), 'the scale step shows on the overlay')
  ok((await lastReply().locator('[data-computer-mode]').innerText()) === 'Showing you', 'the reply shows it is showing you how')
  await capture('mode-chip')
  await overlay.getByRole('button', { name: 'Can’t find it' }).click()
  await lastReply().getByRole('button', { name: /Computer/ }).first().click()
  await until(async () => (await lastReply().innerText()).includes("Couldn't find it"), "Can't find it ends the step, and the step line says so")
  await until(() => calloutSays('Click Scale'), 'the model shows the step again')
  await overlay.getByRole('button', { name: 'Do it for me' }).click()
  await until(async () => (await lastReply().innerText()).includes('Changed the scale.'), 'Do it for me hands over: the reply may act')
  ok(fake('click').length === clicksBefore + 1, 'and its click reached the platform')

  // With no access to the overlay the same controls are reachable by keyboard in the chat.
  await send('Show me how to change the scale')
  await step.getByRole('button', { name: 'Can’t find it' }).press('Enter')
  await lastReply().getByRole('button', { name: /Computer/ }).first().click()
  await until(async () => (await lastReply().innerText()).includes("Couldn't find it"), 'the chat asks for help on this step')
  await step.getByRole('button', { name: 'Do it for me' }).press('Enter')
  await until(async () => (await lastReply().innerText()).includes('Changed the scale.'), 'the chat hands over this step')

  // The mode chip switches a running reply: from showing to doing, mid-step.
  await send('Show me how to pin the tab')
  await step.waitFor()
  await lastReply().locator('[data-computer-mode="teach"]').click()
  await until(async () => (await lastReply().innerText()).includes('Pinned it.'), 'the chip switches the reply to doing it, and the waiting step is handed over')

  // An approval answered from the notch, while the chat is out of sight.
  await send('Delete them once more')
  await card.waitFor()
  const asking = overlay.locator('.notch.asking')
  await until(async () => (await asking.count()) === 1 && (await asking.innerText()).includes('Delete 3 files from Downloads'), 'the notch asks the approval')
  const approve = asking.getByRole('button', { name: 'Approve' })
  ok(await approve.isDisabled(), "the notch's Approve is not armed at once")
  await capture('notch-approval', { url: 'computer-overlay.html' })
  await until(async () => !(await approve.isDisabled()), "and arms after a beat", 2000)
  await approve.click()
  await until(async () => (await lastReply().innerText()).includes('Deleted them.'), "the notch's Approve lets the reply go on")
  ok((await card.count()) === 0, "the chat's card went with it")

  // A click inside the spotlight ends a click step; the spotlight follows the control as it moves.
  await send('Show me how to open settings')
  await step.waitFor()
  await until(() => calloutSays('Click Settings'), 'the settings step shows on the overlay')
  const spotLeft = () => overlay.locator('.spot').evaluate((el) => el.style.left)
  const before2 = await spotLeft()
  await app.evaluate(() => void (globalThis.e2eRect = { x: 700, y: 420, width: 80, height: 30 }))
  await until(async () => (await spotLeft()) !== before2, `the spotlight follows the control (${before2} → moved)`, 3000)
  await app.evaluate(() => {
    globalThis.e2eUserCursor = { x: 710, y: 430 }
    globalThis.e2ePressed = true
  })
  await until(async () => (await lastReply().innerText()).includes('Settings are open.'), 'a click inside the spotlight ends the step', 3000)
  await app.evaluate(() => {
    globalThis.e2eUserCursor = null
    globalThis.e2eRect = undefined
  })

  await send('Please type a lot')
  await until(async () => fake('type').length > 0, 'typing started')
  // Live progress: the tool under way shows in the reply while it runs, with the reply's mode.
  await until(async () => (await lastReply().locator('[data-step-line="now"]').count()) === 1 && (await lastReply().locator('[data-step-line="now"]').innerText()).includes('Typing'), 'the step under way shows live')
  ok((await lastReply().locator('[data-computer-mode]').innerText()) === 'Doing it', 'the reply shows it is doing it')
  await capture('live-step')
  const stop = page.getByRole('button', { name: 'Stop', exact: true })
  await stop.waitFor()
  const atClick = fake('type').length
  // Clicked in the page: Playwright's own click waits for the button to settle first.
  const t0 = Date.now()
  await stop.evaluate((button) => button.click())
  await until(async () => (await lastReply().innerText()).includes('Stopped.'), 'Stop stops the reply')
  await sleep(500)
  // The chunk in flight finishes (this fake can't cut it off; the Windows host can).
  const after = fake('type').length - atClick
  ok(after <= 2, `typing stopped: ${atClick} of 125 chunks before Stop, ${after} after (Stopped shown ${Date.now() - t0 - 500} ms after the click)`)
  ok(!(await shortcutHeld()), 'the Stop shortcut is let go after Stop')

  // Stop in the notch, as from any app.
  await send('Please type a lot')
  await until(async () => (await notch.count()) === 1 && (await notch.innerText()).includes('Typing'), 'the notch shows a reply at work')
  await notch.getByRole('button', { name: 'Stop' }).click()
  await until(async () => (await lastReply().innerText()).includes('Stopped.'), "the notch's Stop stops the reply")
  await until(async () => (await notch.count()) === 0, 'and the notch goes')

  // The hidden overlay gets synthetic input, and the fake platform handles capture and pointAt.
  await app.evaluate(({ screen }) => {
    const b = screen.getPrimaryDisplay().bounds
    globalThis.e2ePointer = { x: b.x + 300, y: b.y + 200 }
  })
  // Point is a row in the composer's + menu; the + itself shows as active while Point is on.
  const addButton = page.locator('[data-add-menu] > button')
  const pointButton = {
    count: async () => {
      await addButton.click()
      const n = await page.locator('[data-add=point]').count()
      await page.keyboard.press('Escape')
      return n
    },
    hover: () => addButton.hover(),
    click: async () => {
      await addButton.click()
      await page.locator('[data-add=point]').click()
    },
    getAttribute: async () => String(await addButton.evaluate((el) => el.classList.contains('active')))
  }
  // Clicks the scripted replies made before; Point must add none.
  const clicksBeforePoint = fake('click').length
  ok((await pointButton.count()) === 1, 'the composer has a Point button while computer use is on')
  await pointButton.hover()
  await sleep(700)
  await capture('point-button')
  const layer = overlay.locator('[data-point]')
  // The names on the draft's attachment chips that came from Point (only the draft's can be removed).
  const draft = () =>
    page.evaluate(() => [...document.querySelectorAll('button[aria-label^="Remove point-"]')].map((b) => b.getAttribute('aria-label').slice('Remove '.length)))
  const pointsOn = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('computer-overlay.html')).getBounds())

  // Started from the chat; hovering shows the control the click would pick.
  await pointButton.click()
  await layer.waitFor()
  ok((await pointButton.getAttribute('aria-pressed')) === 'true', 'the Point button shows Point is on')
  await until(takes, 'the overlay takes every click while pointing', 2000)
  const primary = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds)
  ok(JSON.stringify(await pointsOn()) === JSON.stringify(primary), 'the overlay covers the display under the pointer')
  await capture('point-idle', { url: 'computer-overlay.html' })
  ok(await overlay.locator('.hint').isVisible(), 'Point explains how to mark a spot or a box')
  await overlay.mouse.move(300, 200)
  await overlay.mouse.move(460, 318, { steps: 4 })
  const highlight = overlay.locator('.control')
  await until(async () => (await highlight.count()) === 1, 'hovering highlights the control under the pointer')
  ok((await overlay.locator('.tag').innerText()) === 'Button · Save', 'and names it')
  await capture('point-hover', { url: 'computer-overlay.html' })
  await overlay.mouse.move(700, 600, { steps: 3 })
  await until(async () => (await highlight.count()) === 0, 'the highlight goes when the pointer leaves the control')

  await overlay.keyboard.press('Escape')
  await until(async () => (await layer.count()) === 0, 'Esc cancels Point')
  await until(async () => (await pointButton.getAttribute('aria-pressed')) === 'false', 'and the chat shows it ended')
  await until(lets, 'the overlay is click-through again', 2000)
  ok((await draft()).length === 0, 'a cancelled Point adds nothing')

  // The shortcut starts it; a second start (the notch's Point) while one is on changes nothing; the button cancels.
  await composer.focus()
  await page.keyboard.press('Control+p')
  await layer.waitFor()
  await overlay.evaluate(() => window.computerOverlay.press('point'))
  await sleep(200)
  ok((await layer.count()) === 1 && (await pointButton.getAttribute('aria-pressed')) === 'true', 'a second Point while one is on is ignored')
  await pointButton.click()
  await until(async () => (await layer.count()) === 0, "the chat's Point button cancels the one under way")

  // A click on the control: the marked image and its note go into the draft.
  await pointButton.click()
  await layer.waitFor()
  await overlay.mouse.move(455, 316, { steps: 3 })
  await until(async () => (await highlight.count()) === 1, 'the control is highlighted again')
  const fakeCaptures = fake('capture').length
  await overlay.mouse.down()
  await overlay.mouse.up()
  await until(async () => (await draft()).length === 2, 'a click adds an image and a note to the draft')
  ok(fake('capture').length === fakeCaptures + 1, 'the screen was captured once (by the fake platform)')
  ok((await layer.count()) === 0 && (await pointButton.getAttribute('aria-pressed')) === 'false', 'Point ends with the click')
  const names = await draft()
  ok(names.some((n) => /^point-\d{6}\.png$/.test(n)) && names.some((n) => /^point-\d{6}\.md$/.test(n)), `the chips are the image and the note (${names.join(', ')})`)
  // The chip's thumbnail comes over attachment://, streamed from the file: whole, in part (a
  // range, as media asks), and marked as safe to keep.
  const thumb = () => page.evaluate(() => [...document.querySelectorAll('img')].filter((i) => i.src.startsWith('attachment://')).map((i) => ({ src: i.src, width: i.naturalWidth }))[0])
  await until(async () => ((await thumb())?.width ?? 0) > 0, "the image chip's thumbnail loads over attachment://")
  const served = await app.evaluate(async ({ net }, url) => {
    const whole = await net.fetch(url)
    const part = await net.fetch(url, { headers: { range: 'bytes=1-3' } })
    const missing = await net.fetch('attachment://no-such-id/')
    return {
      status: whole.status,
      type: whole.headers.get('content-type'),
      cache: whole.headers.get('cache-control'),
      bytes: (await whole.arrayBuffer()).byteLength,
      partStatus: part.status,
      part: Buffer.from(await part.arrayBuffer()).toString(),
      range: part.headers.get('content-range'),
      missing: missing.status
    }
  }, (await thumb()).src)
  ok(served.status === 200 && served.type === 'image/png' && /immutable/.test(served.cache ?? ''), `attachment:// answers with the file's type and a cache header (${JSON.stringify(served)})`)
  ok(served.partStatus === 206 && served.part === 'PNG' && served.missing === 404, 'a range gets that part of the file, and an unknown id is not found')
  // The image itself, as saved for the message: a PNG of the area around the control (360x220
  // DIPs at least), in the display's own pixels. Copied out for looking at.
  const scale = await app.evaluate(({ screen }) => (process.platform === 'win32' ? screen.getPrimaryDisplay().scaleFactor : 1))
  const factor = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().scaleFactor)
  const saved = readdirSync(join(data, 'attachments')).filter((f) => f.endsWith('.png')).map((f) => join(data, 'attachments', f))
  ok(saved.length === 1, 'one image was saved')
  const png = readFileSync(saved[0])
  ok(served.bytes === png.length && served.range === `bytes 1-3/${png.length}`, 'the whole file is what attachment:// serves')
  const size = { w: png.readUInt32BE(16), h: png.readUInt32BE(20) }
  ok(png.subarray(1, 4).toString() === 'PNG' && Math.abs(size.w - 360 * factor) <= 2 && Math.abs(size.h - 220 * factor) <= 2, `the image is the marked crop (${size.w}x${size.h})`)
  writeFileSync(join(outDir, 'point-attached.png'), png)
  await capture('point-chips')

  // Sent, the model gets the note: the scripted model echoes it back.
  await send('What is this?')
  await until(async () => (await lastReply().innerText()).includes('Point note:'), 'the model gets the note with the message')
  const echoed = await lastReply().innerText()
  ok(echoed.includes('Control there: Button "Save"'), 'the note names the picked control')
  ok(echoed.includes('Images: 1'), 'and the marked image goes with it')
  // The fake screenshot is 1920x1080 at 0,0, captured to 1024x576, as look_at_screen's would be on a 1920x1080 monitor.
  const m = /Point: (\d+), (\d+)/.exec(echoed)
  ok(!!m, `the note gives the point in screenshot pixels (${m?.[0]})`)
  const w = primary.width * scale
  const k = Math.min(1, 1024 / w)
  const expect = { x: Math.round(455 * scale * k), y: Math.round(316 * scale * k) }
  ok(Math.abs(Number(m[1]) - expect.x) <= 1 && Math.abs(Number(m[2]) - expect.y) <= 1, `in the same pixels the tools take (expected ${expect.x}, ${expect.y})`)
  ok(fake('click').length === clicksBeforePoint, 'Point itself never clicked anything')

  // A dragged box, and removing one of its chips removes both.
  await pointButton.click()
  await layer.waitFor()
  await overlay.mouse.move(360, 260)
  await overlay.mouse.down()
  await overlay.mouse.move(700, 420, { steps: 6 })
  ok((await overlay.locator('.box').count()) === 1, 'dragging draws a box')
  await capture('point-box', { url: 'computer-overlay.html' })
  await overlay.mouse.up()
  await until(async () => (await draft()).length === 2, 'a box adds an image and a note')
  const notes = readdirSync(join(data, 'attachments')).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(data, 'attachments', f), 'utf8'))
  const boxNote = notes.find((n) => n.includes('marked a box'))
  ok(!!boxNote && /- Box: \d+, \d+ to \d+, \d+/.test(boxNote) && !boxNote.includes('Control there'), 'the box note gives the box, not a control')
  writeFileSync(join(outDir, 'point-box-note.md'), boxNote ?? '')
  writeFileSync(join(outDir, 'point-note.md'), notes.find((n) => n.includes('pointed at a control')) ?? '')
  await page.locator('.max-w-36', { hasText: /\.png$/ }).first().hover()
  await page.getByRole('button', { name: /^Remove point-\d+\.png$/ }).click()
  await sleep(500)
  const left = await draft()
  ok(left.length === 0, `removing a Point's image removes its note too (left: ${left.join(', ') || 'none'})`)
  ok(!kit.errors.some((e) => e.includes('TypeError')), 'no renderer exceptions on a stale or closing card')
  const overlayGot = [...new Set(await app.evaluate(() => globalThis.overlayGot))]
  ok(overlayGot.length > 0 && overlayGot.every((c) => c.startsWith('computer-overlay:')), `the overlay's window was sent only its own messages, none of the chat's (${overlayGot.join(', ')})`)
} finally {
  await app.close()
}
ok(fake('dispose').length === 1, 'quitting disposed the platform once')
console.log(`E2E passed. Captures in ${outDir}`)
