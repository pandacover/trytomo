import DOMPurify from 'dompurify'
import { Marked, type Token, type Tokens, type TokensList } from 'marked'
import { escapeHtml, highlighter } from './highlight.svelte'

const languageOf = (lang: string | undefined) => (lang ?? '').trim().split(/\s+/)[0] ?? ''

const highlightCode = (text: string, language: string) => {
  const hljs = language ? highlighter.hljs : null
  return hljs && hljs.getLanguage(language) ? hljs.highlight(text, { language, ignoreIllegals: true }).value : escapeHtml(text)
}

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    code({ text, lang }: Tokens.Code) {
      const language = languageOf(lang)
      return `<div class="code-block"><div class="code-head"><span>${escapeHtml(language || 'text')}</span><button type="button" class="copy-code" data-copy>Copy</button></div><pre><code class="hljs">${highlightCode(text, language)}</code></pre></div>`
    },
    link({ href, title, tokens }: Tokens.Link) {
      const text = this.parser.parseInline(tokens)
      const t = title ? ` title="${escapeHtml(title)}"` : ''
      return `<a href="${escapeHtml(href)}"${t} target="_blank" rel="noreferrer">${text}</a>`
    }
  }
})

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noreferrer')
  }
})

// DOMPurify reparses options on every call unless configured once.
DOMPurify.setConfig({ ADD_ATTR: ['target', 'data-copy'], FORBID_TAGS: ['style', 'iframe', 'form'] })
const sanitize = (html: string) => DOMPurify.sanitize(html)

/** One window-wide LRU for sanitized blocks and whole messages, bounded by input plus output length. */
const CACHE_CHARS = 8_000_000
const rendered = new Map<string, string | string[]>()
let renderedChars = 0
let renderedHighlighted = false
const sizeOf = (key: string, value: string | string[]) =>
  key.length + (typeof value === 'string' ? value.length : value.reduce((n, s) => n + s.length, 0))
const recall = <V extends string | string[]>(key: string): V | undefined => {
  const value = rendered.get(key)
  if (value === undefined) return undefined
  rendered.delete(key)
  rendered.set(key, value)
  return value as V
}
const keep = (key: string, value: string | string[]) => {
  if (rendered.has(key)) return
  const size = sizeOf(key, value)
  if (size > CACHE_CHARS / 8) return
  rendered.set(key, value)
  renderedChars += size
  for (const [k, v] of rendered) {
    if (renderedChars <= CACHE_CHARS) break
    rendered.delete(k)
    renderedChars -= sizeOf(k, v)
  }
}
/** Code renders plain until highlight.js loads; what was cached before then is dropped. */
const useCache = (highlighted: boolean) => {
  if (highlighted === renderedHighlighted) return
  renderedHighlighted = highlighted
  rendered.clear()
  renderedChars = 0
}
/** Whole messages and blocks are kept under keys that can't meet (a message can be one block). */
const WHOLE = 'w'
const BLOCK = 'b'

// A fence still open at the end of the text needs no closing here: the lexer ends it there.
export const renderMarkdown = (md: string): string => sanitize(marked.parse(md, { async: false }) as string)

/** Top-level blocks whose HTML is complete on its own (raw HTML can open a tag in one block and close it in another). */
const SELF_CONTAINED = new Set(['space', 'paragraph', 'heading', 'code', 'list', 'blockquote', 'table', 'hr'])

export const lexAll = (md: string): TokensList => marked.lexer(md)

/** Reuse the stable prefix of append-only Markdown. Carriage returns change raw offsets,
 * and references or HTML can reach across blocks, so those require a full parse. */
export const tailLexer = (lex: (md: string) => TokensList = lexAll) => {
  let stable: Token[] = []
  let head = ''
  const reset = () => {
    stable = []
    head = ''
  }
  return (md: string, streaming: boolean): TokensList => {
    if (!streaming || !md.startsWith(head) || md.includes('\r')) reset()
    if (!streaming) return lex(md)
    const tail = head ? md.slice(head.length) : md
    const lexed = lex(tail)
    let length = 0
    for (const t of lexed) length += t.raw.length
    if (length !== tail.length || Object.keys(lexed.links).length > 0 || lexed.some((t) => !SELF_CONTAINED.has(t.type))) {
      if (!head) return lexed
      reset()
      return lex(md)
    }
    const all = (head ? stable.concat(lexed) : lexed) as TokensList
    all.links = lexed.links
    // The last two blocks can still change (a line under a paragraph makes it a heading, a list
    // takes in what follows it); the ones before them are final.
    let seen = 0
    let cut = 0
    for (let i = all.length - 1; i >= 0 && cut === 0; i--) if (all[i]!.type !== 'space' && ++seen === 2) cut = i
    if (cut > stable.length) {
      let kept = head.length
      for (let i = stable.length; i < cut; i++) kept += all[i]!.raw.length
      stable = all.slice(0, cut)
      head = md.slice(0, kept)
    }
    return all
  }
}

/** Complete chunks keep their highlighted DOM while streaming. A token spanning two
 * chunks can be miscolored until the fence closes. */
export interface WritingCode {
  lang: string
  chunks: string[]
}
export type Block = string | WritingCode
const CODE_CHUNK = 40

/** Reuse rendered blocks so streaming a long message does not repeatedly highlight earlier code. */
export const blockRenderer = () => {
  let cache = new Map<string, string>()
  const lex = tailLexer()
  let pieces = { lang: '', text: '', html: [] as string[] }
  // A chat reload can render the same message again after its per-block cache is gone.
  let lastMd: string | null = null
  let lastStreaming = false
  let lastBlocks: Block[] = []
  let lastHighlighted = false
  return (md: string, streaming = false, highlighted = true): Block[] => {
    if (highlighted !== lastHighlighted) {
      lastHighlighted = highlighted
      lastMd = null
      cache = new Map()
      pieces = { lang: '', text: '', html: [] }
    }
    if (md === lastMd && streaming === lastStreaming) return lastBlocks
    lastMd = md
    lastStreaming = streaming
    lastBlocks = render(md, streaming)
    return lastBlocks
  }

  function writingCode(code: Tokens.Code): WritingCode {
    const language = languageOf(code.lang)
    if (language !== pieces.lang || !code.text.startsWith(pieces.text)) pieces = { lang: language, text: '', html: [] }
    const lines = code.text.slice(pieces.text.length).split('\n')
    let at = 0
    // A piece is whole once a line follows it.
    for (; at + CODE_CHUNK < lines.length; at += CODE_CHUNK) {
      const text = lines.slice(at, at + CODE_CHUNK).join('\n') + '\n'
      pieces.text += text
      pieces.html.push(highlightCode(text, language))
    }
    return { lang: language || 'text', chunks: [...pieces.html, highlightCode(lines.slice(at).join('\n'), language)] }
  }

  function render(md: string, streaming: boolean): Block[] {
    useCache(lastHighlighted)
    const known = streaming ? undefined : recall<string[]>(WHOLE + md)
    if (known) {
      cache = new Map()
      return known
    }
    const tokens = lex(md, streaming)
    // Reference-style link definitions apply across blocks, so render those messages whole.
    if (Object.keys(tokens.links).length > 0 || tokens.some((t) => !SELF_CONTAINED.has(t.type))) {
      cache = new Map()
      const whole = [renderMarkdown(md)]
      if (!streaming) keep(WHOLE + md, whole)
      return whole
    }
    const next = new Map<string, string>()
    const blocks: Block[] = []
    // While streaming, the last block is still being written, so it stays out of the shared cache
    // (each line would add a version of it).
    const writing = streaming ? tokens.findLastIndex((t) => t.type !== 'space') : -1
    for (const [i, token] of tokens.entries()) {
      if (i === writing && token.type === 'code') {
        blocks.push(writingCode(token as Tokens.Code))
        continue
      }
      let html = cache.get(token.raw) ?? next.get(token.raw) ?? (i === writing ? undefined : recall<string>(BLOCK + token.raw))
      if (html === undefined) {
        // A code block's HTML is all made here, its code escaped by highlight.js or escapeHtml:
        // nothing in it to sanitize, and sanitizing a long highlighted block was most of its cost.
        const made = marked.parser([token])
        html = token.type === 'code' ? made : sanitize(made)
        if (i !== writing) keep(BLOCK + token.raw, html)
      }
      next.set(token.raw, html)
      if (html) blocks.push(html)
    }
    if (!streaming) keep(WHOLE + md, blocks as string[])
    if (writing === -1 || tokens[writing]?.type !== 'code') pieces = { lang: '', text: '', html: [] }
    // Keep only this pass's blocks, so a streaming block's earlier versions don't pile up,
    // and nothing once the message is finished (it doesn't render again).
    cache = streaming ? next : new Map()
    return blocks
  }
}
