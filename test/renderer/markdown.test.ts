import { beforeAll, describe, expect, mock, test } from 'bun:test'
import './svelteModules'

// DOMPurify needs a DOM; what is compared here is the same with or without it.
mock.module('dompurify', () => ({ default: { addHook() {}, setConfig() {}, sanitize: (html: string) => html } }))

type Tokens = Array<{ type: string; raw: string }> & { links: Record<string, unknown> }
type Block = string | { lang: string; chunks: string[] }
// Typed for the renderer (DOM), so the Node typecheck doesn't follow them: loaded by a path held in a variable.
const markdownModule = '../../src/renderer/src/lib/markdown'
const highlightModule = '../../src/renderer/src/lib/highlight.svelte'
let lexAll: (md: string) => Tokens
let tailLexer: (lex?: (md: string) => Tokens) => (md: string, streaming: boolean) => Tokens
let blockRenderer: () => (md: string, streaming?: boolean, highlighted?: boolean) => Block[]
let renderMarkdown: (md: string) => string

beforeAll(async () => {
  await (await import(highlightModule)).loadHighlighter()
  ;({ lexAll, tailLexer, blockRenderer, renderMarkdown } = await import(markdownModule))
})

const F = '```'
const docs: Record<string, string> = {
  basics: ['# Title', '', 'A paragraph', 'that continues.', '', '- one', '- two', '  - nested', '', '1. first', '2. second', '', '> quote', '> more', '', '---', '', 'End.'].join('\n'),
  setext: ['Para one', 'still para', '===', '', 'Another', '---', '', 'text', '', 'Trailing para', '==='].join('\n'),
  fences: ['Intro', '', F + 'js', 'const a = 1', '', 'const b = 2', F, '', 'Mid', '', '~~~py', 'x = 1', F, 'still code', '~~~', '', 'after', '', '````md', F + 'js', 'inner', F, '````', '', 'done'].join('\n'),
  indented: ['Para', '    not code, continuation', '', '    real code', '    more code', '', 'Para 2', '', '\tTabbed code', '', 'end'].join('\n'),
  refs: ['See [the docs][d] and [other].', '', 'More text here.', '', '[d]: https://example.com "Docs"', '', 'After the def.', '', '[other]: https://other.example'].join('\n'),
  html: ['Before', '', '<div>', 'inside', '', 'still?', '</div>', '', 'After', '', '<details><summary>x</summary>', '', 'body', '', '</details>', '', 'tail'].join('\n'),
  tables: ['| a | b |', '|---|---|', '| 1 | 2 |', '| 3 | 4 |', '', 'Para', '', 'a | b', '--|--', '1 | 2', '', 'end'].join('\n'),
  lists: ['- a', '', '- b', '', '  para in b', '', '- c', '', 'not list', '', '* x', '* y', '', '+ z', '', '1. one', '', '   ' + F, '   code in list', '   ' + F, '', '2. two', '', 'end'].join('\n'),
  listTakesIn: ['- a', '', 'para', '', '- b', '', '    deep', '', '  joins b', '', '1. n', '', '   joins n', 'lazy', '', '> q', 'lazy q', '', '    code', 'x'].join('\n'),
  loose: ['text', '', '', '', 'text2', ' ', '   ', 'text3', '', F, 'unclosed fence', 'more'].join('\n'),
  quoteFence: ['> ' + F, '> code in quote', '> ' + F, '', 'para', '', '> quote', 'lazy continuation', '', F, 'x', F].join('\n'),
  crlf: ['line one', '', 'line two', '', F, 'code', F, '', 'end'].join('\r\n'),
  fenceInPara: ['para', F, 'code right after para', F, 'para again', '', 'text ' + F + ' inline-ish', '', '  ' + F, '  indented fence', '  ' + F, '', 'x'].join('\n'),
  longCode: ['Here:', '', F + 'ts', ...Array.from({ length: 130 }, (_, i) => (i % 9 === 0 ? '' : `const v${i} = ${i} // line`)), F, '', 'Then:', '', F, ...Array.from({ length: 95 }, (_, i) => `plain ${i}`)].join('\n')
}
// Exercise transitions between block types in one continuous reply.
docs.mixed = [docs.basics, docs.tables, docs.lists, docs.fences, docs.indented, docs.quoteFence, docs.html].join('\n\n')

function* cuts(doc: string): Generator<[string, number[]]> {
  const byLine: number[] = []
  for (let i = doc.indexOf('\n'); i !== -1; i = doc.indexOf('\n', i + 1)) byLine.push(i)
  yield ['lines', [...byLine, doc.length]]
  if (doc.length <= 1200) yield ['chars', Array.from({ length: doc.length }, (_, i) => i + 1)]
}
const json = (v: unknown) => JSON.stringify(v)

describe('a streaming message lexed from its last blocks on', () => {
  test('gives the same tokens as lexing the whole text, at every cut', () => {
    for (const [name, doc] of Object.entries(docs)) {
      for (const [how, ends] of cuts(doc)) {
        const lex = tailLexer()
        for (const end of ends) {
          const md = doc.slice(0, end)
          const got = lex(md, true)
          const want = lexAll(md)
          if (json(got) !== json(want) || json(got.links) !== json(want.links)) throw new Error(`${name}/${how} differs at ${end}: ${json(md.slice(Math.max(0, end - 60)))}`)
        }
        expect(json(lex(doc, false))).toBe(json(lexAll(doc)))
      }
    }
  })

  test('gives the same blocks as a renderer that sees each text for the first time', () => {
    for (const [name, doc] of Object.entries(docs)) {
      for (const [how, ends] of cuts(doc)) {
        const render = blockRenderer()
        for (const end of ends) {
          const md = doc.slice(0, end)
          if (json(render(md, true, true)) !== json(blockRenderer()(md, true, true))) throw new Error(`${name}/${how} differs at ${end}: ${json(md.slice(Math.max(0, end - 60)))}`)
        }
        expect(json(render(doc, false, true))).toBe(json(blockRenderer()(doc, false, true)))
      }
    }
  })

  test('lexes only the end of a long reply for each line', () => {
    const doc = Array.from({ length: 600 }, (_, i) => `Paragraph ${i} with *some* words and \`code\` in it, long enough to be a line.`).join('\n\n')
    let lexed = 0
    const lex = tailLexer((md) => ((lexed += md.length), lexAll(md)))
    for (let i = doc.indexOf('\n'); i !== -1; i = doc.indexOf('\n', i + 1)) {
      lex(doc.slice(0, i), true)
    }
    expect(lexed).toBeLessThan(doc.length * 6)
  })

  test('lexes the whole text when it is not the last text with more added', () => {
    const lex = tailLexer()
    const first = 'One.\n\nTwo.\n\nThree.\n\nFour'
    lex(first, true)
    for (const md of ['One.\n\nTwo!\n\nThree.\n\nFour and more', 'Short', first + '\r\nwith a return', '']) expect(json(lex(md, true))).toBe(json(lexAll(md)))
  })
})

describe('a code fence still open while a reply streams', () => {
  const stream = (lines: string[]) => {
    const render = blockRenderer()
    let blocks: Block[] = []
    for (let i = 1; i <= lines.length; i++) blocks = render(lines.slice(0, i).join('\n'), true, true)
    return blocks
  }

  test('in a numbered step shows as the step, with no empty code box after it', () => {
    const blocks = stream(['1. Install it:', '   ' + F + 'bash', '   npm install', '   npm run build'])
    expect(blocks.length).toBe(1)
    expect(blocks[0]).toContain('npm run build')
    expect((blocks[0] as string).match(/class="code-block"/g)?.length).toBe(1)
  })

  test('opened with tildes shows its code, with no stray backticks as a last line', () => {
    const blocks = stream(['Here:', '', '~~~py', 'x = 1', 'y = 2'])
    const code = blocks.at(-1) as { lang: string; chunks: string[] }
    expect(blocks).toHaveLength(2)
    expect(code.lang).toBe('py')
    expect(code.chunks.join('')).toContain('x')
    expect(code.chunks.join('')).not.toContain(F)
    expect(renderMarkdown('~~~py\nx = 1')).not.toContain(F)
  })

  test('keeps its whole pieces of 40 lines as it grows, and together they are the code', () => {
    const render = blockRenderer()
    const lines = Array.from({ length: 130 }, (_, i) => (i % 7 === 0 ? '' : `a < b && "line ${i}"`))
    const escaped = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    for (let n = 1; n <= lines.length; n++) {
      const code = render(`${F}\n${lines.slice(0, n).join('\n')}`, true, true).at(-1) as { lang: string; chunks: string[] }
      // A blank last line shows once the next line comes: the lexer takes the text's last line break as the block's end.
      const text = lines.slice(0, n).join('\n').replace(/\n$/, '')
      expect(code.lang).toBe('text')
      expect(code.chunks.join('')).toBe(escaped(text))
      expect(code.chunks.length).toBe(Math.ceil(text.split('\n').length / 40))
      for (const whole of code.chunks.slice(0, -1)) expect(whole.split('\n').length).toBe(41)
    }
  })
})
