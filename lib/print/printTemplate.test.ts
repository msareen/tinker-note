import { describe, expect, test } from 'bun:test'
import { escapeHtml, MAX_PRINT_TITLE, pdfFileName, printHtml } from './printTemplate'

describe('printHtml', () => {
  test('an A4 page with the title as heading, escaped', () => {
    const html = printHtml({ title: 'Q3 <plan> & "notes"', bodyHtml: '<p>hi</p>', heading: true })
    expect(html).toContain('@page { size: A4;')
    expect(html).toContain('<title>Q3 &lt;plan&gt; &amp; &quot;notes&quot;</title>')
    expect(html).toContain('<h1 class="doc-title">Q3 &lt;plan&gt; &amp; &quot;notes&quot;</h1><p>hi</p>')
    expect(html).not.toContain('<script')
  })

  test('no heading when the note starts with its own', () => {
    expect(printHtml({ title: 'T', bodyHtml: '<h1>T</h1>', heading: false })).not.toContain('doc-title">')
  })

  test('the title is capped', () => {
    const html = printHtml({ title: 'x'.repeat(MAX_PRINT_TITLE + 50), bodyHtml: '', heading: true })
    expect(html).toContain(`<title>${'x'.repeat(MAX_PRINT_TITLE)}</title>`)
  })
})

describe('pdfFileName', () => {
  test('keeps a readable name and drops what file systems refuse', () => {
    expect(pdfFileName('Meeting notes')).toBe('Meeting notes.pdf')
    expect(pdfFileName('a/b\\c:d*e?"f<g>h|i')).toBe('a b c d e f g h i.pdf')
    expect(pdfFileName('..hidden')).toBe('hidden.pdf')
    expect(pdfFileName('   ')).toBe('note.pdf')
    expect(pdfFileName('y'.repeat(300))).toBe(`${'y'.repeat(120)}.pdf`)
  })
})

test('escapeHtml', () => {
  expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
})
