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

const image = (src: string) => `url("${src}")`
const landscape = <Id extends string>(id: Id, label: string, light: string, dark: string, dayPreview: string, nightPreview: string) => ({
  id, label, kind: 'landscape' as const,
  light: image(light), dark: image(dark),
  preview: { light: image(dayPreview), dark: image(nightPreview) }
})

export const LANDSCAPES = [
  landscape('forest', 'Dreamy forest', forestDay, forestNight, forestDayPreview, forestNightPreview),
  landscape('coast', 'Sunset coast', coastDay, coastNight, coastDayPreview, coastNightPreview),
  landscape('meadow', 'Cloud meadow', meadowDay, meadowNight, meadowDayPreview, meadowNightPreview),
  landscape('alpine', 'Alpine lake', lakeDay, lakeNight, lakeDayPreview, lakeNightPreview)
] as const

export const DEFAULT_COLORS = { solid: '#7988d1', from: '#9580f7', to: '#ffac7e' }
export type Colors = typeof DEFAULT_COLORS

// Only six-digit hex colors may reach CSS from local storage, including after a storage event.
export const readColors = (saved?: Partial<Colors> | null): Colors => {
  const read = (key: keyof Colors) => {
    const value = saved?.[key]
    return typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value) ? value : DEFAULT_COLORS[key]
  }
  return { solid: read('solid'), from: read('from'), to: read('to') }
}

const solid = <Id extends string>(id: Id, label: string, light: string, dark = light) => ({
  id, label, kind: 'solid' as const, light, dark, preview: { light, dark }
})
const gradient = <Id extends string>(id: Id, label: string, stops: string, night = stops) => {
  const light = `linear-gradient(135deg, ${stops})`
  const dark = `linear-gradient(135deg, ${night})`
  return { id, label, kind: 'gradient' as const, light, dark, preview: { light, dark } }
}

export const backgrounds = (colors: Colors) => [
  ...LANDSCAPES,
  solid('paper', 'Paper', '#ffffff', '#000000'),
  solid('stone', 'Stone', '#9a9a98', '#727882'),
  solid('honey', 'Honey', '#f4b462', '#b77834'),
  solid('rose', 'Rose', '#ed859b', '#c64976'),
  solid('iris', 'Iris', '#ae8afb', '#8b62e1'),
  solid('sky', 'Sky', '#67aff1', '#417fd1'),
  solid('sage', 'Sage', '#62b497', '#369170'),
  solid('custom-solid', 'Custom color', colors.solid),
  gradient('daybreak', 'Daybreak', '#f69388, #ffcf7e, #fcf3d9', '#933763, #d66f48, #997141'),
  gradient('blossom', 'Blossom', '#c07ae8, #ff93b0, #ffc190', '#623aac, #ce4d8b, #d37660'),
  gradient('dusk', 'Dusk', '#5877ed, #ad94fc, #ffbcca', '#324598, #7c50d6, #e987a6'),
  gradient('glacier', 'Glacier', '#74dfe1, #5ea5fb, #9379fb', '#338789, #286fd3, #784de0'),
  gradient('lagoon', 'Lagoon', '#98eba5, #49c9bf, #458ceb', '#6bad7b, #269d99, #2459ae'),
  gradient('grove', 'Grove', '#ffdc83, #9fcb82, #499e90', '#b69444, #519560, #1e615d'),
  gradient('linen', 'Linen', '#ffd9b8, #ede3d8, #97adc2', '#b27d5a, #706579, #3b6492'),
  gradient('custom-gradient', 'Custom gradient', `${colors.from}, ${colors.to}`)
]

export type Background = ReturnType<typeof backgrounds>[number]
