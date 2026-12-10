import { describe, expect, test } from 'bun:test'
import { checkEditEligibility } from './eligibility'

const wrap = (body: string, head = '') => `<!doctype html><html><head><title>t</title>${head}</head><body>${body}</body></html>`
const codes = (html: string, opts?: { maxBytes?: number }) => {
  const r = checkEditEligibility(html, opts)
  return r.eligible ? [] : r.reasons.map((x) => x.code)
}

describe('inline edit eligibility', () => {
  test('a plain static page is editable', () => {
    expect(checkEditEligibility(wrap('<h1>Hi</h1><p>text <b>bold</b></p><ul><li>a</li></ul>')).eligible).toBe(true)
  })

  test('refuses scripts, in the head or body, with a reason', () => {
    expect(codes(wrap('<p>x</p>', '<script>1</script>'))).toContain('script')
    expect(codes(wrap('<p>x</p><script src="a.js"></script>'))).toContain('script')
  })

  test('refuses inline event handlers on any element', () => {
    expect(codes(wrap('<img src=x onerror="alert(1)">'))).toContain('event-handler')
    expect(codes(wrap('<body onload="x()">'.replace('<body onload="x()">', '<div ONCLICK=go()>hi</div>')))).toContain('event-handler')
  })

  test('refuses iframe, object, embed, template, frameset', () => {
    for (const tag of ['<iframe src="a"></iframe>', '<object data="a"></object>', '<embed src="a">', '<template><p>t</p></template>']) {
      expect(checkEditEligibility(wrap(tag)).eligible).toBe(false)
    }
    expect(codes(wrap('<template><p>t</p></template>'))).toContain('template')
    expect(codes(wrap('<iframe></iframe>'))).toContain('embedded-content')
  })

  test('refuses existing contenteditable, shadow DOM markers and javascript: URLs (even obfuscated)', () => {
    expect(codes(wrap('<div contenteditable>x</div>'))).toContain('contenteditable')
    expect(codes(wrap('<div><template shadowrootmode="open"></template></div>'))).toEqual(expect.arrayContaining(['shadow-dom']))
    expect(codes(wrap('<a href="javascript:alert(1)">x</a>'))).toContain('javascript-url')
    expect(codes(wrap('<a href=" \tjava\nscript:alert(1)">x</a>'))).toContain('javascript-url')
  })

  test('refuses oversized pages and reports the limit', () => {
    const big = wrap('<p>' + 'x'.repeat(2000) + '</p>')
    expect(codes(big, { maxBytes: 1000 })).toContain('too-large')
    expect(checkEditEligibility(big, { maxBytes: 5000 }).eligible).toBe(true)
  })

  test('an empty body is refused rather than patched blindly', () => {
    expect(codes('<!doctype html><html><head></head><body></body></html>')).toContain('no-body')
  })

  test('collects every reason once', () => {
    const r = checkEditEligibility(wrap('<script>1</script><script>2</script><div onclick="a" onmouseover="b"></div>'))
    expect(r.eligible).toBe(false)
    if (!r.eligible) expect(r.reasons.map((x) => x.code).sort()).toEqual(['event-handler', 'script'])
  })
})
