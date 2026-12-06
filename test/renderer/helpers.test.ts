// Small shared helpers: what an address bar's text (or a bot's navigate) means (shared/url.ts, for
// the browser panel and the browser service alike), and the settings pages' save shortly after the
// last change (lib/debounce.ts).
import { describe, expect, test } from 'bun:test'
import { normalizeUrl } from '../../src/shared/url'
import { debounced } from '../../src/renderer/src/lib/debounce'

describe('what is typed into the address bar', () => {
  const search = (q: string) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`

  test('an address loads as it is, a bare host over https, localhost over http', () => {
    expect(normalizeUrl(' https://example.com/a b ')).toBe('https://example.com/a b')
    expect(normalizeUrl('HTTP://example.com')).toBe('HTTP://example.com')
    expect(normalizeUrl('example.com')).toBe('https://example.com')
    expect(normalizeUrl('docs.example.co.uk:8443/a/b?c=d#e')).toBe('https://docs.example.co.uk:8443/a/b?c=d#e')
    expect(normalizeUrl('example.com?q=1')).toBe('https://example.com?q=1')
    expect(normalizeUrl('example.com#top')).toBe('https://example.com#top')
    expect(normalizeUrl('a.b.c:80/x')).toBe('https://a.b.c:80/x')
    expect(normalizeUrl('localhost:5173/app')).toBe('http://localhost:5173/app')
    expect(normalizeUrl('localhost:3000?debug#top')).toBe('http://localhost:3000?debug#top')
    expect(normalizeUrl('localhost')).toBe('http://localhost')
  })

  test('anything else is searched for, words that start like a host included', () => {
    for (const q of ['how tall is everest', 'two words', 'node.js tutorial', '1.5 + 2', 'localhost is down', 'what is example.com']) expect(normalizeUrl(q)).toBe(search(q))
  })
})

describe('saving shortly after the last change', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  test('only the last change runs, once, after the wait', async () => {
    const ran: string[] = []
    const save = debounced(20)
    save.set(() => ran.push('first'))
    save.set(() => ran.push('second'))
    expect(save.waiting).toBe(true)
    expect(ran).toEqual([])
    await sleep(60)
    expect(ran).toEqual(['second'])
    expect(save.waiting).toBe(false)
  })

  test('flush runs what waits now and nothing later; cancel drops it', async () => {
    const ran: string[] = []
    const save = debounced(20)
    save.flush()
    save.set(() => ran.push('a'))
    save.flush()
    expect(ran).toEqual(['a'])
    save.set(() => ran.push('b'))
    save.cancel()
    expect(save.waiting).toBe(false)
    await sleep(60)
    expect(ran).toEqual(['a'])
  })
})
