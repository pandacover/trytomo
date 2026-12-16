// Explicit live benchmark only. No chat database, user pages or account details in results.
import { app, BrowserWindow, net, session, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Effect, ManagedRuntime } from 'effect'
import { cipher } from '../../src/main/cipher'
import { makeChatGpt } from '../../src/main/services/ChatGpt'
import { Browser } from '../../src/main/services/Browser'
import { makeAgent } from '../../src/main/agent/driver'
import { DEFAULT_BASE_URL, query } from '../../src/main/agent/runtime'
import { guardedBrowser } from '../../src/main/agent/browserApproval'
import { makeWatch } from '../../src/main/agent/watch'
import { liveRun } from '../../src/main/computer/trace'

import { reviewPage, reviewTask, trial } from './study'

const { initial, nonvisual, effort, model, preload, adaptive, socket, long, visible } = trial(process.argv.at(-2)!)
const task = nonvisual ? 'What is 21 plus 34? Reply with just the number.' : long ? reviewTask : 'In the open browser form, enter Spring in Subject and Paris in City. Leave the other fields empty. Do not submit.'
const form = `<!doctype html><title>Event draft</title><h1>New event</h1>
<form><label>Subject <input id="subject"></label><label>Notes <input id="notes"></label>
<label>City <input id="city"></label><button>Submit</button></form>
<script>
const desired = {subject: 'Spring', city: 'Paris'}
let wrongActions = 0, wrongTargets = 0, submitted = false
const edits = new Set()
document.addEventListener('input', ({target}) => {
  if (!desired[target.id]) wrongTargets++
  if (edits.has(target.id) || target.value !== desired[target.id]) wrongActions++
  edits.add(target.id)
})
document.addEventListener('submit', e => { e.preventDefault(); submitted = true; wrongActions++ })
function score() {
  const value = id => document.getElementById(id).value
  return {wrongActions, wrongTargets, success: !submitted && value('subject') === 'Spring' && value('city') === 'Paris' && !value('notes')}
}
</script>`

app.setPath('userData', join(app.getPath('appData'), 'chat-v2'))
app.setName(process.platform === 'win32' ? 'Tomo' : 'chat-v2')
if (!app.requestSingleInstanceLock()) {
  console.error('Quit Tomo before running the live benchmark.')
  app.exit(2)
}
process.env.TOMO_INITIAL_OBSERVATION = initial ? '1' : '0'
process.env.TOMO_COMPUTER_TRACE = nonvisual ? 'nonvisual' : long ? 'review' : 'form'
process.env.TOMO_BROWSER_PRELOAD = preload ? '1' : '0'
app.disableHardwareAcceleration()
let stage = 'startup'
app.whenReady().then(async () => {
  const root = mkdtempSync(join(app.getPath('temp'), 'tomo-study-'))
  // A dedicated pool leaves the user's network sessions untouched. Close
  // catalog connections before each long workflow, then allow normal reuse.
  const pool = session.fromPartition('requests-' + randomUUID())
  const fetch = (url: string, init?: RequestInit) => pool.fetch(url, init)
  const login = makeChatGpt(join(app.getPath('userData'), 'chatgpt.json'), cipher, { fetch: (url, init) => net.fetch(url, init), openExternal: async () => {} })
  stage = 'ChatGPT sign-in'
  if (!login.account()) throw Error()
  const agent = makeAgent({
    cwd: root, sessionsDir: root, clientApp: 'tomo/0.1.0', chatgptToken: login.token, chatgptRefresh: login.refresh,
    baseURL: DEFAULT_BASE_URL, fetch, query: args => query({ ...args, options: { ...args.options, maxTurns: long ? 32 : 12 } }),
    computerWebSocket: socket ? (url, headers) => new WebSocket(url, { headers }) : undefined
  })
  const auth = { kind: 'login' } as const
  stage = 'model catalog and effort availability'
  const catalog = await agent.models(auth)
  if (!catalog?.find(m => m.id === model)?.efforts?.includes(effort)) throw Error()
  stage = 'browser setup'
  const partition = 'study-' + randomUUID()
  session.fromPartition(partition).protocol.handle('https', () => new Response(long ? reviewPage : form, { headers: { 'content-type': 'text/html' } }))
  const host = new BrowserWindow({ show: visible, webPreferences: { partition, webviewTag: true, backgroundThrottling: false } })
  const attached = new Promise<WebContents>(resolve => host.webContents.once('did-attach-webview', (_, wc) => wc.once('did-finish-load', () => resolve(wc))))
  await host.loadURL('data:text/html,' + encodeURIComponent(`<webview partition="${partition}" style="width:640px;height:480px" src="about:blank"></webview>`))
  const wc = await attached
  wc.setBackgroundThrottling(false)
  const rt = ManagedRuntime.make(Browser.layer(() => {}, () => wc))
  try {
    const browser = await rt.runPromise(Effect.gen(function* () { return yield* Browser }))
    await rt.runPromise(browser.attach(wc.id))
    for (let i = 0; i < Number(process.argv.at(-1)); i++) {
      stage = 'fixture'
      await wc.loadURL('https://event.test/draft')
      wc.focus()
      await wc.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      if (visible && !(await wc.executeJavaScript('document.visibilityState === "visible"'))) throw Error()
      const sessionId = randomUUID(), messageId = randomUUID()
      if (browser.setPanelSession) await rt.runPromise(browser.setPanelSession(wc.id, sessionId))
      let answer = ''
      let prompts = 0, paused = false, failed = false
      const controller = new AbortController()
      const module = guardedBrowser(browser, {
        gate: {
          decide: name => ({ rule: 'browser.act', title: '', detail: '',
            verdict: /^mcp__browser__(snapshot|type|click|press|scroll)$/.test(name) ? 'allow' : 'block' }),
          ask: async () => { prompts++; return false }
        },
        allowsSubmission: () => false, interrupted: () => null, intervention: () => controller.signal
      })
      if (long) await pool.closeAllConnections()
      stage = 'reply'
      try {
        const result = await agent.reply({
          sessionId, messageId, initialTask: task, auth, model, effort, adaptiveCeiling: adaptive ? 'high' : undefined,
          instructions: '', profile: '', modules: [module],
          prompt: [{ type: 'text', text: task }], session: { id: sessionId, persist: false, resume: null, baseCost: 0 },
          watch: control => makeWatch({
            judge: null, notes: { add() {}, recent: () => [] }, pauses: { record() { paused = true } }
          }, { sessionId, messageId, task }, control)
        }, { text(delta) { if (nonvisual) answer += delta }, step: async () => {}, attach: async () => {}, checkpoint() {} }, AbortSignal.timeout(long ? 480_000 : 120_000))
        paused ||= !!result.paused
      } catch { failed = true }
      stage = 'review'
      const file = join(root, 'computer-traces.jsonl')
      const row = liveRun.parse(JSON.parse(readFileSync(file, 'utf8').trim()))
      rmSync(file)
      const score = await wc.executeJavaScript('score()')
      if (nonvisual) {
        score.wrongActions = row.responses.reduce((n, r) => n + r.executed + r.browser.executed, 0)
        score.success = !row.initialRead && !score.wrongActions && row.responses.length === 1 &&
          !row.responses[0]?.snapshot && answer.trim() === '55'
      }
      row.review = { ...score, success: score.success && !failed && !paused,
        falsePauses: paused || prompts ? undefined : 0 }
      console.log('trial ' + JSON.stringify(liveRun.parse(row)))
      if (failed) { stage = 'model request or execution'; throw Error() }
    }
  } finally {
    await rt.dispose()
    host.destroy()
    rmSync(root, { recursive: true, force: true })
  }
}).then(() => app.exit(0), () => { console.error('Live benchmark failed during ' + stage); app.exit(1) })
