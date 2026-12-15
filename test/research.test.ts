import { describe, expect, test } from 'bun:test'
import { Effect } from 'effect'
import { browserModule } from '../src/main/agent/browser'
import { READ_JS, RESULTS_JS, SNAPSHOT_JS, type BrowserApi, type Reading } from '../src/main/services/Browser'
import { connectTools } from './toolKit'

const page = (text: string): Reading => ({ url: 'https://wiki.test/camera', title: 'Camera - Game Wiki', text })

const fakeBrowser = (reading: Reading, log: string[] = []): BrowserApi =>
  ({
    search: (q: string) =>
      Effect.sync(() => {
        log.push(`search ${q}`)
        return [
          { title: 'Camera settings', url: 'https://wiki.test/camera', snippet: 'Change the camera in Settings.' },
          { title: 'Forum thread', url: 'https://forum.test/1', snippet: '' }
        ]
      }),
    read: (url: string | null) => Effect.sync(() => (log.push(`read ${url}`), reading)),
    status: () => Effect.void,
    release: () => Effect.sync(() => void log.push('release'))
  }) as unknown as BrowserApi

describe('research tools', () => {
  test('the scripts that run in pages are valid JavaScript', () => {
    for (const js of [READ_JS, RESULTS_JS, SNAPSHOT_JS]) expect(() => new Function(`return ${js}`)).not.toThrow()
  })

  test('search lists results and says to read them', async () => {
    const log: string[] = []
    await using tools = await connectTools(browserModule(fakeBrowser(page(''), log)))
    const out = await tools.call('search', { query: 'brawlhalla camera settings' })
    expect(log).toEqual(['search brawlhalla camera settings'])
    expect(out.step).toEqual({ tool: 'browser_search', label: 'Searched “brawlhalla camera settings”', ok: true })
    expect(out.text).toContain('1. Camera settings\n   https://wiki.test/camera\n   Change the camera in Settings.')
    expect(out.text).toContain('2. Forum thread\n   https://forum.test/1')
    expect(out.text).toContain('Read the most relevant ones with read')
  })

  test('read returns the page text, in parts for long pages', async () => {
    const long = `# Camera\n${'1. Open Settings > Controls. '.repeat(500)}`
    await using tools = await connectTools(browserModule(fakeBrowser(page(long))))
    const out = await tools.call('read', { url: 'https://wiki.test/camera' })
    expect(out.step).toMatchObject({ label: 'Read Camera - Game Wiki', detail: 'wiki.test' })
    expect(out.text).toContain(`Characters 0–10000 of ${long.length}:`)
    expect(out.text).toContain('[More below: read with the same url and offset 10000 to continue.]')
    const next = await tools.call('read', { url: 'https://wiki.test/camera', offset: 10000 })
    expect(next.text).toContain(`Characters 10000–${long.length}`)
    expect(next.text).not.toContain('More below')
  })

  test('an empty page says so instead of looking like an answer', async () => {
    await using tools = await connectTools(browserModule(fakeBrowser(page(''))))
    expect((await tools.call('read', {})).text).toContain('No readable text')
  })

  test('a failed background read returns an error without taking or releasing the panel', async () => {
    const log: string[] = []
    const browser = { ...fakeBrowser(page(''), log), read: () => Effect.fail({ message: 'net::ERR_NAME_NOT_RESOLVED' }) } as unknown as BrowserApi
    await using tools = await connectTools(browserModule(browser))
    const out = await tools.call('read', { url: 'https://nowhere.test' })
    expect(out.text).toBe('Error: net::ERR_NAME_NOT_RESOLVED')
    expect(out.step).toEqual({ tool: 'browser_read', label: 'read failed', ok: false, detail: 'net::ERR_NAME_NOT_RESOLVED' })
    await tools.module.end!()
    expect(log).toEqual([])
  })
})
