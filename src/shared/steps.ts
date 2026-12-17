export interface Step {
  tool: string
  label: string
  ok: boolean
  detail?: string
  /** The user said no (an approval they denied): neither done nor failed. */
  denied?: boolean
}

/** `s` cut to `max` characters, ending in "…" when it was cut. */
export const ellipsize = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s)
