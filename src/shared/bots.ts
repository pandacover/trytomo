// The original tint keys now choose doodles. Keep the stored values compatible with existing bots.
export const AVATAR_TINTS = ['plain', 'blue', 'green', 'red', 'warm', 'bear', 'mushroom', 'cloud', 'frog', 'penguin', 'peach', 'moon'] as const
export type AvatarTint = (typeof AVATAR_TINTS)[number]

/** How big a picture may be, as a data URL (Settings shrinks one to 96 px first). */
export const AVATAR_IMAGE_CHARS = 200_000

export type Avatar = { kind: 'mascot' } | { kind: 'doodle'; tint: AvatarTint } | { kind: 'image'; url: string }

/** Reads a stored avatar; unknown values fall back to the plain doodle. */
export const avatarOf = (raw: string | null | undefined): Avatar => {
  if (raw === 'mascot') return { kind: 'mascot' }
  if (raw?.startsWith('image:')) return { kind: 'image', url: raw.slice(6) }
  const tint = raw?.startsWith('tint:') ? AVATAR_TINTS.find((t) => t === raw.slice(5)) : undefined
  return { kind: 'doodle', tint: tint ?? 'plain' }
}

const IMAGE = /^image:data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/

/** An avatar as sent from Settings, or undefined when it isn't one (left unchanged). */
export const cleanAvatar = (v: unknown): string | null | undefined => {
  if (v === null || v === 'mascot') return v
  if (typeof v !== 'string') return undefined
  if (v.startsWith('tint:')) return AVATAR_TINTS.some((t) => `tint:${t}` === v) ? v : undefined
  return v.length <= AVATAR_IMAGE_CHARS && IMAGE.test(v) ? v : undefined
}
