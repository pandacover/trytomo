import { expect, test } from 'bun:test'
import './svelteModules'

test('backgrounds survive old settings, font reset and changes from other windows', async () => {
  const g = globalThis as unknown as Record<string, unknown>
  const saved = { document: g.document, localStorage: g.localStorage, addEventListener: g.addEventListener }
  const styles = new Map<string, string>()
  let stored: string | null = JSON.stringify({ background: 'coast', size: 'large' })
  let storage!: (e: { key: string | null }) => void
  try {
    g.document = { documentElement: { dataset: {}, style: { setProperty: (k: string, v: string) => styles.set(k, v) } } }
    g.localStorage = { getItem: () => stored, setItem: (_key: string, value: string) => (stored = value) }
    g.addEventListener = (name: string, callback: typeof storage) => {
      if (name === 'storage') storage = callback
    }
    // Import the renderer module after installing the browser stand-ins.
    const path = '../../src/renderer/src/lib/appearance.svelte'
    const { appearance } = await import(path)
    expect(styles.get('--workspace-light')).toContain('coast-day.webp')
    expect(styles.get('--workspace-dark')).toContain('coast-night.webp')
    const colors = { solid: '#112233', from: '#446677', to: '#aabbcc' }
    appearance.set('colors', colors)
    appearance.set('background', 'custom-gradient')
    appearance.resetFonts()
    const gradient = 'linear-gradient(135deg, #446677, #aabbcc)'
    expect(styles.get('--workspace-light')).toBe(gradient)
    expect(styles.get('--workspace-dark')).toBe(gradient)
    expect(JSON.parse(stored!)).toMatchObject({ background: 'custom-gradient', colors, size: 'compact' })

    stored = JSON.stringify({ background: 'custom-solid', colors })
    storage({ key: 'chat-v2:appearance' })
    expect(styles.get('--workspace-light')).toBe(colors.solid)
    expect(styles.get('--workspace-dark')).toBe(colors.solid)
    // Never interpolate arbitrary saved CSS. Recover each malformed stop separately.
    stored = JSON.stringify({ background: 'custom-gradient', colors: { from: 'url(invalid)', to: '#123456' } })
    storage({ key: 'chat-v2:appearance' })
    expect(styles.get('--workspace-light')).toMatch(/^linear-gradient\(135deg, #[\da-f]{6}, #123456\)$/)
    stored = null
    storage({ key: null })
    expect(styles.get('--workspace-light')).toContain('forest-day.webp')
  } finally {
    Object.assign(g, saved)
  }
})
