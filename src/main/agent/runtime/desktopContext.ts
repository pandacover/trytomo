import { IMAGE_OMITTED, type Item } from './sessions'
import { WITHHELD_ARGUMENTS } from './minimal'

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
    // A steering snapshot can place labeled historical references before
    // its current view. Keep those pixels paired with their own labels even
    // if an identical view turns up again in the executor's receipts.
    const livePart = key === 'content' ? parts.findLastIndex(p => p.type === 'input_image') : -1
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
      if (part < livePart) {
        // An explicit reference supersedes an earlier matching capture,
        // but later tool results must never relocate the reference itself.
        retained.delete(url)
        previous = undefined
        continue
      }
      retained.set(url, current)
      previous = current
    }
  }

  if (dropPlaceholder) context.shift()
}

// A masked desktop result already requires a full replay. Changing the
// encoding after an unmasked look would break an otherwise exact prefix.
function maskedCapture(context: Item[]) {
  const call = context.at(-2)
  const result = context.at(-1)
  if (call?.type !== 'function_call' || call.arguments !== WITHHELD_ARGUMENTS ||
      typeof call.name !== 'string' || !call.name.startsWith('mcp__computer__') ||
      result?.type !== 'function_call_output' || call.call_id !== result.call_id || !Array.isArray(result.output)) return
  const images = (result.output as Item[]).filter(p => p.type === 'input_image')
  return images.length === 1 ? images[0] : undefined
}

/** One per minimal attempt. Apply ready replacements synchronously, then
 * prepare at most one future replay off-thread while inference runs. The
 * caller never needs to wait for the encoder, even on cancellation. */
export function createDesktopImageOptimizer() {
  const prefix = 'data:image/jpeg;base64,'
  type Candidate = { smaller?: string; selected?: boolean }
  let prepared = new Map<string, Candidate>()
  let worker: Worker | undefined
  let finish: ((data?: string) => void) | undefined
  let closed = false
  function close() {
    if (closed) return
    closed = true
    finish?.()
    worker?.terminate()
    prepared.clear()
  }
  function optimize(context: Item[], protectedImages: ReadonlySet<Item>) {
    if (closed) return
    const current = maskedCapture(context)
    let reference: Item | undefined

    // Reuse exactly the same encoding on subsequent sends. Release copies
    // when the grouped window or a steering refresh drops their originals.
    const active = new Map<string, Candidate>()
    for (const [index, item] of context.entries()) {
      const key = item.role === 'user' ? 'content' : item.type === 'function_call_output' ? 'output' : null
      if (!key || !Array.isArray(item[key])) continue
      const parts = item[key] as Item[]
      const livePart = key === 'content' ? parts.findLastIndex(p => p.type === 'input_image') : -1
      for (const [part, image] of parts.entries()) {
        const url = image.image_url
        if (image.type !== 'input_image' || typeof url !== 'string' || protectedImages.has(image)) continue
        if (part === livePart) continue
        if (part < livePart) reference = image
        const candidate = prepared.get(url)
        if (!candidate) continue
        active.set(url, candidate)
        if (!candidate.smaller || (key === 'output' && index === context.length - 1)) continue
        // Only introduce a changed prefix on a masked call. Keep using that
        // encoding on later appends, even when the last result has no view.
        if (!current && !candidate.selected) continue
        candidate.selected = true
        const previous = context[index]!
        context[index] = { ...previous, [key]: (previous[key] as Item[]).with(part, { ...image, image_url: candidate.smaller }) }
      }
    }
    prepared = active

    const source = current ?? reference
    if (!source || finish || protectedImages.has(source)) return
    const url = source.image_url
    if (typeof url !== 'string' || !url.startsWith(prefix + '/9j/') || prepared.has(url)) return
    const candidate: Candidate = {}
    prepared.set(url, candidate)
    const pending = Promise.withResolvers<void>()
    finish = data => {
      if (data && prefix.length + data.length < url.length) candidate.smaller = prefix + data
      finish = undefined
      pending.resolve()
    }
    try {
      if (!worker) {
        worker = new Worker(new URL('./jpegWorker.ts', import.meta.url), { smol: true, env: {}, ref: false })
        worker.onmessage = ({ data }) => finish?.(data)
        worker.onerror = close
        worker.addEventListener('close', close)
      }
      worker.postMessage(url.slice(prefix.length))
    } catch {
      close()
    }
    return pending.promise
  }
  return Object.assign(optimize, { close })
}
