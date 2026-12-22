import { IMAGE_OMITTED, type Item } from './sessions'

export const EARLIER_OBSERVATION = 'Earlier observation before the latest instructions.'

type Capture = { index: number; key: 'content' | 'output'; part: number; detail: unknown; userView: boolean }

function omit(context: Item[], { index, key, part }: Capture, text: string) {
  // Items and parts can still be referenced by the journal and a socket prefix.
  const item = context[index]!
  const parts = item[key] as Item[]
  context[index] = { ...item, [key]: parts.with(part, { type: 'input_text', text }) }
}

/** Compact a transient desktop request before counting recent tool images. */
export function compactDesktopContext(context: Item[], protectedImages = new Set<Item>()): void {
  const observations = new Set<unknown>()
  const retained = new Map<string, Capture>()
  let previous: Capture | undefined
  let dropPlaceholder = false
  for (const [index, item] of context.entries()) {
    if (item.type === 'function_call' && item.name === 'mcp__computer__look_at_screen' && item.arguments === '{}')
      observations.add(item.call_id)
    const key = item.role === 'user' ? 'content' : item.type === 'function_call_output' ? 'output' : null
    if (!key) continue
    const parts = item[key]
    if (!Array.isArray(parts)) continue
    for (const [part, image] of parts.entries()) {
      if (image.type !== 'input_image') continue
      const url = image.image_url
      if (typeof url !== 'string' || !url.startsWith('data:image/')) {
        previous = undefined
        continue
      }
      const current: Capture = { index, key, part, detail: image.detail, userView: key === 'content' }
      const earlier = retained.get(url)
      if (earlier && earlier.detail === current.detail) {
        // An unchanged, unmasked look can append to the existing socket prefix.
        // A refresh or masked action needs a replay anyway. Keep its own pixels.
        if (earlier === previous && key === 'output' && observations.has(item.call_id)) {
          omit(context, current, '[Screenshot unchanged from preceding capture, which may be omitted.]')
          continue
        }
        // A superseded first decision can leave two adjacent user snapshots.
        // Drop only the host's placeholder when the refresh itself matches.
        if (earlier.index === 0 && earlier.key === 'content' && index === 1 && key === 'content') {
          const first = context[0]!.content as Item[]
          dropPlaceholder = first.length === 2 && first[0]?.text === EARLIER_OBSERVATION
        }
        // The normal cutoff applies only to tool images. Moving a user view
        // to its latest matching result must not make that view evictable.
        if (earlier.userView && key === 'output') {
          current.userView = true
          protectedImages.add(image)
        }
        omit(context, earlier, IMAGE_OMITTED)
      }
      retained.set(url, current)
      previous = current
    }
  }

  if (dropPlaceholder) context.shift()
}
