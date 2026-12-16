// bun test/browser/verified.mjs — hidden local webview, temporary profile, no model or network.
// Add --bench for an unthrottled, visible local comparison of two-field drafts.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ManagedRuntime } from 'effect'
import { browserAuthorization } from '../../src/main/agent/browserApproval'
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

      // Exercise the real form extractor and approval policy on a local page.
      // Supply the fixture's synthetic HTTPS origin at the policy boundary.
      const cards = []
      const authorize = browserAuthorization(async (_, detail) => { cards.push(detail); return true })
      const guarded = { authorize: (p, signal) => authorize({ ...p, url: 'https://mail.test/draft' }, signal) }
      await reset()
      await js(`form.action = 'https://mail.test/send'
        form.insertAdjacentHTML('beforeend', '<textarea aria-label="Message">Hello</textarea>')
        recipient.remove()`)
      await assert.rejects(run(b.click({ ref: ref(await run(b.snapshot), 'Send') }, guarded)))
      assert.deepEqual(await js('events'), [])
      assert.deepEqual(cards, [])

      await reset()
      await js(`draft.innerText = 'Compose'
        form.insertAdjacentHTML('beforeend', '<textarea aria-label="Message">Hello</textarea>')
        document.body.insertAdjacentHTML('beforeend', '<output id="clock">12:00</output>')`)
      const composing = await run(b.snapshot)
      await js("clock.innerText = '12:01'")
      await run(b.click({ ref: ref(composing, 'Compose') }, guarded))
      await js('subject.focus()')
      await run(b.press('Ctrl+A', (await run(b.snapshot)).observation, guarded))
      assert.deepEqual(cards, [])
      await run(b.press('Ctrl+Enter', (await run(b.snapshot)).observation, guarded))
      assert.equal(cards.length, 1)
      assert.match(cards[0], /Hello/)
      assert.match(cards[0], /one@example.test/)
      assert.match(cards[0], /alice/)
      const prior = await js('events')
      await assert.rejects(run(b.click({ ref: ref(await run(b.snapshot), 'Send') }, guarded)))
      assert.deepEqual(await js('events'), prior)
      assert.equal(cards.length, 1)

      // Links cannot supply a file or content. A real replacement form must
      // bind the same effect across implicit submission and direct activation.
      await reset()
      await js(`form.innerHTML = '<a href="#replace">Overwrite</a>'`)
      await assert.rejects(run(b.click({ ref: ref(await run(b.snapshot), 'Overwrite') }, guarded)))
      assert.deepEqual(await js('events'), [])
      assert.equal(cards.length, 1)
      await js(`form.innerHTML = '<input aria-label="Target file" value="example.txt"><input aria-label="New content" value="revised"><button type="submit">Replace file</button>'
        form.elements[1].focus()`)
      await run(b.press('Enter', (await run(b.snapshot)).observation, guarded))
      assert.equal(cards.length, 2)
      assert.match(cards[1], /Overwrite "example.txt" as "alice"/)
      assert.match(cards[1], /New content "revised"/)
      const afterReplace = await js('events')
      await assert.rejects(run(b.click({ ref: ref(await run(b.snapshot), 'Replace file') }, guarded)))
      assert.deepEqual(await js('events'), afterReplace)
      assert.equal(cards.length, 2)
      const changeFile = browserAuthorization(async () => {
        await js("form.elements[0].value = 'different.txt'")
        return true
      })
      await js('events.length = 0')
      await stale(b.click({ ref: ref(await run(b.snapshot), 'Replace file') }, {
        authorize: (p, signal) => changeFile({ ...p, url: 'https://mail.test/draft' }, signal)
      }))

      // A valid draft must still match after the user decides. Changing a
      // textarea's value does not fire a DOM mutation record.
      await reset()
      await js(`form.insertAdjacentHTML('beforeend', '<textarea aria-label="Message">Original</textarea>')`)
      const changeBody = browserAuthorization(async (_, detail) => {
        assert.match(detail, /Original/)
        await js("form.querySelector('textarea').value = 'Different'")
        return true
      })
      await stale(b.click({ ref: ref(await run(b.snapshot), 'Send') }, {
        authorize: (p, signal) => changeBody({ ...p, url: 'https://mail.test/draft' }, signal)
      }))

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
      let subjectButton
      await assert.rejects(run(b.click({ ref: ref(inputButton, 'Send draft') }, {
        authorize: async proposal => { subjectButton = proposal; return false }
      })))
      assert.equal(subjectButton?.role, 'button')
      assert.equal(subjectButton?.label, 'Send draft')
      assert.deepEqual(await js('events'), [])

      const down = await reset()
      await js("send.onmousedown = () => amount.value = '900'; void 0")
      await stale(b.click({ ref: ref(down, 'Send') }), ['mousedown'])
      await reset()
      await js(`form.setAttribute('action', 'https://pay.test/pay')
        send.insertAdjacentHTML('beforebegin', '<button formaction="https://pay.test/save">Save</button>')`)
      let preview
      const review = { authorize: async p => { preview = p.context; return false } }
      await assert.rejects(run(b.click({ ref: ref(await run(b.snapshot), 'Send') }, review)))
      assert.match(preview, /Destination: https:\/\/pay.test\/pay/)
      await js('recipient.focus()')
      await assert.rejects(run(b.press('Enter', (await run(b.snapshot)).observation, review)))
      assert.match(preview, /Destination: https:\/\/pay.test\/save/)
      const reordered = await reset()
      await js('form.prepend(send); void 0')
      await stale(b.click({ ref: ref(reordered, 'Draft') }))
      const replaced = await reset()
      await js("subject.onclick = () => subject.replaceWith(subject.cloneNode()); void 0")
      await stale(b.type(ref(replaced, 'Subject'), 'Wrong', false), ['mousedown'])
      assert.equal(await js('form.elements[2].value'), 'First')

      for (const mutate of [
        "recipient.value = 'other@example.test'",
        "amount.value = '1200'",
        "form.elements[5].value = 'different@example.test'",
        "document.querySelector('div').dataset.account = 'bob'",
        "document.querySelector('div').setAttribute('aria-label', 'Account Bob')",
        "send.style.transform = 'translateY(80px)'"
      ]) {
        const snap = await reset()
        let prompts = 0
        await stale(b.click({ ref: ref(snap, 'Send') }, {
          authorize: async (proposal) => {
            prompts++
            assert.equal(proposal.label, 'Send')
            assert.match(proposal.context, /one@example.test/)
            assert.match(proposal.context, /12/)
            assert.match(proposal.context, /Alice/)
            await js(mutate)
            return true
          }
        }))
        assert.equal(prompts, 1)
      }

      await reset()
      await js('recipient.focus()')
      const focused = await run(b.snapshot)
      await stale(b.press('Enter', focused.observation, {
        authorize: async () => { await js('amount.focus()'); return true }
      }))

      // The pointer itself can trigger a popup after the user approves.
      const hover = await reset()
      await js("document.onmousemove = () => document.body.appendChild(document.createElement('dialog')).showModal(); void 0")
      await stale(b.click({ ref: ref(hover, 'Send') }))

      await reset()
      const point = await js('({x: draft.offsetLeft + 5, y: draft.offsetTop + 5})')
      const stable = await run(b.screenshot())
      await run(b.click({ ...point, observation: stable.observation }))
      assert.deepEqual(await js('events'), ['mousedown'])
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
      let proposed
      await assert.rejects(run(b.click({ ref: ref(protectedSnap, 'Send') }, {
        authorize: async (proposal) => { proposed = proposal; return false }
      })))
      assert.ok(proposed)
      assert.ok(!privateData.test(JSON.stringify(proposed)), 'Protected approval values must be omitted')
      assert.deepEqual(await js('events'), [])
      console.log('PASS — real browser input, stale targets, changed approvals, protected fields')
    } finally {
      await rt.dispose()
      host.destroy()
    }
  }).then(() => app.quit(), error => {
    console.error(error)
    app.exit(1)
  })
}
