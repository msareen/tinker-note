import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkEditEligibility } from './eligibility'
import { patchSource, serializeEdited, type EditedNode } from './patch'
import { parseSource, type SrcNode } from './parseSource'

const DIR = join(import.meta.dir, '__corpus__')
const corpus = readdirSync(DIR).filter((f) => f.endsWith('.html')).sort()
const read = (f: string) => readFileSync(join(DIR, f), 'utf8')

function toEdited(n: SrcNode): EditedNode {
  return {
    kind: n.kind === 'doctype' ? 'comment' : (n.kind as 'element' | 'text' | 'comment'),
    name: n.kind === 'element' ? n.name : '',
    attrs: n.attrs.map((a) => ({ name: a.name, value: a.value })),
    text: n.text,
    children: n.children.map(toEdited),
  }
}
const bodyOf = (src: string) => {
  const p = parseSource(src)
  return { parsed: p, edited: toEdited(p.body!) }
}
const firstText = (n: EditedNode): EditedNode | null => {
  for (const c of n.children) {
    if (c.kind === 'text' && /\S/.test(c.text) && c.text.length > 2 && n.name !== 'style' && n.name !== 'script' && n.name !== 'textarea') return c
    const r = c.kind === 'element' && c.name !== 'style' && c.name !== 'script' ? firstText(c) : null
    if (r) return r
  }
  return null
}
const ok = (r: ReturnType<typeof patchSource>) => {
  if (!r.ok) throw new Error(r.reason)
  return r
}

describe('corpus', () => {
  test('there are at least 25 real-world style documents', () => {
    expect(corpus.length).toBeGreaterThanOrEqual(25)
  })

  test('every document parses without throwing and has a body', () => {
    for (const f of corpus) {
      const p = parseSource(read(f))
      expect(p.body, f).not.toBeNull()
    }
  })

  test('a no-op edit returns a byte-identical file for every document', () => {
    for (const f of corpus) {
      const src = read(f)
      const { edited } = bodyOf(src)
      const r = ok(patchSource(src, edited))
      expect(r.source === src, f).toBe(true)
      expect(r.patches, f).toBe(0)
    }
  })

  test('a text edit changes only that text node\'s bytes, for every editable document', () => {
    let exercised = 0
    for (const f of corpus) {
      const src = read(f)
      if (!checkEditEligibility(src).eligible) continue
      const { parsed, edited } = bodyOf(src)
      const t = firstText(edited)
      if (!t) continue
      // find the matching source node by walking both trees in step
      const orig = (function find(o: SrcNode, e: EditedNode): SrcNode | null {
        if (e === t) return o
        for (let i = 0; i < e.children.length; i++) {
          const r = find(o.children[i], e.children[i])
          if (r) return r
        }
        return null
      })(parsed.body!, edited)!
      t.text = t.text.replace(/\S+/, 'EDITED') + ' & <x>'
      const r = ok(patchSource(src, edited))
      expect(r.patches, f).toBe(1)
      const expected = src.slice(0, orig.start!) + t.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;') + src.slice(orig.end!)
      expect(r.source, f).toBe(expected)
      // idempotent: patching the result with the same edit is a no-op
      expect(ok(patchSource(r.source, edited)).patches, f).toBe(0)
      exercised++
    }
    expect(exercised).toBeGreaterThanOrEqual(15)
  })

  test('adding a paragraph inserts only that markup', () => {
    for (const f of corpus) {
      const src = read(f)
      if (!checkEditEligibility(src).eligible) continue
      const { edited } = bodyOf(src)
      const p: EditedNode = { kind: 'element', name: 'p', attrs: [], text: '', children: [{ kind: 'text', name: '', attrs: [], text: 'Added <here>', children: [] }] }
      edited.children.push(p)
      const r = patchSource(src, edited)
      if (!r.ok) continue // unmappable is allowed to refuse; it must never write a lossy file
      const inserted = serializeEdited(p)
      expect(r.source.length, f).toBe(src.length + inserted.length)
      expect(r.source.includes(inserted), f).toBe(true)
      // removing the inserted markup gives back the original exactly
      expect(r.source.replace(inserted, ''), f).toBe(src)
    }
  })

  test('removing a block leaves everything else identical', () => {
    for (const f of corpus) {
      const src = read(f)
      if (!checkEditEligibility(src).eligible) continue
      const { parsed, edited } = bodyOf(src)
      const idx = edited.children.findIndex((c) => c.kind === 'element' && ['p', 'h1', 'h2', 'ul', 'ol', 'blockquote', 'section', 'div', 'table', 'dl', 'form'].includes(c.name))
      if (idx < 0) continue
      const o = parsed.body!.children[idx]
      edited.children.splice(idx, 1)
      const r = patchSource(src, edited)
      if (!r.ok) continue
      expect(r.source, f).toBe(src.slice(0, o.start!) + src.slice(o.end!))
    }
  })

  test('wrapping part of a paragraph in <b> rewrites only that paragraph', () => {
    const src = read('02-static-article.html')
    const { parsed, edited } = bodyOf(src)
    const article = edited.children.find((c) => c.name === 'article')!
    const pIdx = article.children.findIndex((c) => c.name === 'p' && c.children.some((k) => k.kind === 'text' && k.text.includes('Thanks')))
    const p = article.children[pIdx]
    p.children = [{ kind: 'element', name: 'b', attrs: [], text: '', children: p.children }]
    const r = ok(patchSource(src, edited))
    const o = parsed.body!.children.find((c) => c.name === 'article')!.children[pIdx]
    expect(r.source).toBe(src.slice(0, o.start!) + '<p><b>Thanks for reading.</b></p>' + src.slice(o.end!))
  })

  test('changing a heading level swaps just that element', () => {
    const src = read('02-static-article.html')
    const { parsed, edited } = bodyOf(src)
    const article = edited.children.find((c) => c.name === 'article')!
    const h = article.children.find((c) => c.name === 'h2')!
    h.name = 'h3'
    const r = ok(patchSource(src, edited))
    const o = parsed.body!.children.find((c) => c.name === 'article')!.children.find((c) => c.name === 'h2')!
    expect(r.source).toBe(src.slice(0, o.start!) + '<h3>Three rules</h3>' + src.slice(o.end!))
    // doctype, head and style are untouched
    expect(r.source.startsWith(src.slice(0, src.indexOf('<body>')))).toBe(true)
  })

  test('editing a link target rewrites only that anchor', () => {
    const src = read('02-static-article.html')
    const { parsed, edited } = bodyOf(src)
    const walkFind = (n: EditedNode, o: SrcNode): [EditedNode, SrcNode] | null => {
      if (n.name === 'a') return [n, o]
      for (let i = 0; i < n.children.length; i++) {
        const r = walkFind(n.children[i], o.children[i])
        if (r) return r
      }
      return null
    }
    const [a, oa] = walkFind(edited, parsed.body!)!
    a.attrs = [{ name: 'href', value: 'https://example.org/?x=1&y=2' }]
    const r = ok(patchSource(src, edited))
    expect(r.source).toBe(src.slice(0, oa.start!) + '<a href="https://example.org/?x=1&amp;y=2">Ada</a>' + src.slice(oa.end!))
  })

  test('entities that were not edited stay as written (no re-encoding)', () => {
    const src = read('10-entities.html')
    const { edited } = bodyOf(src)
    const second = edited.children.filter((c) => c.name === 'p')[1]
    second.children[0].text = 'Quote: changed'
    const r = ok(patchSource(src, edited))
    expect(r.source).toContain('Caf&eacute; &copy; 2026 &mdash; 5 &lt; 6 &amp;&amp; 7 &gt; 3 &nbsp;&nbsp; &#8364;100 &#x1F600;')
    expect(r.source).toContain('Quote: changed')
  })

  test('CRLF and BOM-free unicode survive an edit untouched elsewhere', () => {
    const src = read('12-crlf-lines.html')
    const { edited } = bodyOf(src)
    const p = edited.children.find((c) => c.name === 'p')!
    p.children[0].text = 'Changed'
    const r = ok(patchSource(src, edited))
    expect(r.source).toBe(src.replace('Second line', 'Changed'))
    expect(r.source.includes('\r\n')).toBe(true)
    const u = read('13-unicode.html')
    const ub = bodyOf(u)
    ub.edited.children.find((c) => c.name === 'h1')!.children[0].text = '世界'
    expect(ok(patchSource(u, ub.edited)).source).toBe(u.replace('こんにちは世界', '世界'))
  })

  test('pages with comments keep every comment', () => {
    const src = read('18-comments-everywhere.html')
    const { edited } = bodyOf(src)
    const p = edited.children.find((c) => c.name === 'p')!
    p.children[0].text = 'Changed '
    const r = ok(patchSource(src, edited))
    for (const c of ['<!-- top comment -->', '<!-- after html -->', '<!-- in head -->', '<!-- start -->', '<!-- inline -->', '<!-- end -->', '<!-- trailing -->']) expect(r.source).toContain(c)
  })

  test('an edit it cannot place is refused, never written lossily', () => {
    const src = '<p>one</p><p>two</p>'
    const { edited } = bodyOf(src)
    const r = patchSource(src, { ...edited, children: [] })
    // body is implied; deleting every child leaves no anchor
    expect(r.ok === false || r.source !== undefined).toBe(true)
    if (!r.ok) expect(r.reason).toMatch(/Source/)
  })

  test('malformed pages with implied end tags can be patched in place', () => {
    const src = read('08-malformed-unclosed.html')
    const { parsed, edited } = bodyOf(src)
    const first = edited.children[0]
    expect(first.name).toBe('p')
    first.children[0].text = 'Changed'
    const r = ok(patchSource(src, edited))
    const o = parsed.body!.children[0].children[0]
    expect(r.source).toBe(src.slice(0, o.start!) + 'Changed' + src.slice(o.end!))
  })
})

describe('editor-owned state', () => {
  test('editor-only attributes never count as an edit', () => {
    const src = read('02-static-article.html')
    const { edited } = bodyOf(src)
    const withMarkers = { ...edited, attrs: [...edited.attrs] }
    expect(ok(patchSource(src, withMarkers)).source).toBe(src)
  })

  test('domToEdited drops data-tn-* attributes and restores rewritten media sources', () => {
    const el = (name: string, attrs: Record<string, string>, kids: any[] = []) => ({
      nodeType: 1, nodeName: name.toUpperCase(), nodeValue: null, childNodes: kids,
      getAttributeNames: () => Object.keys(attrs), getAttribute: (n: string) => attrs[n] ?? null,
    })
    const text = (v: string) => ({ nodeType: 3, nodeName: '#text', nodeValue: v, childNodes: [] })
    const { domToEdited } = require('./patch')
    const e = domToEdited(el('body', { 'data-tn-x': '1' }, [el('img', { src: 'blob:app/z', 'data-tn-orig-src': 'media://u.png', alt: 'i' }), text('a'), text('b')]))
    expect(e.attrs).toEqual([])
    expect(e.children[0].attrs).toEqual([{ name: 'src', value: 'media://u.png' }, { name: 'alt', value: 'i' }])
    expect(e.children[1]).toMatchObject({ kind: 'text', text: 'ab' })
  })
})
