// Device-local appearance preferences, applied before first paint.
import forestDay from '@/assets/forest-day.webp'
import forestNight from '@/assets/forest-night.webp'
import coastDay from '@/assets/coast-day.webp'
import coastNight from '@/assets/coast-night.webp'
import meadowDay from '@/assets/meadow-day.webp'
import meadowNight from '@/assets/meadow-night.webp'
import lakeDay from '@/assets/alpine-twilight.webp'
import lakeNight from '@/assets/alpine-night.webp'

import forestDayPreview from '@/assets/previews/forest-day.webp'
import forestNightPreview from '@/assets/previews/forest-night.webp'
import coastDayPreview from '@/assets/previews/coast-day.webp'
import coastNightPreview from '@/assets/previews/coast-night.webp'
import meadowDayPreview from '@/assets/previews/meadow-day.webp'
import meadowNightPreview from '@/assets/previews/meadow-night.webp'
import lakeDayPreview from '@/assets/previews/alpine-twilight.webp'
import lakeNightPreview from '@/assets/previews/alpine-night.webp'

export const BACKGROUNDS = [
  { id: 'forest', label: 'Dreamy forest', light: forestDay, dark: forestNight, preview: { light: forestDayPreview, dark: forestNightPreview } },
  { id: 'coast', label: 'Sunset coast', light: coastDay, dark: coastNight, preview: { light: coastDayPreview, dark: coastNightPreview } },
  { id: 'meadow', label: 'Cloud meadow', light: meadowDay, dark: meadowNight, preview: { light: meadowDayPreview, dark: meadowNightPreview } },
  { id: 'alpine', label: 'Alpine lake', light: lakeDay, dark: lakeNight, preview: { light: lakeDayPreview, dark: lakeNightPreview } }
] as const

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
  background: (typeof BACKGROUNDS)[number]['id']
  reading: string
  ui: string
  code: string
  size: ReadingSize
}

const KEY = 'chat-v2:appearance'
// Studio's faces: Inter for reading and the interface, Geist Mono for code, at 15 px.
const DEFAULTS: Prefs = { background: 'forest', reading: 'inter', ui: 'inter', code: 'geist-mono', size: 'compact' }

const load = (): Prefs => {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>) }
  } catch {
    return DEFAULTS
  }
}

const pick = (list: FontOption[], id: string) => list.find((f) => f.id === id) ?? list[0]!

class Appearance {
  prefs = $state<Prefs>(load())
  background = $derived(BACKGROUNDS.find((scene) => scene.id === this.prefs.background) ?? BACKGROUNDS[0])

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
    this.prefs = { ...DEFAULTS, background: this.background.id }
    localStorage.setItem(KEY, JSON.stringify(this.prefs))
    this.apply()
  }

  private apply() {
    const root = document.documentElement.style
    root.setProperty('--landscape-light', `url("${this.background.light}")`)
    root.setProperty('--landscape-dark', `url("${this.background.dark}")`)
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
