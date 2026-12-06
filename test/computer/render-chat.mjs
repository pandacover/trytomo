// Renders the chat's computer-use parts in the hidden app, as close-ups, for judging looks: the
// Computer switch and Point button, the live step line, the Stop hint and mode chip, a finished
// run with a failed step (folded and open), a denied approval, the approval card (arming, armed),
// the Show-me card, and Point's chips. Also frame sequences across changes (a run's line moving
// from step to step and landing, pauses with no tool running before the first step, the approval
// card arming and leaving, a Show-me step moving on), with the step list's box per frame in
// sequences.json, to catch flicker and layout shift. It fails if a wait main sends again (a new
// object, the same approval) restarts or undoes the card's arming (arm-checks). A
// scripted model (polish-query.ts) and a fake platform (polish-platform.ts): nothing reaches the
// desktop.
//
//   bun run build
//   node test/computer/render-chat.mjs <playwright-core dir> <outDir> [light|dark] [scale]
// Scale 2 is a page zoom of 2 (as on a 200% display): the chat lays out in half the window's
// pixels and rasterises at twice the density.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { smoke } from '../smoke-kit.mjs'

const kit = smoke({
  script: 'test/computer/render-chat.mjs',
  usage: '<outDir> [light|dark] [scale]',
  query: 'test/computer/polish-query.ts',
  computer: 'test/computer/polish-platform.ts',
  wait: 15_000,
  // CV2_REPO renders another checkout's build (e.g. the commit before a change) with these scripts.
  repo: process.env.CV2_REPO && resolve(process.env.CV2_REPO)
})
const { outDir, sleep, until, setTheme } = kit
const [theme = 'light', scale = '1'] = kit.args
const { app, page } = await kit.launch()

/** A capture of part of the chat window (DIPs). The hidden window paints only when captured. */
const grab = (rect, settle = true) =>
  app.evaluate(
    async ({ BrowserWindow }, { rect, settle, scale }) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'))
      // Rects are the page's CSS pixels; zoomed, the window's pixels are `scale` times that.
      const shoot = async () => {
        for (let i = 0; ; i++) {
          try {
            return await w.webContents.capturePage({ x: rect.x * scale, y: rect.y * scale, width: rect.width * scale, height: rect.height * scale })
          } catch (e) {
            if (i > 8) throw e
            await new Promise((r) => setTimeout(r, 200))
          }
        }
      }
      if (settle) {
        for (let i = 0; i < 6; i++) {
          await shoot()
          await new Promise((r) => setTimeout(r, 150))
        }
        await shoot()
        await new Promise((r) => setTimeout(r, 300))
      }
      return (await shoot()).toPNG().toString('base64')
    },
    { rect, settle, scale: Number(scale) }
  )
const save = (name, b64) => writeFileSync(join(outDir, `${name}.png`), Buffer.from(b64, 'base64'))
/** Brings a part to the middle of the chat (not under the composer) before it is measured. */
const reveal = async (locator) => {
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await sleep(300)
}
const around = async (locator, pad = 12, extra = {}) => {
  const b = await locator.boundingBox()
  return {
    x: Math.max(0, Math.floor(b.x - pad)),
    y: Math.max(0, Math.floor(b.y - pad - (extra.top ?? 0))),
    width: Math.ceil(b.width + pad * 2),
    height: Math.ceil(b.height + pad * 2 + (extra.top ?? 0) + (extra.bottom ?? 0))
  }
}
const shot = async (name, locator, pad, extra) => {
  if (!extra?.keep) await reveal(locator)
  // Measured once its transitions have run (they advance only as captures force frames).
  await grab({ x: 0, y: 0, width: 8, height: 8 })
  save(name, await grab(await around(locator, pad, extra)))
}

const sequences = {}
/** Frames of `rect` every `every` ms (each capture forces a frame), with what `probe` reads from the page. */
const sequence = async (name, rect, frames, every, probe, start) => {
  const dir = join(outDir, `seq-${name}`)
  mkdirSync(dir, { recursive: true })
  const out = []
  const t0 = Date.now()
  if (start) await start()
  for (let i = 0; i < frames; i++) {
    save(join(`seq-${name}`, String(i).padStart(3, '0')), await grab(rect, false))
    out.push({ i, t: Date.now() - t0, ...(await probe()) })
    await sleep(every)
  }
  sequences[name] = out
}

await page.waitForSelector('textarea')
const composer = page.locator('textarea').first()
const send = async (text) => {
  await composer.fill(text)
  await composer.press('Enter')
}
const lastReply = () => page.locator('[data-reply-scope]').last()
const box = page.locator('div.rounded-lg.bg-surface').filter({ has: page.locator('button[aria-expanded]', { hasText: /^\s*(Computer|Browser)/ }) }).last()

try {
  // The zoom is always set: Chromium keeps one per origin, so a scale-2 run's could carry over.
  await app.evaluate(({ BrowserWindow }, k) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'))
    if (k !== 1) w.setSize(1600, 1000)
    w.webContents.setZoomFactor(k)
  }, Number(scale))
  await sleep(400)
  await setTheme(theme === 'dark' ? 'Dark' : 'Light')
  await sleep(400)
  const footer = page.locator('textarea').locator('xpath=ancestor::div[contains(@class,"rounded-lg")][1]')
  await shot('composer-off', footer, 10, { keep: true })
  await page.getByRole('switch', { name: 'Computer' }).click()
  await page.getByRole('switch', { name: 'Computer', checked: true }).waitFor()
  await shot('composer-on', footer, 10, { keep: true })
  await page.getByRole('button', { name: 'Point', exact: true }).hover()
  await sleep(700)
  await shot('composer-point-tip', footer, 10, { top: 40, keep: true })
  await page.mouse.move(5, 5)

  // A paced run: the line moves from step to step, one fails, and the reply ends.
  await send('Please do a slow run')
  await box.waitFor()
  const stepProbe = async () =>
    page.evaluate(() => {
      const line = [...document.querySelectorAll('[data-step-line]')].at(-1)
      const list = line?.closest('.rounded-lg')
      const r = list?.getBoundingClientRect()
      return {
        line: line?.getAttribute('data-step-line'),
        text: line?.innerText,
        layers: line?.children.length ?? 0,
        list: r ? { y: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width) } : null
      }
    })
  const runRect = await around(lastReply(), 8, { bottom: 50 })
  await sequence('run', { ...runRect, height: 110 }, 90, 40, stepProbe)
  await until(async () => (await lastReply().innerText()).includes('report file was not there'), 'the slow run ends')
  await sleep(600)
  await shot('run-done-folded', box, 10, { bottom: 40 })
  await lastReply().getByText(/Computer/).first().click()
  await sleep(500)
  await shot('run-done-open', box, 10)

  // Live: catch the line while it types, with the Stop hint and the mode chip under it.
  await send('Please do a slow run')
  await until(async () => (await lastReply().locator('[data-step-line="now"]').count()) === 1 && (await lastReply().locator('[data-step-line="now"]').innerText()).includes('Type'), 'typing shows live', 20_000)
  await shot('run-live', box, 10, { bottom: 34 })
  await lastReply().getByText(/Computer/).first().click()
  await sleep(200)
  await shot('run-live-open', box, 10, { bottom: 34 })
  await until(async () => (await lastReply().innerText()).includes('report file was not there'), 'the second run ends', 20_000)

  // Pauses with no tool running before the first step: the Computer line stays up throughout,
  // never swapped for "Thinking" and back.
  await send('Please do a pause run')
  await until(async () => (await lastReply().locator('[data-step-line]').count()) > 0, 'the pause run starts')
  const pauseProbe = async () =>
    lastReply().evaluate((el) => ({
      thinking: !!el.querySelector('.thinking'),
      line: el.querySelector('[data-step-line]')?.innerText ?? null,
      layers: el.querySelector('[data-step-line]')?.children.length ?? 0
    }))
  const pauseRect = await around(lastReply(), 8, { bottom: 50 })
  await sequence('pause', { ...pauseRect, height: 110 }, 40, 40, pauseProbe)
  await until(async () => (await lastReply().innerText()).includes('Clicked it.'), 'the pause run ends')

  // The approval: arming, armed, and leaving.
  await send('Delete the old files')
  const card = page.locator('[data-computer-wait="approval"]:not([inert])')
  await card.waitFor()
  await reveal(card)
  const cardRect = await around(card, 12, { bottom: 40 })
  const cardProbe = async () => page.evaluate(() => ({ cards: document.querySelectorAll('[data-computer-wait]').length }))
  await sequence('approval-arming', cardRect, 14, 50, cardProbe)
  await shot('approval-armed', card, 12, { bottom: 40 })
  await reveal(card)
  const leaving = await around(lastReply(), 8, { bottom: 60 })
  await sequence('approval-leaves', { ...leaving, y: Math.max(0, leaving.y - 40), height: leaving.height + 120 }, 14, 50, stepProbe, () =>
    card.getByRole('button', { name: /Approve/ }).click()
  )
  await until(async () => (await lastReply().innerText()).includes('Deleted them.'), 'approved')

  // Denied: a neutral step, not a failure. First, the card's arming: main sends the wait again on
  // other changes (a new object each time); that must neither restart arming nor disarm Approve.
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'))
    const send = w.webContents.send.bind(w.webContents)
    w.webContents.send = (channel, payload) => {
      if (channel === 'chat:event' && payload?.type === 'computer') globalThis.renderChatWait = payload.waiting
      return send(channel, payload)
    }
  })
  const pushWait = () =>
    app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html'))
      w.webContents.send('chat:event', { type: 'computer', waiting: { ...globalThis.renderChatWait } })
    })
  const approveArmed = () => card.evaluate((el) => {
    const b = [...el.querySelectorAll('button')].find((b) => b.textContent.includes('Approve'))
    return !!b && !b.disabled && !b.querySelector('.cu-fill')
  })
  await send('Delete them again')
  await card.waitFor()
  const t0 = Date.now()
  await sleep(300)
  await pushWait()
  await sleep(Math.max(0, t0 + 700 + 150 - Date.now()))
  const armChecks = [{ pushAfter: 300, checkedAt: Date.now() - t0, armed: await approveArmed() }]
  await pushWait()
  await sleep(150)
  armChecks.push({ pushAfter: Date.now() - t0 - 150, checkedAt: Date.now() - t0, armed: await approveArmed() })
  sequences['arm-checks'] = armChecks
  await card.getByRole('button', { name: /Deny/ }).click()
  await until(async () => (await lastReply().innerText()).includes('Left them alone.'), 'denied')
  await sleep(400)
  await lastReply().getByText(/Computer/).first().click()
  await sleep(500)
  await shot('denied-open', box, 10)

  // Show me: the step card, moving on to step 2.
  await send('show me how to turn on night light')
  const step = page.locator('[data-computer-wait="teach"]:not([inert])')
  await step.waitFor()
  await shot('show-me-card', step, 12, { bottom: 40 })
  await reveal(step)
  const stepRect = await around(step, 12, { bottom: 60 })
  await sequence('show-me-next', stepRect, 14, 50, cardProbe, () => step.getByRole('button', { name: 'Done' }).click())
  await until(async () => (await step.innerText()).includes('Step 2 of 2'), 'step 2')
  await step.getByRole('button', { name: 'Done' }).click()
  await until(async () => (await lastReply().innerText()).includes('Night light is on.'), 'the lesson ends')

  // Point: a click on the fake Save control adds the image and its note as chips.
  await page.getByRole('button', { name: 'Point', exact: true }).click()
  const overlay = app.windows().find((w) => w.url().includes('computer-overlay.html'))
  await overlay.locator('[data-point]').waitFor()
  await app.evaluate(({ screen }) => {
    const b = screen.getPrimaryDisplay().bounds
    globalThis.e2ePointer = { x: b.x + 300, y: b.y + 200 }
  })
  await overlay.mouse.move(455, 316, { steps: 3 })
  await sleep(300)
  await overlay.mouse.down()
  await overlay.mouse.up()
  await until(async () => (await page.locator('button[aria-label^="Remove point-"]').count()) === 2, 'the Point chips')
  await sleep(600)
  await shot('composer-point-chips', footer, 10, { keep: true })
} finally {
  writeFileSync(join(outDir, 'sequences.json'), JSON.stringify(sequences, null, 1))
  await app.close()
}
const rearmed = (sequences['arm-checks'] ?? []).filter((c) => !c.armed)
if (rearmed.length) throw new Error(`a pushed wait re-armed the card's Approve: ${JSON.stringify(rearmed)}`)
console.log(`Rendered the chat's computer-use parts (${theme}, @${scale}x) to ${outDir}`)
