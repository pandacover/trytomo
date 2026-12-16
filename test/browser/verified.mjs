// bun test/browser/verified.mjs — hidden local webview, temporary profile, no model or network.
// Add --bench for an unthrottled, visible local comparison of two-field drafts.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ManagedRuntime } from 'effect'
import { Browser } from '../../src/main/services/Browser'

const bench = process.argv.includes('--bench')
if (!process.versions.electron) {
  const dir = mkdtempSync(join(tmpdir(), 'tomo-browser-check-'))
  try {
    const bundle = join(dir, 'verified.cjs')
    const built = spawnSync('bun', ['build', process.argv[1], '--target=node', '--format=cjs', '--external=electron', '--outfile', bundle], { stdio: 'inherit' })
    assert.equal(built.status, 0)
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const run = spawnSync(require('electron'), ['--disable-gpu', bundle, ...(bench ? ['--bench'] : []), dir], { env, stdio: 'inherit', timeout: bench ? 120000 : 30000 })
    if (run.error) throw run.error
    process.exitCode = run.status ?? 1
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
} else {
  const { app, BrowserWindow, webContents } = require('electron')
  const dir = process.argv.at(-1)
  app.setPath('userData', dir)
  app.whenReady().then(async () => {
    writeFileSync(join(dir, 'host.html'), '<webview style="width:740px;height:500px" src="about:blank"></webview>')
    const host = new BrowserWindow({ show: false, webPreferences: { webviewTag: true } })
    const attached = once(host.webContents, 'did-attach-webview')
    await host.loadFile(join(dir, 'host.html'))
    const [, wc] = await attached
    const rt = ManagedRuntime.make(Browser.layer(() => {}, (id) => webContents.fromId(id)))
    try {
      const b = await rt.runPromise(Browser)
      const run = (effect) => rt.runPromise(effect)
      await run(b.attach(wc.id))
      await run(b.shown(false))
      const js = (code) => wc.mainFrame.executeJavaScript(code)
      const ref = (snap, label) => {
        const line = snap.elements.split('\n').find(line => line.includes('"' + label + '"'))
        assert.ok(line, 'Expected control ' + label)
        return /^\[([^\]]+)\]/.exec(line)[1]
      }
      const fixture = `<!doctype html><title>Draft</title>
        <main><div aria-label="Account Alice" data-account="alice">Alice</div>
        <form id="draftForm">
          <input aria-label="Recipient" value="one@example.test">
          <input aria-label="Amount" value="12">
          <input aria-label="Subject" value="First">
          <button type="button">Draft</button>
          <button type="submit">Send</button>
        </form>
        <input form="draftForm" aria-label="Copy" value="cc@example.test"></main>
        <script>
          const main = document.querySelector('main')
          const template = main.innerHTML
          let form, recipient, amount, subject, draft, send
          function restore() {
            document.onmousemove = null
            document.querySelector('dialog')?.remove()
            main.innerHTML = template
            form = document.querySelector('form')
            ;[recipient, amount, subject, draft, send] = form.elements
            events.length = 0
          }
          const events = []
          for (const e of ['mousedown','input','keydown','submit']) {
            document.addEventListener(e, event => {
              events.push(e)
              if (e === 'submit') event.preventDefault()
            })
          }
        </script>`
      writeFileSync(join(dir, 'form.html'), fixture)
      await wc.loadFile(join(dir, 'form.html'))
      // A hidden webview dispatches its initial resize asynchronously. Let that
      // happen before observing. It does not reliably tick requestAnimationFrame.
      await new Promise(done => setTimeout(done, 200))
      const reset = async () => {
        await js('restore()')
        return run(b.snapshot)
      }
      const stale = async (effect, allowed = []) => {
        await assert.rejects(run(effect), err => err.stale === true)
        assert.deepEqual(await js('events'), allowed)
      }

      await reset()
      await js(`recipient.remove()
        draft.innerText = '↪'
        draft.onclick = () => events.push('custom action')`)
      const custom = await run(b.snapshot)
      await run(b.click({ ref: ref(custom, '↪') }))
      await run(b.click({ ref: ref(await run(b.snapshot), 'Send') }))
      assert.deepEqual(await js('events'), ['mousedown', 'custom action', 'mousedown', 'submit'])
      await reset()
      await js('document.activeElement.blur(); events.length = 0')
      await run(b.snapshot)
      await run(b.press('Enter'))
      assert.deepEqual(await js('events'), ['keydown'])
      await reset()
      await js(`form.innerHTML = '<a href="#replace">Overwrite</a>'`)
      await run(b.click({ ref: ref(await run(b.snapshot), 'Overwrite') }))
      assert.deepEqual(await js('events'), ['mousedown'])

      const start = await reset()
      assert.equal(await run(b.evaluate('return document.title')), 'Draft')
      await assert.rejects(run(b.evaluate('document.querySelector("form").requestSubmit()')))
      assert.deepEqual(await js('events'), [])
      const typed = await run(b.type(ref(start, 'Subject'), 'Revised', false))
      assert.equal(await js('subject.value'), 'Revised')
      await run(b.click({ ref: ref(typed, 'Draft') }))
      assert.deepEqual(await js('events'), ['mousedown', 'input', 'mousedown'])
      await run(b.type(ref(await run(b.snapshot), 'Subject'), 'Final', true))
      assert.deepEqual(await js('events.slice(-4)'), ['mousedown', 'input', 'keydown', 'submit'])

      // One original observation can support a bounded sequence of empty,
      // unprotected fields. It expires for every other kind of input.
      const plan = async (setup = '') => {
        await reset()
        await js(`subject.value = recipient.value = ''; ${setup}`)
        const snap = await run(b.snapshot)
        const refs = ['Recipient', 'Subject'].map(name => ref(snap, name))
        const deadline = performance.now() + 12_000
        const fill = (index, guards = guarded) =>
          b.type(refs[index], index ? 'Hello' : 'me@example.test', false, guards, { refs, index, deadline })
        return { fill, refs }
      }
      if (bench) {
        host.show()
        await run(b.shown(true))
        const separate = [], verified = []
        for (let i = 0; i < 20; i++) {
          for (const batch of [i % 2 === 0, i % 2 !== 0]) {
            const { refs, fill } = await plan()
            const start = performance.now()
            const first = await run(batch ? fill(0) : b.type(refs[0], 'me@example.test', false, guarded))
            const midway = performance.now()
            const last = await run(batch ? fill(1) : b.type(ref(first, 'Subject'), 'Hello', false, guarded))
            ;(batch ? verified : separate).push(midway - start, performance.now() - midway)
            assert.ok(last.observation)
            assert.deepEqual(await js('[recipient.value,subject.value]'), ['me@example.test', 'Hello'])
            assert.deepEqual(await js('events'), ['mousedown', 'input', 'mousedown', 'input'])
          }
        }
        console.log('Two-field local form, 20 runs per mode. Excludes model time.')
        for (const [name, times] of Object.entries({ separate, verified })) {
          times.sort((a, b) => a - b)
          console.log(name, 'ms per field, median', ((times[19] + times[20]) / 2).toFixed(2), 'p95', times[37].toFixed(2))
        }
        return
      }
      const pair = await plan()
      const partial = await run(pair.fill(0))
      assert.equal(partial.verified, true)
      assert.equal(partial.observation, undefined)
      assert.equal(partial.elements, '')
      const firstEvents = ['mousedown', 'input']
      await stale(b.click({ ref: pair.refs[1] }), firstEvents)
      const completed = await run(pair.fill(1))
      assert.equal(completed.verified, true)
      assert.ok(completed.observation)
      assert.deepEqual(await js('[recipient.value,subject.value]'), ['me@example.test', 'Hello'])
      await stale(pair.fill(1), [...firstEvents, ...firstEvents])
      for (const setup of [
        "subject.setAttribute('form', 'missing')", "subject.value = 'existing'",
        "subject.autocomplete = 'one-time-code'", "subject.disabled = true"
      ]) await stale((await plan(setup)).fill(0))
      for (const change of [
        "recipient.value = 'changed'", "subject.value = 'different'", "amount.value = '17'",
        'subject.replaceWith(subject.cloneNode(true))', "form.action = 'https://example.test/other'",
        "document.body.insertAdjacentHTML('beforeend', '<dialog open>Attention</dialog>')",
        "document.querySelector('[data-account]').dataset.account = 'bob'"
      ]) {
        const draft = await plan()
        await run(draft.fill(0))
        await js(change)
        await stale(draft.fill(1), firstEvents)
      }
      const rewritten = await plan("recipient.oninput = () => { recipient.value = 'wrong' }")
      await stale(rewritten.fill(0), firstEvents)
      const revoked = await plan()
      await run(revoked.fill(0))
      await stale(revoked.fill(1, { canObserve: () => false }), firstEvents)

      await reset()
      await js(`form.insertAdjacentHTML('beforeend', '<input type="button" value="Send draft">')`)
      const inputButton = await run(b.snapshot)
      await run(b.click({ ref: ref(inputButton, 'Send draft') }))
      assert.deepEqual(await js('events'), ['mousedown'])

      const down = await reset()
      await js("send.onmousedown = () => send.formAction = 'https://example.test/moved'; void 0")
      await stale(b.click({ ref: ref(down, 'Send') }), ['mousedown'])
      const unrelated = await reset()
      await js("draft.onmousemove = () => amount.value = '900'; void 0")
      await run(b.click({ ref: ref(unrelated, 'Draft') }))
      assert.equal(await js('amount.value'), '900')
      assert.deepEqual(await js('events'), ['mousedown'])
      const reordered = await reset()
      await js('form.prepend(send); void 0')
      await stale(b.click({ ref: ref(reordered, 'Draft') }))
      const replaced = await reset()
      await js("subject.onclick = () => subject.replaceWith(subject.cloneNode()); void 0")
      await stale(b.type(ref(replaced, 'Subject'), 'Wrong', false), ['mousedown'])
      assert.equal(await js('form.elements[2].value'), 'First')

      await reset()
      await js('recipient.focus()')
      await run(b.snapshot)
      await js('amount.focus()')
      await stale(b.press('Enter'))

      // Hover can put a different control under the pointer.
      const hover = await reset()
      await js("document.onmousemove = () => document.body.appendChild(document.createElement('dialog')).showModal(); void 0")
      await stale(b.click({ ref: ref(hover, 'Send') }))

      await reset()
      const point = await js('({x: draft.offsetLeft + 5, y: draft.offsetTop + 5})')
      await run(b.screenshot())
      await run(b.click(point))
      assert.deepEqual(await js('events'), ['mousedown'])

      await reset()
      await js(`form.insertAdjacentHTML('afterend', '<canvas id="surface" width="400" height="160"></canvas>')`)
      const canvas = await js(`(() => {
        const rect = document.querySelector('#surface').getBoundingClientRect()
        return { x: rect.left + 30, y: rect.top + 30 }
      })()`)
      await run(b.screenshot())
      await run(b.click(canvas))
      await run(b.click({ x: canvas.x + 20, y: canvas.y + 20 }))
      assert.deepEqual(await js('events'), ['mousedown', 'mousedown'])

      await reset()
      const shot = await run(b.screenshot())
      await js("draft.style.transform = 'translateY(80px)'")
      await stale(b.click({ ...point, observation: shot.observation }))

      await reset()
      await js(`form.insertAdjacentHTML('beforeend', '<input type="password"><input autocomplete="cc-number"><input autocomplete="one-time-code">')
        form.elements[5].value = 'sensitive-password'
        form.elements[6].value = '4111111111111111'
        form.elements[7].value = '932641'`)
      const protectedSnap = await run(b.snapshot)
      const privateData = /sensitive-password|4111111111111111|932641/
      assert.ok(!privateData.test(JSON.stringify(protectedSnap)), 'Protected snapshot values must be omitted')
      assert.ok(ref(protectedSnap, 'Subject'))
      await assert.rejects(run(b.screenshot()))
      await assert.rejects(run(b.evaluate('return document.querySelector(\'input[type="password"]\').value')))
      assert.deepEqual(await js('events'), [])
      console.log('PASS — model-directed browser input, stale targets, reusable screenshot coordinates and protected fields')
    } finally {
      await rt.dispose()
      host.destroy()
    }
  }).then(() => app.quit(), error => {
    console.error(error)
    app.exit(1)
  })
}
