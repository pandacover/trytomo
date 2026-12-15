import { runInNewContext } from 'node:vm'
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { Effect } from 'effect'
import { browserModule } from '../src/main/agent/browser'
import { sessionFile } from '../src/main/agent/runtime'
import { callDetail } from '../src/main/agent/rules'
import { readTranscript } from '../src/main/logExport'
import { READ_JS, SNAPSHOT_JS, type BrowserApi, type PageSnapshot } from '../src/main/services/Browser'
import { PRIVATE_CONTENT_JS } from '../src/main/services/browserPrivacy'
import { call, fakeApi, opts, run, text } from './fakeResponses'
import { useTempDirs } from './kit'
import { connectTools } from './toolKit'

const { tempDir } = useTempDirs('browser-privacy-')

// Run the actual extraction scripts with a small DOM. Assigning .value separately
// from the HTML attributes simulates typing without registering a vault secret.
const field = (attrs: Record<string, string>, value: string, label?: string) => ({
  tagName: 'INPUT', type: 'text', innerText: '', ...attrs, value,
  labels: label ? [{ innerText: label }] : [],
  getAttribute: (key: string) => attrs[key] ?? null,
  setAttribute: () => {},
  getBoundingClientRect: () => ({ width: 140, height: 28, top: 10, bottom: 38 })
})

const page = (inputs: ReturnType<typeof field>[], echo = '', query = 'next=' + encodeURIComponent(echo)) => {
  const document = {
    title: 'Checkout ' + echo,
    documentElement: { scrollHeight: 800 },
    body: { innerText: 'Checkout ' + echo, querySelectorAll: () => [] },
    querySelectorAll: (selector: string) => selector.startsWith('a[href]') || selector.startsWith('input,') ? inputs : []
  }
  return (js: string) => runInNewContext(js, {
    document, URLSearchParams, location: { href: 'https://shop.test/?' + query },
    getComputedStyle: () => ({ opacity: 1 }), scrollY: 0, scrollX: 0, innerHeight: 800, innerWidth: 1200,
    crypto, devicePixelRatio: 1, visualViewport: null, addEventListener() {},
    MutationObserver: class { observe() {} }
  })
}

describe('protected browser fields', () => {
  test('redacts form-encoded password echoes in snapshot and read URLs and text', () => {
    for (const password of ['manual secret', "manual !~+()' secret", '  another secret  ']) {
      const query = new URLSearchParams({ next: password, trimmed: password.trim(), page: 'receipt' }).toString()
      const inspect = page([field({ type: 'password' }, password)], query, query)
      for (const script of [SNAPSHOT_JS, READ_JS]) {
        const result = inspect(script)
        expect(result.url).toBe('https://shop.test/?next=••••••&trimmed=••••••&page=receipt')
        expect(JSON.stringify(result)).not.toMatch(/manual|another|secret/)
      }
    }
  })

  test('redacts manually entered passwords after page text normalizes spaces', () => {
    const password = 'manual   secret'
    const inspect = page([field({ type: 'password' }, password)], password)
    expect(inspect(READ_JS).text).toBe('Checkout ••••••')
  })

  test('filters live and default values before clipping names, previews and page text', () => {
    const password = 'synthetic password ' + 'xyz'.repeat(40)
    const card = '4111111111111111'
    const code = '179284'
    const inspect = page([
      field({ type: 'password' }, password),
      field({ autocomplete: 'section-X billing CC-NUMBER', placeholder: 'Payment number' }, card),
      field({ autocomplete: 'one-time-code', 'aria-label': 'Challenge ' + code }, code),
      field({ name: 'cardCvc' }, '327', 'Security code'),
      field({ type: 'text', name: 'new_password', value: 'old-secret' }, 'revealed-secret', 'Choose a password'),
      field({ 'aria-label': 'Verification code', tagName: 'DIV', innerText: '493750' }, '493750'),
      field({ autocomplete: 'new-password' }, ''),
      field({ placeholder: 'Your name' }, 'Ada', 'Full name'),
      field({ type: 'submit' }, 'Continue')
    ], password)
    const snapshot: PageSnapshot = inspect(SNAPSHOT_JS)
    const observations = JSON.stringify([snapshot, inspect(READ_JS)])
    for (const secret of [password.slice(0, 20), encodeURIComponent(password).slice(0, 24), card, code, '327', 'old-secret', 'revealed-secret', '493750'])
      expect(observations).not.toContain(secret)
    expect(snapshot.elements).toContain('input:password "" protected filled')
    expect(snapshot.elements).toContain('"Payment number" protected filled')
    expect(snapshot.elements).toContain('"Security code" protected filled')
    expect(snapshot.elements).toContain('"Choose a password" protected filled')
    expect(snapshot.elements).toContain('protected empty')
    expect(snapshot.elements).toContain('"Full name" value="Ada"')
    expect(snapshot.elements).toContain('input:submit "Continue"')
    expect(inspect(PRIVATE_CONTENT_JS)).toBe(true)
    expect(page([field({ type: 'password' }, ''), field({ name: 'city' }, 'London')])(PRIVATE_CONTENT_JS)).toBe(false)
  })

  test('manual and dispatched values stay out of activity, hooks, journal, transcript and model replay', async () => {
    const manual = 'not-in-the-vault'
    const entered = '832540'
    const control = field({ autocomplete: 'one-time-code', 'aria-label': 'Verification code' }, manual)
    const snapshot = Effect.sync(() => {
      const snap = page([control], control.value)(SNAPSHOT_JS) as PageSnapshot
      return { ...snap, elements: snap.elements.replace(/^\[[^\]]+\]/,'[e1]') }
    })
    const activity: unknown[] = []
    const browser = {
      snapshot,
      type: (_ref: string, value: string) => Effect.suspend(() => {
        control.value = value
        return snapshot
      }),
      status: (label: string) => Effect.sync(() => void activity.push(label))
    } as unknown as BrowserApi
    const server = browserModule(browser)({
      sessionId: 's', messageId: 'm', signal: new AbortController().signal,
      step: async s => void activity.push(s), attach: async () => {}
    }).server
    const args = { ref: 'e1', text: entered }
    const api = fakeApi(call('mcp__browser__snapshot', {}), call('mcp__browser__type', args), text('Done'))
    const sessionsDir = tempDir()
    const messages = await run('Fill the field', opts(api.fetch, {
      persistSession: true, sessionsDir, sessionId: 's', mcpServers: { browser: server },
      hooks: { PostToolUse: [{ hooks: [async hook => { activity.push(hook); return {} }] }] }
    }))
    expect(control.value).toBe(entered)
    expect(activity).toContain('Typed [text hidden] into “Verification code”')
    expect(JSON.stringify(api.requests.at(-1)?.body.input)).toContain('protected filled')
    const journal = readFileSync(sessionFile(sessionsDir, 's'), 'utf8')
    const diagnostic = JSON.stringify([activity, messages, api.requests, journal, [...readTranscript(journal).calls.values()], callDetail(args, 'mcp__browser__type')])
    for (const value of [manual, entered]) expect(diagnostic).not.toContain(value)
  })

  test('a typing error cannot echo the attempted value in its message or detail', async () => {
    const secret = 'SYNTHETIC-' + 'q'.repeat(200)
    const browser = {
      type: () => Effect.fail({ message: 'Insertion failed: ' + secret }),
      status: () => Effect.void
    } as unknown as BrowserApi
    await using tools = await connectTools(browserModule(browser))
    const outcome = await tools.call('type', { ref: 'e2', text: secret })
    expect(outcome.isError).toBe(true)
    expect(JSON.stringify(outcome)).not.toContain('SYNTHETIC')
  })
})
