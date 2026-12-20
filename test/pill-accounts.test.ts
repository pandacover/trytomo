import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { Accounts, type AccountOptions } from '../src/main/pill/accounts'

// Never touch the user's OS credential manager. The API-key option isolates
// voice storage from the ChatGPT profile and its browser callback.
function fixture(saved: string | null = null, options: Partial<AccountOptions> = {}) {
  const history: string[] = []
  const secrets = {
    async get() { return saved },
    async set({ value, persist }: { value: string, persist: 'local' }) {
      expect(persist).toBe('local')
      saved = value
    },
    async delete() { saved = null; return true }
  }
  const accounts = new Accounts({
    signal: new AbortController().signal, apiKey: 'private-openai', voice: false, ...options
  }, () => history.push(JSON.stringify(accounts.status)), {
    account: async () => { throw Error('unexpected ChatGPT profile access') }, secrets
  })
  return { accounts, secrets, history, stored: () => saved }
}

test('saving and replacing keys is independent of the per-launch voice grant', async () => {
  const { accounts, history, stored } = fixture()
  await accounts.init()
  await accounts.action('sign-in')
  expect(accounts.status).toMatchObject({ backend: 'elevenlabs', chat: 'api-key', key: 'none', voice: false, error: '' })
  await accounts.action('voice-on')
  expect(accounts.status.voice).toBeFalse()
  for (const key of [' ', 'private\nkey', 'private\0key']) {
    await accounts.action('save-key', key)
    expect(accounts.status.error).toContain('API key')
    expect(stored()).toBeNull()
  }
  await accounts.action('save-key', ' private-first ')
  expect(stored()).toBe('private-first')
  expect(accounts.status.key).toBe('stored')
  expect(accounts.speechKey).toBeUndefined()
  await accounts.action('voice-on')
  expect(accounts.speechKey).toBe('private-first')
  await accounts.action('save-key', 'private-second')
  expect(accounts.speechKey).toBe('private-second')
  expect(stored()).toBe('private-second')
  const restart = fixture(stored()).accounts
  await restart.init()
  expect(restart.status).toMatchObject({ key: 'stored', voice: false })
  await accounts.action('remove-key')
  expect(accounts.status).toMatchObject({ key: 'none', voice: false })
  expect(stored()).toBeNull()
  expect(history.join()).not.toContain('private')
})

test('forgetting an environment override reveals a stored key without enabling it', async () => {
  const { accounts, stored } = fixture('stored', { voice: true, speechKey: 'override' })
  await accounts.init()
  expect(accounts.status.key).toBe('environment')
  expect(accounts.speechKey).toBe('override')
  await accounts.action('remove-key')
  expect(stored()).toBe('stored')
  expect(accounts.status).toMatchObject({ key: 'stored', voice: false })
  expect(accounts.speechKey).toBeUndefined()
})

test('storage failure permits session-only setup and does not leak diagnostics', async () => {
  const { accounts, history, secrets, stored } = fixture()
  secrets.get = secrets.set = async () => { throw Error('private details') }
  await accounts.init()
  await accounts.action('save-key', 'private-voice')
  expect(accounts.status.key).toBe('session')
  expect(stored()).toBeNull()
  await accounts.action('voice-on')
  expect(accounts.speechKey).toBe('private-voice')
  await accounts.action('voice-off')
  expect(accounts.speechKey).toBeUndefined()
  await accounts.action('remove-key')
  expect(accounts.status.key).toBe('none')
  expect(history.join()).not.toContain('private')
})

test('a failed replacement retains the previous key and a failed removal disables voice', async () => {
  const { accounts, history, secrets } = fixture('private-old', { voice: true })
  secrets.set = secrets.delete = async () => { throw Error('private details') }
  await accounts.init()
  await accounts.action('save-key', 'private-new')
  expect(accounts.speechKey).toBe('private-old')
  expect(accounts.status.error).toContain('replace')
  await accounts.action('remove-key')
  expect(accounts.status.error).toContain('remove')
  expect(accounts.speechKey).toBeUndefined()
  expect(history.join()).not.toContain('private')
})

test('a late write cannot re-enable a broken shortcut', async () => {
  const { accounts, secrets } = fixture('old', { voice: true })
  const wait = Promise.withResolvers<void>()
  secrets.set = () => wait.promise
  await accounts.init()
  const save = accounts.action('save-key', 'new')
  expect(accounts.status.saving).toBeTrue()
  expect(accounts.speechKey).toBeUndefined()
  await accounts.action('shortcut-error')
  expect(accounts.speechKey).toBeUndefined()
  wait.resolve()
  await save
  expect(accounts.status.error).toContain('shortcut')
  expect(accounts.status.voice).toBeFalse()
})

test('bad voice settings leave typing usable and report the reason on opt-in', async () => {
  const { accounts } = fixture('key', { voice: true, voiceError: 'Invalid vocabulary' })
  await accounts.init()
  expect(accounts.status).toMatchObject({ chat: 'api-key', voice: false, error: 'Invalid vocabulary' })
  await accounts.action('voice-on')
  expect(accounts.status.error).toBe('Invalid vocabulary')
  expect(accounts.speechKey).toBeUndefined()
  const missing = fixture(null, { voice: true }).accounts
  await missing.init()
  expect(missing.status.error).toContain('ElevenLabs')
  expect(missing.status.voice).toBeFalse()
})

test('Moonshine requires a launch grant, never reads a cloud key and leaves it untouched', async () => {
  const { accounts, secrets, stored } = fixture('private-saved', { backend: 'moonshine' })
  let reads = 0
  secrets.get = async () => { reads++; return 'private-saved' }
  await accounts.init()
  expect(accounts.status).toMatchObject({ backend: 'moonshine', key: 'none', voice: false })
  expect(accounts.voiceEnabled).toBeFalse()
  await accounts.action('voice-on')
  expect(accounts.voiceEnabled).toBeTrue()
  expect(accounts.speechKey).toBeUndefined()
  await accounts.action('voice-off')
  expect(accounts.voiceEnabled).toBeFalse()
  await accounts.action('save-key', 'private-new')
  await accounts.action('remove-key')
  expect(reads).toBe(0)
  expect(stored()).toBe('private-saved')
  const launch = fixture(null, { backend: 'moonshine', voice: true }).accounts
  expect(launch.voiceEnabled).toBeFalse()
  await launch.init()
  expect(launch.voiceEnabled).toBeTrue()
  expect(launch.speechKey).toBeUndefined()
})

test('missing Moonshine setup keeps typing available even with a cloud key and an explicit voice grant', async () => {
  const voiceError = 'Install Moonshine first'
  const { accounts } = fixture(null, { backend: 'moonshine', voice: true, speechKey: 'private', voiceError })
  await accounts.init()
  expect(accounts.status).toMatchObject({ voice: false, error: voiceError, chat: 'api-key' })
  await accounts.action('voice-on')
  expect(accounts.voiceEnabled).toBeFalse()
  expect(accounts.speechKey).toBeUndefined()
  expect(accounts.status.error).toBe(voiceError)
})

function accountsPage() {
  const source = (name: string) => readFileSync(new URL('../gui/' + name, import.meta.url), 'utf8')
  const elements = Object.fromEntries([...source('accounts.html').matchAll(/id="([^"]+)"/g)].map(([, id]) =>
    [id, { value: '', classList: { toggle() {} }, focus() {}, setAttribute() {} }]))
  const document = { getElementById: (id: string) => elements[id] }
  const page = { document, addEventListener() {} }
  const calls: unknown[][] = []
  let deliver!: (event: object, status: object) => void
  const electron = {
    contextBridge: {
      exposeInMainWorld(name: string, value: object) { Object.defineProperty(page, name, { value }) }
    },
    ipcRenderer: {
      on(_: string, callback: typeof deliver) { deliver = callback },
      send(...args: unknown[]) {
        expect(elements.key.value).toBe('')
        calls.push(args)
      }
    }
  }
  runInNewContext(source('accounts-preload.cjs'), { document, require: () => electron })
  runInNewContext(source('accounts.js'), Object.assign(page, { window: page }))
  return { elements, calls, deliver }
}

test('Moonshine settings offer local voice without a key and describe the selected recognizer', () => {
  const { elements, calls, deliver } = accountsPage()
  const status = { backend: 'moonshine', key: 'none', chat: 'api-key', voice: false, keyterms: 2 }
  deliver({}, status)
  expect(elements['eleven-section'].hidden).toBeTrue()
  expect(elements.moonshine.hidden).toBeFalse()
  expect(elements.voice.disabled).toBeFalse()
  expect(elements['moonshine-status'].textContent).toBe('Ready')
  expect(elements.hints.textContent).not.toMatch(/cost|URLs/)
  elements.voice.onclick()
  expect(calls).toEqual([['account', 'voice-on']])
  deliver({}, { ...status, voiceError: 'Install Moonshine first' })
  expect(elements.voice.disabled).toBeTrue()
  expect(elements['moonshine-help'].textContent).toBe('Install Moonshine first')
})

test('the isolated Accounts bridge clears the field before sending and never submits on cancel', () => {
  const { elements, calls, deliver } = accountsPage()
  deliver({}, { key: 'none', chat: 'out', voice: false })
  elements.key.value = 'discard'
  elements.key.oninput()
  elements['cancel-key'].onclick()
  expect(elements.key.value).toBe('')
  expect(calls).toEqual([])
  elements.key.value = 'fixture'
  elements.key.oninput()
  elements.entry.onsubmit({ preventDefault() {} })
  expect(calls).toEqual([['account', 'save-key', 'fixture']])
  deliver({}, { key: 'stored', chat: 'out', voice: false })
  elements.replace.onclick()
  expect(elements.key.value).toBe('')
  elements.key.value = 'discard'
  elements.close.onclick()
  expect(calls.at(-1)).toEqual(['account', 'close'])
})
