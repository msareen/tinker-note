import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSource, walk } from './parseSource'
import { buildRenderCopy, neutraliseCss, RENDER_CSP } from './renderCopy'

const DIR = join(import.meta.dir, '__corpus__')
const corpus = readdirSync(DIR).filter((f) => f.endsWith('.html')).sort()

const hazards = (html: string): string[] => {
  const found: string[] = []
  walk(parseSource(html).root, (n) => {
    if (n.kind !== 'element') return
    if (['script', 'iframe', 'object', 'embed', 'base', 'frame', 'applet', 'template', 'link'].includes(n.name)) found.push(`<${n.name}>`)
    if (n.name === 'meta' && n.attrs.some((a) => a.name === 'http-equiv' && !/content-security-policy/i.test(a.value))) found.push('meta-http-equiv')
    for (const a of n.attrs) {
      if (a.name.startsWith('on')) found.push(a.name)
      if (['action', 'formaction'].includes(a.name)) found.push(a.name)
      if (/^\s*javascript:/i.test(a.value.replace(/[\u0000- ]/g, ''))) found.push('javascript:')
    }
  })
  return found
}

describe('render copy (view mode)', () => {
  test('every corpus document renders without throwing and leaves no hazard in the copy', () => {
    for (const f of corpus) {
      const out = buildRenderCopy(readFileSync(join(DIR, f), 'utf8'), { mode: 'view' })
      expect(hazards(out), f).toEqual([])
    }
  })

  test('the CSP is the first thing in the head', () => {
    const out = buildRenderCopy('<!doctype html><html><head><title>t</title></head><body>x</body></html>', { mode: 'view' })
    const head = out.slice(out.indexOf('<head>'))
    expect(head.startsWith('<head><meta http-equiv="Content-Security-Policy"')).toBe(true)
    expect(out).toContain(RENDER_CSP.replace(/'/g, "'"))
    expect(RENDER_CSP).toContain("default-src 'none'")
    expect(RENDER_CSP).not.toContain('script-src *')
  })

  test('a page with a <base>, a meta refresh and a javascript: link is defanged', () => {
    const out = buildRenderCopy(readFileSync(join(DIR, '28-base-and-meta-refresh.html'), 'utf8'), { mode: 'view' })
    expect(out).not.toMatch(/<base/i)
    expect(out).not.toMatch(/http-equiv="refresh"/i)
    const js = buildRenderCopy('<p><a href="javascript:alert(1)">x</a> <a href=" JaVa\tScRiPt:alert(2)">y</a> <img src="javascript:alert(3)"></p>', { mode: 'view' })
    expect(js).not.toMatch(/javascript:/i)
  })

  test('event handlers, form actions and svg scripts are removed', () => {
    const out = buildRenderCopy('<body onload="a()"><div onclick="b()" ONMOUSEOVER="c()">x</div><form action="https://evil/x"><button formaction="https://evil/y">go</button></form><svg><script>alert(1)</script><a href="javascript:alert(2)"><text>t</text></a></svg></body>', { mode: 'view' })
    expect(out).not.toMatch(/\son[a-z]+=/i)
    expect(out).not.toMatch(/action=/i)
    expect(out).not.toMatch(/<script/i)
    expect(out).not.toMatch(/javascript:/i)
  })

  test('external links open in a new context with no opener; unsafe schemes lose their href', () => {
    const out = buildRenderCopy('<a href="https://example.com/a">a</a><a href="mailto:x@y.z">m</a><a href="#top">t</a><a href="ftp://x/y">f</a><a href="data:text/html,<b>x</b>">d</a>', { mode: 'view' })
    expect(out).toContain('href="https://example.com/a" target="_blank" rel="noopener noreferrer"')
    expect(out).toContain('href="mailto:x@y.z"')
    expect(out).toContain('href="#top"')
    expect(out).not.toContain('ftp://')
    expect(out).not.toMatch(/href="data:text\/html/)
  })

  test('remote images and tracking pixels are dropped, data: and resolved vault media are kept', () => {
    const resolve = (u: string) => (u.startsWith('media://') ? 'blob:app/abc' : null)
    const out = buildRenderCopy('<img src="https://t.example/p.gif"><img src="data:image/png;base64,AAAA"><img src="media://u.png"><img srcset="https://x/a.png 1x, media://u.png 2x">', { mode: 'view', resolveUrl: resolve })
    expect(out).not.toContain('t.example')
    expect(out).toContain('data:image/png;base64,AAAA')
    expect(out).toContain('src="blob:app/abc"')
    expect(out).toContain('srcset="blob:app/abc 2x"')
  })

  test('css exfiltration vectors are neutralised', () => {
    expect(neutraliseCss('@import url("https://evil/x.css"); p{background:url(https://evil/p.gif)} q{background:url(data:image/png;base64,AA)}')).toBe(' p{background:url()} q{background:url(data:image/png;base64,AA)}')
    const out = buildRenderCopy(readFileSync(join(DIR, '27-style-in-body.html'), 'utf8'), { mode: 'view' })
    expect(out).not.toContain('evil.example')
    expect(out).toContain('.x{color:red}')
  })

  test('the stored source is never modified by rendering', () => {
    const src = readFileSync(join(DIR, '06-saved-webpage.html'), 'utf8')
    const before = src.slice()
    buildRenderCopy(src, { mode: 'view' })
    expect(src).toBe(before)
  })

  test('force-light adds a light colour scheme without touching the document body', () => {
    const out = buildRenderCopy('<html><head></head><body><p>x</p></body></html>', { mode: 'view', forceLight: true })
    expect(out).toContain('color-scheme:light')
  })
})

describe('render copy (edit mode)', () => {
  test('keeps the body exactly as parsed so edits map back, and restores rewritten media', () => {
    const src = '<!doctype html><html><head><base href="x"><title>t</title></head><body><p>a</p><img src="media://u.png" alt="i"></body></html>'
    const out = buildRenderCopy(src, { mode: 'edit', resolveUrl: (u) => (u.startsWith('media://') ? 'blob:app/z' : null) })
    expect(out).not.toMatch(/<base/i)
    expect(out).toContain('src="blob:app/z"')
    expect(out).toContain('data-tn-orig-src="media://u.png"')
    expect(out).toContain('<p>a</p>')
  })

  test('a stray <link> or <base> in the body is left in place so the tree keeps its shape', () => {
    const out = buildRenderCopy('<body><p>a</p><link rel="stylesheet" href="x.css"><p>b</p></body>', { mode: 'edit' })
    expect(out).toContain('<link rel="stylesheet" href="x.css">')
  })
})
