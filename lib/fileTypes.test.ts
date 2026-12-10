import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  FILE_TYPES,
  fileTypeOf,
  htmlToSearchText,
  isHtmlPath,
  isMarkdownPath,
  isNotePath,
  mimeOfNote,
  noteExtension,
  searchableText,
  stripNoteExtension,
  takesFrontmatter,
} from './fileTypes'

describe('file type registry', () => {
  test('recognises markdown and html, case-insensitively, and nothing else', () => {
    for (const p of ['a.md', 'dir/A.MD', 'x.html', 'x.HTM', 'a/b/c.Html']) expect(isNotePath(p)).toBe(true)
    for (const p of ['a.txt', 'a.md.bak', 'a', 'md', '.md.swp', 'a.htmlx', 'a.markdown']) expect(isNotePath(p)).toBe(false)
  })

  test('markdown stays the only type that takes frontmatter', () => {
    expect(takesFrontmatter('a.md')).toBe(true)
    expect(takesFrontmatter('a.html')).toBe(false)
    expect(isMarkdownPath('a.html')).toBe(false)
    expect(isHtmlPath('a.htm')).toBe(true)
  })

  test('strips and reports the extension as written', () => {
    expect(stripNoteExtension('notes/a.md')).toBe('notes/a')
    expect(stripNoteExtension('page.HTML')).toBe('page')
    expect(stripNoteExtension('plain.txt')).toBe('plain.txt')
    expect(noteExtension('page.HTML')).toBe('.HTML')
    expect(noteExtension('a.md')).toBe('.md')
    expect(noteExtension('a.txt')).toBe('')
  })

  test('mime types', () => {
    expect(mimeOfNote('a.md')).toBe('text/markdown')
    expect(mimeOfNote('a.htm')).toBe('text/html')
    expect(mimeOfNote('a.bin')).toBe('application/octet-stream')
  })

  test('html search text drops tags, scripts, styles and comments but keeps words and entities', () => {
    const t = htmlToSearchText('<html><head><style>p{color:red}</style><script>var secret=1</script></head><body><!-- hid --><h1>Hello &amp; welcome</h1><p>Caf&eacute; <b>bold</b></p></body></html>')
    expect(t).toContain('Hello & welcome')
    expect(t).toContain('bold')
    expect(t).not.toMatch(/secret|color:red|hid|<|>/)
    expect(searchableText('a.md', '<b>raw</b>')).toBe('<b>raw</b>')
    expect(searchableText('a.html', '<b>raw</b>')).toBe('raw')
  })

  test('the CLI copy (connected-lib) is identical, so it cannot drift', () => {
    const a = readFileSync(new URL('./fileTypes.ts', import.meta.url), 'utf8')
    const b = readFileSync(new URL('../connected-lib/src/fileTypes.ts', import.meta.url), 'utf8')
    expect(b).toBe(a)
  })

  test('every registered extension is lower-case with a dot and unique', () => {
    const all = FILE_TYPES.flatMap((t) => t.extensions)
    expect(new Set(all).size).toBe(all.length)
    for (const e of all) expect(e).toMatch(/^\.[a-z0-9]+$/)
    expect(fileTypeOf('x.md')?.id).toBe('md')
  })
})
