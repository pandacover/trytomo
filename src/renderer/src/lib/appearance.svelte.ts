// Device-local appearance preferences, applied before first paint.
import { backgrounds, DEFAULT_COLORS, LANDSCAPES, readColors, type Background, type Colors } from './backgrounds'

export interface FontOption {
  id: string
  label: string
  stack: string
}

export const READING_FONTS: FontOption[] = [
  { id: 'newsreader', label: 'Newsreader', stack: "'Newsreader Variable', Georgia, serif" },
  { id: 'literata', label: 'Literata', stack: "'Literata Variable', Georgia, serif" },
  { id: 'source-serif', label: 'Source Serif', stack: "'Source Serif 4 Variable', Georgia, serif" },
  { id: 'instrument-sans', label: 'Instrument Sans', stack: "'Instrument Sans Variable', system-ui, sans-serif" },
  { id: 'inter', label: 'Inter', stack: "'Inter Variable', system-ui, sans-serif" },
  { id: 'system', label: 'System', stack: 'ui-sans-serif, system-ui, sans-serif' }
]

export const UI_FONTS: FontOption[] = [
  { id: 'instrument-sans', label: 'Instrument Sans', stack: "'Instrument Sans Variable', system-ui, sans-serif" },
  { id: 'inter', label: 'Inter', stack: "'Inter Variable', system-ui, sans-serif" },
  { id: 'geist', label: 'Geist', stack: "'Geist Variable', system-ui, sans-serif" },
  { id: 'plex-sans', label: 'IBM Plex Sans', stack: "'IBM Plex Sans', system-ui, sans-serif" },
  { id: 'system', label: 'System', stack: 'ui-sans-serif, system-ui, sans-serif' }
]

export const CODE_FONTS: FontOption[] = [
  { id: 'jetbrains-mono', label: 'JetBrains Mono', stack: "'JetBrains Mono Variable', ui-monospace, Consolas, monospace" },
  { id: 'geist-mono', label: 'Geist Mono', stack: "'Geist Mono Variable', ui-monospace, Consolas, monospace" },
  { id: 'plex-mono', label: 'IBM Plex Mono', stack: "'IBM Plex Mono', ui-monospace, Consolas, monospace" },
  { id: 'system', label: 'System', stack: 'ui-monospace, Consolas, monospace' }
]

export const READING_SIZES = [
  { id: 'compact', label: '15', px: 15, lh: 24 },
  { id: 'default', label: '16.5', px: 16.5, lh: 28 },
  { id: 'large', label: '18', px: 18, lh: 32 }
] as const

export type ReadingSize = (typeof READING_SIZES)[number]['id']

interface Prefs {
  background: Background['id']
  colors: Colors
  reading: string
  ui: string
  code: string
  size: ReadingSize
}

const KEY = 'chat-v2:appearance'
// Studio's faces: Inter for reading and the interface, Geist Mono for code, at 15 px.
const DEFAULTS: Prefs = { background: 'forest', colors: DEFAULT_COLORS, reading: 'inter', ui: 'inter', code: 'geist-mono', size: 'compact' }

const load = (): Prefs => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs> | null
    return { ...DEFAULTS, ...saved, colors: readColors(saved?.colors) }
  } catch {
    return { ...DEFAULTS }
  }
}

const pick = (list: FontOption[], id: string) => list.find((f) => f.id === id) ?? list[0]!

class Appearance {
  prefs = $state<Prefs>(load())
  backgrounds = $derived(backgrounds(this.prefs.colors))
  background = $derived(this.backgrounds.find((item) => item.id === this.prefs.background) ?? LANDSCAPES[0])

  constructor() {
    this.apply()
    // Fires in every other window of the app on a change.
    addEventListener('storage', (e) => {
      if (e.key !== KEY && e.key !== null) return
      this.prefs = load()
      this.apply()
    })
  }

  set<K extends keyof Prefs>(key: K, value: Prefs[K]) {
    this.prefs[key] = value
    localStorage.setItem(KEY, JSON.stringify(this.prefs))
    this.apply()
  }

  resetFonts() {
    this.prefs = { ...DEFAULTS, background: this.background.id, colors: this.prefs.colors }
    localStorage.setItem(KEY, JSON.stringify(this.prefs))
    this.apply()
  }

  private apply() {
    const root = document.documentElement.style
    document.documentElement.dataset.background = this.background.kind
    root.setProperty('--workspace-light', this.background.light)
    root.setProperty('--workspace-dark', this.background.dark)
    root.setProperty('--font-reading', pick(READING_FONTS, this.prefs.reading).stack)
    root.setProperty('--font-ui', pick(UI_FONTS, this.prefs.ui).stack)
    root.setProperty('--font-code', pick(CODE_FONTS, this.prefs.code).stack)
    const size = READING_SIZES.find((s) => s.id === this.prefs.size) ?? READING_SIZES[0]
    root.setProperty('--reading-size', `${size.px}px`)
    // Each reading size has its own line-height on the 4pt grid (24, 28, 32).
    root.setProperty('--reading-lh', `${size.lh}px`)
  }
}

export const appearance = new Appearance()
