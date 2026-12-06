// What the Electron smoke runners (test/*/smoke.mjs, test/*/e2e.mjs, test/computer/render-chat.mjs)
// share: reading `<playwright-core dir> [outDir]`, bundling the scripted model (and fake computer)
// for CHAT_V2_FAKE_QUERY / CHAT_V2_FAKE_COMPUTER, a fresh data folder with its config.json, the
// built app launched hidden (CHAT_V2_HEADLESS / TOMO_HEADLESS) with its output kept, and the checks
// and captures every runner makes.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scripts = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

/**
 * Sets a run up (nothing is launched yet, so a runner can seed `data` first).
 * - `script`: the runner's path, for the usage line; `usage`: what follows the playwright dir.
 * - `name`: the temp folder's prefix and, unless `outDir` is required (`name` unset), the default outDir.
 * - `query` / `computer`: the .ts modules (from the repo root) bundled for the fake model and computer.
 * - `config`: the data folder's config.json (null for none); `wait`: until's default timeout.
 * - `repo`: the checkout whose build runs (default this one); `soft`: a failed check is counted,
 *   not thrown (the runner reads `failed` at the end); `explain`: more to say when an until times out.
 */
export const smoke = ({ script, usage = '[outDir]', name, query, computer, config = { titleModel: '', memoryModel: '' }, wait = 10_000, repo = scripts, soft = false, explain }) => {
  const [pwDir, outDir = name && join(tmpdir(), name), ...args] = process.argv.slice(2)
  if (!pwDir || !outDir) throw new Error(`usage: node ${script} <playwright-core dir> ${usage}`)
  const pw = require(resolve(pwDir))
  mkdirSync(outDir, { recursive: true })
  const work = mkdtempSync(join(tmpdir(), `${name ?? 'tomo-smoke'}-`))
  const bun = (what, ...argv) => {
    // Run from this checkout's root, so a runner's script paths work from any folder.
    if (spawnSync('bun', argv, { stdio: 'inherit', shell: true, cwd: scripts }).status !== 0) throw new Error(`${what} failed`)
  }
  const bundle = (src) => {
    if (!src) return undefined
    const out = join(work, src.replace(/^.*[\\/]/, '').replace(/\.ts$/, '.cjs'))
    bun(`bundling ${src}`, 'build', join(scripts, src), '--target=node', '--format=cjs', '--external=electron', `--outfile=${out}`)
    return out
  }
  const fakes = { CHAT_V2_FAKE_QUERY: bundle(query), CHAT_V2_FAKE_COMPUTER: bundle(computer) }
  const data = join(work, 'data')
  mkdirSync(data)
  if (config) writeFileSync(join(data, 'config.json'), JSON.stringify(config))

  const kit = { pw, repo, outDir, args, work, data, log: [], errors: [], failed: false, app: null, page: null }
  const ok = (cond, what) => {
    if (!cond && soft) kit.failed = true
    else if (!cond) throw new Error(`FAILED: ${what}\n--- app output ---\n${kit.log.slice(-60).join('\n')}`)
    console.log(`${cond ? 'ok' : 'FAILED'}: ${what}`)
    return cond
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  /** Waits for `f` to be true (a throw counts as not yet), then says so; fails at `ms`. */
  const until = async (f, what, ms = wait) => {
    const t0 = Date.now()
    let last
    while (!(await Promise.resolve().then(f).catch((e) => ((last = e), false)))) {
      if (Date.now() - t0 > ms) {
        const more = [last && `last error: ${String(last).split('\n')[0]}`, explain && (await explain().catch(() => ''))].filter(Boolean)
        return ok(false, [what, ...more].join('\n'))
      }
      await sleep(60)
    }
    return ok(true, what)
  }
  /** Launches the built app on `data`, hidden, with `env` on top; the chat window is `page`. */
  const launch = async (env = {}) => {
    const full = { ...process.env, CHAT_V2_HEADLESS: '1', TOMO_HEADLESS: '1', ...fakes, ...env }
    delete full.ELECTRON_RUN_AS_NODE
    for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k]
    const app = await pw._electron.launch({ executablePath: require(join(repo, 'node_modules/electron')), args: [repo, `--user-data-dir=${data}`], env: full })
    for (const s of [app.process().stdout, app.process().stderr]) s.on('data', (d) => kit.log.push(...d.toString().split('\n').filter(Boolean)))
    let page = await app.firstWindow()
    for (const w of app.windows()) if (w.url().includes('index.html')) page = w
    page.on('pageerror', (e) => kit.errors.push(String(e)))
    page.on('console', (m) => m.type() === 'error' && kit.errors.push(m.text()))
    Object.assign(kit, { app, page })
    return { app, page }
  }
  /** Captures of a window (the chat by default): a hidden window paints only when captured, a frame behind. */
  const frames = async (n = 6, url = 'index.html') => {
    for (let i = 0; i < n; i++) {
      await kit.app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(url))?.webContents.capturePage(), url).catch(() => null)
      await sleep(120)
    }
  }
  /** `<outDir>/<name>.png`, of the window or `clip` of it, once `settle` captures have let transitions run. */
  const capture = async (name, { url = 'index.html', clip, settle = 6, tries = 3 } = {}) => {
    try {
      await frames(settle, url)
      const png = await kit.app.evaluate(async ({ BrowserWindow }, { url, clip }) => (await BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(url)).webContents.capturePage(clip)).toPNG().toString('base64'), { url, clip })
      writeFileSync(join(outDir, `${name}.png`), Buffer.from(png, 'base64'))
    } catch (e) {
      // The hidden window's compositor sometimes isn't ready for the first capture.
      if (tries > 1) return capture(name, { url, clip, settle, tries: tries - 1 })
      console.log(`(no capture of ${name}: ${String(e).split('\n')[0]})`)
    }
  }
  /** `<name>-light.png` and `<name>-dark.png`: the element at `selector` (with a margin), or the window. */
  const shots = async (name, selector, page = kit.page) => {
    for (const t of ['light', 'dark']) {
      await page.evaluate((t) => (document.documentElement.dataset.theme = t), t)
      await page.mouse.move(2, 2)
      await frames()
      const b = selector ? await page.locator(selector).first().boundingBox() : null
      const clip = b ? { x: Math.max(0, Math.round(b.x - 16)), y: Math.max(0, Math.round(b.y - 16)), width: Math.round(b.width + 32), height: Math.round(b.height + 32) } : undefined
      await capture(`${name}-${t}`, { clip, settle: 0 })
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  }
  /** Light or dark, from Settings › Appearance (the theme's only home). */
  const setTheme = async (name, page = kit.page) => {
    await page.keyboard.press('Control+,')
    await page.locator('nav[aria-label="Settings sections"]').getByRole('button', { name: 'Appearance' }).click()
    await page.locator('#settings-appearance').getByRole('radio', { name }).click()
    await page.keyboard.press('Escape')
    await page.locator('#settings-appearance').waitFor({ state: 'detached' })
    await sleep(300)
  }
  return Object.assign(kit, { ok, sleep, until, launch, frames, capture, shots, setTheme, bun })
}
