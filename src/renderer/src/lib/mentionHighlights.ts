import { mentionOffsets } from './mentions'

// The renderer supports value ranges before they appear in TypeScript's DOM types.
type ValueRange = AbstractRange & { disconnect(): void }
type MentionField = HTMLTextAreaElement & { createValueRange?(start: number, end: number): ValueRange }

export const nativeDraftHighlights = !!CSS.highlights && !!(HTMLTextAreaElement.prototype as MentionField).createValueRange

// One registry entry per window. Each message owns only its own ranges, including
// when streaming replaces a Markdown block or switching groups removes the chat.
const highlight = (ranges: (StaticRange | ValueRange)[]) => {
  if (!ranges.length) return
  const name = 'group-mention'
  let layer = CSS.highlights.get(name)
  if (!layer) {
    layer = new Highlight()
    layer.priority = -1
    CSS.highlights.set(name, layer)
  }
  for (const range of ranges) layer.add(range)
  return () => {
    for (const range of ranges) {
      layer.delete(range)
      if ('disconnect' in range) range.disconnect()
    }
    if (!layer.size) CSS.highlights.delete(name)
  }
}

export const highlightDraft = (field: MentionField, matches: ReturnType<typeof mentionOffsets>) =>
  highlight(matches.map(({ start, end }) => field.createValueRange!(start, end)))

export const highlightMessage = (node: HTMLElement, pattern: RegExp) => {
  if (!CSS.highlights) return
  const ranges: StaticRange[] = []
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  for (let child = walker.nextNode(); child; child = walker.nextNode()) {
    const text = (child as Text).data
    if (!text.includes('@') || child.parentElement?.closest('a, code, pre, button')) continue
    for (const { start, end } of mentionOffsets(text, pattern)) {
      ranges.push(new StaticRange({ startContainer: child, startOffset: start, endContainer: child, endOffset: end }))
    }
    if (ranges.length >= 256) break
  }
  return highlight(ranges)
}
