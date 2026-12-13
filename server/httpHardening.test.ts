import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { createSecurityHarness, type SecurityHarness } from '../lib/testing/securityHarness'
import { _resetAllForTests, _bucketCountForTests, checkRateLimit } from '../lib/rateLimit'
import { getClientIp } from '../lib/clientIp'
import { getAppOrigin } from '../lib/appUrl'

/**
 * Phase 3 of feature/security-hardening (HTTP hardening):
 *   S-04  security headers          S-05  client IP, bucket cap, body limits
 *   S-07  open redirect             S-11  app origin / Secure / cross-origin writes
 */
let h: SecurityHarness
const env = { ...process.env }

beforeAll(async () => {
  h = await createSecurityHarness()
})
afterAll(async () => {
  await h.cleanup()
})
afterEach(() => {
  for (const k of ['TRUST_PROXY', 'NEXTAUTH_URL', 'APP_URL']) {
    if (env[k] === undefined) delete process.env[k]
    else process.env[k] = env[k]
  }
  process.env.NEXTAUTH_URL = 'http://localhost:3097'
  delete process.env.TRUST_PROXY
  _resetAllForTests()
})

const hasDist = fs.existsSync(path.join(process.cwd(), 'dist', 'index.html'))

describe('S-04: baseline security headers', () => {
  const BASELINE: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'cross-origin-opener-policy': 'same-origin',
  }

  function expectBaseline(res: Response) {
    for (const [k, v] of Object.entries(BASELINE)) expect(res.headers.get(k)).toBe(v)
    const pp = res.headers.get('permissions-policy') ?? ''
    expect(pp).toContain('camera=()')
    expect(pp).toContain('geolocation=()')
    expect(pp).toContain('microphone=(self)')
  }

  test('S-04: API responses (JSON, errors, 404) carry the baseline and may not be framed', async () => {
    for (const res of [
      await h.call('/api/version', { cookie: h.alice.cookie }),
      await h.call('/api/files'), // 401
      await h.call('/api/does-not-exist', { cookie: h.alice.cookie }), // 404
    ]) {
      expectBaseline(res)
      expect(res.headers.get('x-frame-options')).toBe('DENY')
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    }
  })

  test('S-04: redirects carry the baseline too', async () => {
    const res = await h.call('/editor')
    expect(res.status).toBe(307)
    expectBaseline(res)
  })

  test('S-04: server-rendered public pages get an enforced strict CSP', async () => {
    const res = await h.call('/discover')
    expect(res.status).toBe(200)
    expectBaseline(res)
    const csp = res.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("default-src 'self'")
    expect(csp).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/)
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/)
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("base-uri 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
  })

  test('S-04: the theme-init script on public pages is exactly the hashed one', async () => {
    const { createHash } = await import('node:crypto')
    const { THEME_INIT_SCRIPT } = await import('./pages/shell')
    const html = await (await h.call('/discover')).text()
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
    expect(inline).toEqual([THEME_INIT_SCRIPT]) // no other inline script to allow
    const hash = createHash('sha256').update(THEME_INIT_SCRIPT).digest('base64')
    const csp = (await h.call('/discover')).headers.get('content-security-policy') ?? ''
    expect(csp).toContain(`'sha256-${hash}'`)
  })

  test.skipIf(!hasDist)('S-04: the SPA shell gets a report-only CSP plus an enforced frame-ancestors', async () => {
    const res = await h.call('/login')
    expect(res.status).toBe(200)
    expectBaseline(res)
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'none'")
    const ro = res.headers.get('content-security-policy-report-only') ?? ''
    expect(ro).toContain("default-src 'self'")
    expect(ro).toContain("object-src 'none'")
  })

  test('S-04: media responses keep their own sandbox CSP (the middleware does not overwrite it)', async () => {
    const dir = path.join(h.alice.dir, '.media')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'a.png'), 'x')
    fs.writeFileSync(path.join(h.alice.dir, '.media.json'), JSON.stringify({ version: 1, entries: [{ id: 'm', name: 'a', filename: 'a.png', type: 'image/png', size: 1, uploadedAt: 'x' }] }))
    const res = await h.call('/api/media?path=a.png', { cookie: h.alice.cookie })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toContain('sandbox')
  })

  test('S-04: HSTS only when the app origin is https', async () => {
    expect((await h.call('/api/version', { cookie: h.alice.cookie })).headers.get('strict-transport-security')).toBeNull()
    process.env.NEXTAUTH_URL = 'https://notes.example.com'
    const res = await h.call('/api/files')
    expect(res.headers.get('strict-transport-security')).toMatch(/^max-age=\d+/)
  })
})

describe('S-05: client IP and rate limits', () => {
  const salt = (headers: Record<string, string>) =>
    app().fetch(
      new Request('http://localhost:3097/api/auth/salt', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ email: 'nobody@example.com' }),
      }),
    )
  const app = () => h.app

  test('S-05: by default a spoofed X-Forwarded-For does not change the bucket', async () => {
    let last = 0
    for (let i = 0; i < 31; i++) last = (await salt({ 'x-forwarded-for': `203.0.113.${i + 1}` })).status
    expect(last).toBe(429) // 30 per minute from one (socket-less) client, however many addresses it claims
  })

  test('S-05: with TRUST_PROXY=cloudflare, CF-Connecting-IP selects the bucket', async () => {
    process.env.TRUST_PROXY = 'cloudflare'
    for (let i = 0; i < 31; i++) {
      expect((await salt({ 'cf-connecting-ip': `198.51.100.${i + 1}`, 'x-forwarded-for': '9.9.9.9' })).status).toBe(200)
    }
    let last = 0
    for (let i = 0; i < 31; i++) last = (await salt({ 'cf-connecting-ip': '198.51.100.200' })).status
    expect(last).toBe(429)
  })

  test('S-05: getClientIp parses each TRUST_PROXY mode', () => {
    const req = (h: Record<string, string>) => new Request('http://x/', { headers: h })
    expect(getClientIp(req({ 'x-forwarded-for': '1.2.3.4' }))).toBe('unknown')
    process.env.TRUST_PROXY = '1'
    expect(getClientIp(req({ 'x-forwarded-for': '6.6.6.6, 1.2.3.4' }))).toBe('1.2.3.4') // rightmost hop only
    process.env.TRUST_PROXY = '2'
    expect(getClientIp(req({ 'x-forwarded-for': '6.6.6.6, 1.2.3.4, 10.0.0.1' }))).toBe('1.2.3.4')
    expect(getClientIp(req({ 'x-forwarded-for': '10.0.0.1' }))).toBe('unknown') // fewer hops than trusted
    process.env.TRUST_PROXY = 'cloudflare'
    expect(getClientIp(req({ 'cf-connecting-ip': '5.6.7.8', 'x-forwarded-for': '1.1.1.1' }))).toBe('5.6.7.8')
    expect(getClientIp(req({ 'cf-connecting-ip': 'not an ip' }))).toBe('unknown')
    process.env.TRUST_PROXY = 'none'
    expect(getClientIp(req({ 'cf-connecting-ip': '5.6.7.8', 'x-forwarded-for': '1.1.1.1' }))).toBe('unknown')
  })

  test('S-05: the bucket map stays under its cap under a flood of distinct keys', () => {
    for (let i = 0; i < 25_000; i++) checkRateLimit(`flood:${i}`, { maxAttempts: 1, windowMs: 60_000 })
    expect(_bucketCountForTests()).toBeLessThanOrEqual(10_000)
  })

  test('S-05: an over-long key is bounded rather than stored whole', () => {
    expect(checkRateLimit('k'.repeat(100_000), { maxAttempts: 1, windowMs: 60_000 })).toBe(true)
    expect(checkRateLimit('k'.repeat(100_000), { maxAttempts: 1, windowMs: 60_000 })).toBe(false)
  })

  test('S-05: a spent bucket is not evicted early by the cap (a limited key stays limited)', () => {
    checkRateLimit('victim', { maxAttempts: 1, windowMs: 60_000 })
    expect(checkRateLimit('victim', { maxAttempts: 1, windowMs: 60_000 })).toBe(false)
    for (let i = 0; i < 5_000; i++) checkRateLimit(`other:${i}`, { maxAttempts: 1, windowMs: 60_000 })
    expect(checkRateLimit('victim', { maxAttempts: 1, windowMs: 60_000 })).toBe(false)
  })
})

describe('S-05: request body limits', () => {
  test('S-05: a 1 MB body to /api/auth/register is refused with 413 without being parsed', async () => {
    const res = await h.call('/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'a@example.com', junk: 'x'.repeat(1_000_000) }),
    })
    expect(res.status).toBe(413)
  })

  test('S-05: the same holds for a body with no Content-Length (chunked)', async () => {
    const big = new Uint8Array(1_000_000).fill(120)
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(big)
        c.close()
      },
    })
    const res = await h.app.fetch(
      new Request('http://localhost:3097/api/auth/salt', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.9.9' },
        body: stream,
        // @ts-expect-error Bun/undici streaming request bodies need duplex
        duplex: 'half',
      }),
    )
    expect(res.status).toBe(413)
  })

  test('S-05: /api/vault and /api/keys have their own small caps', async () => {
    const big = JSON.stringify({ x: 'y'.repeat(600_000) })
    expect((await h.call('/api/vault', { method: 'PUT', cookie: h.alice.cookie, headers: { 'content-type': 'application/json' }, body: big })).status).toBe(413)
    expect((await h.call('/api/keys', { method: 'POST', cookie: h.alice.cookie, headers: { 'content-type': 'application/json' }, body: big })).status).toBe(413)
  })

  test('S-05: normal notes and a media upload still pass (regression)', async () => {
    const note = await h.json('/api/files', h.alice, 'POST', { path: 'big-ish.md', content: 'x'.repeat(2_000_000) })
    expect(note.status).toBe(200)
    const form = new FormData()
    form.set('file', new File([new Uint8Array(3_000_000)], 'v.mp4', { type: 'video/mp4' }))
    expect((await h.call('/api/media/upload', { method: 'POST', cookie: h.alice.cookie, body: form })).status).toBe(200)
  })
})

describe('S-07: redirects never leave the site', () => {
  const CASES = ['//evil.example/', '/\\evil.example/', '/%2f%2fevil.example/', '///evil.example/', '//evil.example//']

  test('S-07: a trailing-slash redirect for a signed-in user stays on this origin', async () => {
    for (const p of CASES) {
      const res = await h.call(p, { cookie: h.alice.cookie })
      const loc = res.headers.get('location')
      if (loc === null) {
        expect([200, 404]).toContain(res.status)
        continue
      }
      const resolved = new URL(loc, 'http://localhost:3097')
      expect(resolved.origin).toBe('http://localhost:3097')
      expect(loc.startsWith('//')).toBe(false)
      expect(loc.startsWith('/\\')).toBe(false)
    }
  })

  test('S-07: signed-out visitors cannot be bounced off-site either', async () => {
    for (const p of CASES) {
      const res = await h.call(p)
      const loc = res.headers.get('location')
      if (loc) expect(new URL(loc, 'http://localhost:3097').origin).toBe('http://localhost:3097')
    }
  })

  test('S-07: the ordinary trailing-slash redirect still works, query kept', async () => {
    const res = await h.call('/login/?error=x')
    expect(res.status).toBe(308)
    expect(res.headers.get('location')).toBe('/login?error=x')
  })
})

describe('S-11: app origin and cookies', () => {
  test('S-11: X-Forwarded-Host is ignored unless a proxy is trusted', () => {
    delete process.env.NEXTAUTH_URL
    delete process.env.APP_URL
    const req = new Request('http://internal:3000/x', { headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' } })
    expect(getAppOrigin(req)).toBe('http://internal:3000')
    process.env.TRUST_PROXY = '1'
    expect(getAppOrigin(req)).toBe('https://evil.example')
  })

  test('S-11: an explicit NEXTAUTH_URL always wins', () => {
    process.env.TRUST_PROXY = '1'
    const req = new Request('http://internal:3000/x', { headers: { 'x-forwarded-host': 'evil.example' } })
    expect(getAppOrigin(req)).toBe('http://localhost:3097')
  })

  test('S-11: the session cookie is Secure when the request is https via a trusted proxy, even if NEXTAUTH_URL is http', async () => {
    const csrfCookie = async (headers: Record<string, string>) =>
      (await h.call('/api/auth/csrf', { headers })).headers.getSetCookie().join('\n')
    process.env.TRUST_PROXY = '1'
    expect(await csrfCookie({ 'x-forwarded-proto': 'https', 'x-forwarded-for': '1.2.3.4' })).toContain('Secure')
    delete process.env.TRUST_PROXY
    expect(await csrfCookie({ 'x-forwarded-proto': 'https' })).not.toContain('Secure')
  })
})

describe('S-11: cross-origin writes with a cookie session', () => {
  const put = (origin: string | undefined, extra: Record<string, string> = {}, cookie: string | undefined = h.alice.cookie) =>
    h.app.fetch(
      new Request('http://localhost:3097/api/files', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(cookie ? { cookie } : {}),
          ...(origin ? { origin } : {}),
          'x-forwarded-for': '10.7.7.7',
          ...extra,
        },
        body: JSON.stringify({ path: `csrf-${Math.random().toString(36).slice(2)}.md`, content: 'x' }),
      }),
    )

  test('S-11: a cross-origin POST with the session cookie is refused', async () => {
    const res = await put('https://evil.example')
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'cross-origin-request' })
  })

  test('S-11: Origin: null, a sibling subdomain and Sec-Fetch-Site: cross-site/same-site are refused', async () => {
    expect((await put('null')).status).toBe(403)
    expect((await put('http://notes.localhost:3097')).status).toBe(403)
    expect((await put(undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await put(undefined, { 'sec-fetch-site': 'same-site' })).status).toBe(403)
  })

  test('S-11: a same-origin POST is allowed', async () => {
    expect((await put('http://localhost:3097')).status).toBe(200)
    expect((await put(undefined, { 'sec-fetch-site': 'same-origin' })).status).toBe(200)
  })

  test('S-11: a request with neither header (not a browser) is allowed', async () => {
    expect((await put(undefined)).status).toBe(200)
  })

  test('S-11: reads are never blocked', async () => {
    const res = await h.app.fetch(new Request('http://localhost:3097/api/files', { headers: { cookie: h.alice.cookie, origin: 'https://evil.example', 'x-forwarded-for': '10.7.7.8' } }))
    expect(res.status).toBe(200)
  })

  test('S-11: a bearer-authenticated cross-origin request is not blocked by the origin check', async () => {
    const res = await put('https://evil.example', { authorization: 'Bearer nonsense' }, undefined)
    expect(res.status).toBe(401) // reached the API key check, not the CSRF refusal
  })

  test('S-11: the origin check follows the configured app origin and a trusted Host', async () => {
    process.env.NEXTAUTH_URL = 'https://notes.example.com'
    // Under an https app URL the cookie carries the __Secure- prefix.
    const cookie = `__Secure-${h.alice.cookie}`
    expect((await put('https://notes.example.com', {}, cookie)).status).toBe(200)
    expect((await put('https://evil.example', {}, cookie)).status).toBe(403)
  })
})
