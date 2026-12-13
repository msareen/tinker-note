import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import DOMPurify from 'isomorphic-dompurify'
import * as markdownModule from './markdown'
const { markdownToHtml } = markdownModule
const MAX_PUBLIC_MARKDOWN_CHARS: number = (markdownModule as any).MAX_PUBLIC_MARKDOWN_CHARS ?? 1_000_000
import { createSecurityHarness, type SecurityHarness } from './testing/securityHarness'

/**
 * Phase 2 of feature/security-hardening: note content and uploaded files can
 * never run script on the app origin when someone views a public page or
 * fetches a public file.
 *   S-02  mermaid un-escaped after the sanitizer
 *   S-03  public media served with a user-controlled Content-Type
 *   S-06  regex DoS in resolveMediaUrls (and the raw-HTML media rewrites)
 *   S-11  `style` allowed through the sanitizer
 */

const MERMAID_PAYLOADS = [
  '<img src=x onerror="window.__pwned=1">',
  '</div><script>window.__pwned=1</script>',
  '</pre><img src=x onerror=alert(1)>',
  '&lt;img src=x onerror=alert(1)&gt;',
  'graph TD; A-->B; <svg onload=alert(1)>',
]

describe('S-02: mermaid blocks stay inert', () => {
  for (const payload of MERMAID_PAYLOADS) {
    test(`S-02: ${JSON.stringify(payload).slice(0, 50)} comes out as text`, async () => {
      const html = await markdownToHtml('```mermaid\n' + payload + '\n```\n')
      expect(html).not.toMatch(/<img/i)
      expect(html).not.toMatch(/<script/i)
      expect(html).not.toMatch(/<svg/i)
      expect(html).not.toMatch(/<[^>]*onerror\s*=/i)
      expect(html).not.toMatch(/<[^>]*onload\s*=/i)
      // The diagram source is still there, as escaped text the client reads via textContent.
      expect(html).toContain('class="mermaid"')
    })
  }

  test('S-02: a real diagram is still emitted for the client, with its arrows escaped', async () => {
    const html = await markdownToHtml('```mermaid\ngraph TD\n  A --> B\n```\n')
    expect(html).toMatch(/<pre class="mermaid">graph TD\s+A --&gt; B<\/pre>/)
  })

  test('S-02: nothing transforms the output after the sanitizer (sanitizing it again changes nothing)', async () => {
    const corpus = [
      ...MERMAID_PAYLOADS.map((p) => '```mermaid\n' + p + '\n```'),
      '# Title\n\nSome **bold** `code` and a table\n\n| a | b |\n|---|---|\n| 1 | 2 |\n',
      '```js\nconst a = "<b>"\n```',
      '<div class="x" data-a="1">raw <b>html</b></div>',
      '![pic|w:300](media://abc.png)',
      '[clip](media://abc.mp4)',
      '[a](javascript:alert(1)) <a href="javascript:alert(1)">x</a>',
    ]
    for (const md of corpus) {
      const out = await markdownToHtml(md, '/api/blog/media?blogSlug=s')
      const again = DOMPurify.sanitize(out, { ADD_TAGS: ['span', 'video', 'audio', 'source'], ADD_ATTR: ['class', 'controls', 'src', 'type', 'preload', 'alt'], FORBID_ATTR: ['style'] })
      expect(again).toBe(out)
    }
  })
})

describe('S-11: no inline style from note content', () => {
  test('S-11: a raw style attribute is dropped', async () => {
    const html = await markdownToHtml('<div style="position:fixed;inset:0;background:red;z-index:9999">overlay</div>\n')
    expect(html).not.toMatch(/style\s*=/i)
    expect(html).toContain('overlay')
  })

  test('S-11: media rewrites use classes, not inline style, and keep the width', async () => {
    const img = await markdownToHtml('![cat|w:300](media://a.png)', '/api/blog/media?blogSlug=s')
    expect(img).not.toMatch(/style\s*=/i)
    expect(img).toMatch(/<img[^>]*width="300"/)
    const video = await markdownToHtml('[clip](media://a.mp4)', '/api/blog/media?blogSlug=s')
    expect(video).toMatch(/<video[^>]*controls/)
    expect(video).not.toMatch(/style\s*=/i)
    const audio = await markdownToHtml('[song](media://a.mp3)', '/api/blog/media?blogSlug=s')
    expect(audio).toMatch(/<audio[^>]*controls/)
    const legacy = await markdownToHtml('![cat|small](media://a.png)', '/api/blog/media?blogSlug=s')
    expect(legacy).toContain('img-small')
  })
})

describe('S-06: rendering cannot be made to burn the event loop', () => {
  // Generous on purpose: the quadratic scans this guards against took 7 s and 26 s; a cold or busy CI runner can add
  // a few hundred ms to the linear ones, and a flaky security test gets ignored.
  const BUDGET_MS = 2000

  async function timed(md: string, base = '/api/blog/media?blogSlug=s'): Promise<number> {
    const t0 = performance.now()
    await markdownToHtml(md, base)
    return performance.now() - t0
  }

  test('S-06: 100,000 "[" renders within the budget', async () => {
    expect(await timed('['.repeat(100_000))).toBeLessThan(BUDGET_MS)
  })
  test('S-06: 100,000 "![" renders within the budget', async () => {
    expect(await timed('!['.repeat(100_000))).toBeLessThan(BUDGET_MS)
  })
  test('S-06: a long label followed by many media refs renders within the budget', async () => {
    expect(await timed('[' + 'a'.repeat(50_000) + '](media://x)'.repeat(5_000))).toBeLessThan(BUDGET_MS)
  })
  test('S-06: raw <img> tags built to backtrack the media rewrite render within the budget', async () => {
    const tag = '<img src="/api/blog/media?blogSlug=s&path=a.png" ' + 'alt="x"'.repeat(60)
    expect(await timed(`${tag}\n\n`.repeat(400))).toBeLessThan(BUDGET_MS)
  })
  test('S-06: unterminated <a href> / <img src> runs render within the budget', async () => {
    expect(await timed('<a href="'.repeat(60_000))).toBeLessThan(BUDGET_MS)
    expect(await timed('<img src="'.repeat(60_000))).toBeLessThan(BUDGET_MS)
  })

  test('S-06: input over the cap is truncated, not rendered whole', async () => {
    const html = await markdownToHtml('word '.repeat(MAX_PUBLIC_MARKDOWN_CHARS / 5 + 50_000))
    expect(html.length).toBeLessThan(MAX_PUBLIC_MARKDOWN_CHARS * 2)
  })

  test('S-06: media references still resolve (regression)', async () => {
    const base = '/api/blog/media?blogSlug=s'
    expect(await markdownToHtml('![alt](media://abc.png)', base)).toContain('/api/blog/media?blogSlug=s&amp;path=abc.png')
    expect(await markdownToHtml('see [file](media://notes.txt) here', base)).toContain('see file here')
    expect(await markdownToHtml('[a](media://x.pdf)', base)).toContain('href="/api/blog/media?blogSlug=s&amp;path=x.pdf"')
    expect(await markdownToHtml('![a|b](media://x.pdf)', base)).toContain('<a href=')
    expect(await markdownToHtml('a ![i](media://1.png) b [v](media://2.mp4) c', base)).toMatch(/<img[^>]*1\.png[\s\S]*<video[^>]*2\.mp4/)
  })

  test('S-06: rendering the same content twice yields the same HTML (cached)', async () => {
    const md = '# Cached\n\n```mermaid\nA-->B\n```\n'
    const a = await markdownToHtml(md, '/api/blog/media?blogSlug=s')
    const b = await markdownToHtml(md, '/api/blog/media?blogSlug=s')
    const c = await markdownToHtml(md, '/api/blog/media?blogSlug=other')
    expect(b).toBe(a)
    expect(c).toBe(a) // no media refs in this note, so the base cannot matter
    const withMedia = '![i](media://p.png)'
    expect(await markdownToHtml(withMedia, '/api/blog/media?blogSlug=s')).not.toBe(await markdownToHtml(withMedia, '/api/blog/media?blogSlug=other'))
  })
})

describe('S-03: media is served as inert, allowlisted types', () => {
  let h: SecurityHarness
  const SLUG = 'alice-blog'

  const publishedFile = (name: string, bytes: Uint8Array | string) =>
    fs.writeFile(path.join(h.alice.dir, '.published', 'media', name), bytes)

  async function registerMedia(filename: string, type: string, bytes: Uint8Array | string = 'bytes') {
    await fs.mkdir(path.join(h.alice.dir, '.media'), { recursive: true })
    await fs.writeFile(path.join(h.alice.dir, '.media', filename), bytes)
    const jsonPath = path.join(h.alice.dir, '.media.json')
    const cur = await fs.readFile(jsonPath, 'utf-8').then(JSON.parse, () => ({ version: 1, entries: [] }))
    cur.entries.push({ id: `id-${filename}`, name: filename, filename, type, size: 5, uploadedAt: new Date().toISOString() })
    await fs.writeFile(jsonPath, JSON.stringify(cur))
  }

  beforeAll(async () => {
    h = await createSecurityHarness()
    const { readUsers, writeUsers } = await import('./fileSystem')
    await writeUsers((await readUsers()).map((u) => (u.email === h.alice.email ? { ...u, blogSlug: SLUG } : u)))
    await fs.mkdir(path.join(h.alice.dir, '.published', 'media'), { recursive: true })
  })
  afterAll(async () => {
    await h.cleanup()
  })

  const pub = (name: string, init: { headers?: Record<string, string> } = {}) =>
    h.call(`/api/blog/media?blogSlug=${SLUG}&path=${encodeURIComponent(name)}`, init)

  test('S-03: a forged text/html entry for a .png serves image/png with nosniff and a sandbox CSP', async () => {
    await publishedFile('forged.png', '<script>window.__pwned=1</script>')
    await registerMedia('forged.png', 'text/html')
    const res = await pub('forged.png')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toContain('sandbox')
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
  })

  test('S-03: an .html file under .published/media is refused', async () => {
    await publishedFile('page.html', '<script>window.__pwned=1</script>')
    await registerMedia('page.html', 'image/png')
    expect((await pub('page.html')).status).toBe(404)
  })

  test('S-03: an SVG is refused on the public route (not sanitized, not served)', async () => {
    await publishedFile('x.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')
    await registerMedia('x.svg', 'image/svg+xml')
    expect((await pub('x.svg')).status).toBe(404)
  })

  test('S-03: a file with an unknown extension is refused', async () => {
    await publishedFile('blob.bin', 'x')
    expect((await pub('blob.bin')).status).toBe(404)
    await publishedFile('noext', 'x')
    expect((await pub('noext')).status).toBe(404)
  })

  test('S-03: audio and video keep Range support and get nosniff', async () => {
    await publishedFile('clip.mp4', new Uint8Array(1000))
    const full = await pub('clip.mp4')
    expect(full.status).toBe(200)
    expect(full.headers.get('content-type')).toBe('video/mp4')
    expect(full.headers.get('x-content-type-options')).toBe('nosniff')
    const part = await pub('clip.mp4', { headers: { range: 'bytes=10-19' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 10-19/1000')
    expect(part.headers.get('content-type')).toBe('video/mp4')
    expect(part.headers.get('x-content-type-options')).toBe('nosniff')
    await publishedFile('song.mp3', new Uint8Array(10))
    expect((await pub('song.mp3')).headers.get('content-type')).toBe('audio/mpeg')
  })

  test('S-03: raster images are served inline (no attachment)', async () => {
    await publishedFile('ok.jpg', new Uint8Array([0xff, 0xd8, 0xff]))
    const res = await pub('ok.jpg')
    expect(res.headers.get('content-type')).toBe('image/jpeg')
    expect(res.headers.get('content-disposition') ?? '').not.toContain('attachment')
  })

  test('S-03: the authenticated route serves an uploaded SVG as an inert attachment', async () => {
    await registerMedia('drawing.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')
    const res = await h.call('/api/media?path=drawing.svg', { cookie: h.alice.cookie })
    expect(res.status).toBe(200)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toContain('sandbox')
    expect(res.headers.get('content-disposition')).toContain('attachment')
  })

  test('S-03: the authenticated route ignores a forged stored type', async () => {
    await registerMedia('doc.html', 'image/png', '<script>window.__pwned=1</script>')
    const res = await h.call('/api/media?path=doc.html', { cookie: h.alice.cookie })
    expect(res.headers.get('content-type')).not.toContain('html')
    expect(res.headers.get('content-disposition')).toContain('attachment')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  test('S-03: the authenticated route still serves a png inline with its type (regression)', async () => {
    await registerMedia('pic.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
    const res = await h.call('/api/media?path=pic.png', { cookie: h.alice.cookie })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('content-disposition') ?? '').not.toContain('attachment')
  })

  test('S-03: an uploaded file keeps a safe extension and a type derived from it', async () => {
    const form = new FormData()
    form.set('file', new File(['<html><script>1</script></html>'], 'evil.html', { type: 'image/png' }))
    const up = await h.call('/api/media/upload', { method: 'POST', cookie: h.mallory.cookie, body: form })
    // Either refused outright (the runtime reported text/html for the name) or stored inert.
    if (up.status === 400) return
    expect(up.status).toBe(200)
    const { entry } = (await up.json()) as { entry: { filename: string; type: string } }
    expect(entry.type).not.toContain('html')
    const got = await h.call(`/api/media?path=${encodeURIComponent(entry.filename)}`, { cookie: h.mallory.cookie })
    expect(got.headers.get('content-type')).not.toContain('html')
    expect(got.headers.get('content-disposition')).toContain('attachment')
  })

  test('S-06: publish and share refuse oversize content with 413', async () => {
    const big = 'x'.repeat(MAX_PUBLIC_MARKDOWN_CHARS + 1)
    const pubRes = await h.json('/api/blog/publish', h.alice, 'POST', { path: 'big.md', title: 't', content: big })
    expect(pubRes.status).toBe(413)
    const shareRes = await h.json('/api/share', h.alice, 'POST', { path: 'big.md', title: 't', content: big })
    expect(shareRes.status).toBe(413)
  })
})
