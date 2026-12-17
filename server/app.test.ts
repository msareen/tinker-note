import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Hono } from 'hono'

/**
 * The whole server in-process (`createApp().fetch`), against a throwaway
 * ORGANIZER_DIR: gate, auth endpoints, the route table and the page guards
 * wired together, the way a browser or the CLI sees them.
 */
let app: Hono
let dir: string
const saved = { ...process.env }
const EMAIL = 'tester@example.com'
const PROOF = 'a-fake-but-stable-auth-proof-value'

async function call(pathname: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.cookie) headers.set('cookie', init.cookie)
  headers.set('x-forwarded-for', `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1`)
  return app.fetch(new Request(`http://localhost:3097${pathname}`, { redirect: 'manual', ...init, headers }))
}

function cookiesFrom(res: Response): Record<string, string> {
  const jar: Record<string, string> = {}
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';')
    const eq = pair.indexOf('=')
    jar[pair.slice(0, eq)] = pair.slice(eq + 1)
  }
  return jar
}
const asHeader = (jar: Record<string, string>) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')

async function signIn(email = EMAIL, authProof = PROOF): Promise<{ res: Response; body: { url: string }; cookie: string }> {
  const csrfRes = await call('/api/auth/csrf')
  const csrfJar = cookiesFrom(csrfRes)
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string }
  const res = await call('/api/auth/callback/credentials', {
    method: 'POST',
    cookie: asHeader(csrfJar),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrfToken, email, authProof, json: 'true' }),
  })
  const body = (await res.json()) as { url: string }
  return { res, body, cookie: asHeader({ ...csrfJar, ...cookiesFrom(res) }) }
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tinker-server-test-'))
  process.env.ORGANIZER_DIR = dir
  process.env.NEXTAUTH_URL = 'http://localhost:3097'
  process.env.NEXTAUTH_SECRET = 'test-secret-test-secret-test-secret'
  delete process.env.MCP_PORT
  process.env.TRUST_PROXY = '1' // each call below claims its own X-Forwarded-For; trust it so the rate limits stay per-call
  delete process.env.ADMIN_EMAIL

  const { writeUsers, ensureUserVaultDir } = await import('@/lib/fileSystem')
  const { setAuthRecord } = await import('@/lib/authStore')
  await writeUsers([
    { email: EMAIL, folderName: 'tester', registeredAt: new Date().toISOString(), approval: 'approved' },
    { email: 'pending@example.com', folderName: 'pending', registeredAt: new Date().toISOString(), approval: 'pending' },
  ])
  await ensureUserVaultDir(EMAIL)
  await setAuthRecord(EMAIL, PROOF)
  await setAuthRecord('pending@example.com', PROOF)

  const { createApp } = await import('./app')
  app = createApp()
})

afterAll(async () => {
  process.env = saved
  await fs.rm(dir, { recursive: true, force: true })
})

describe('API gate and table', () => {
  test('a signed-out API call is 401 JSON', async () => {
    const res = await call('/api/files')
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
  })

  test('the public capability probe answers without a session', async () => {
    const res = await call('/api/cli-auth')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ cliAuth: 1 })
  })

  test('an unknown /api path is a JSON 404 (never the SPA shell), once signed in', async () => {
    const { cookie } = await signIn()
    const res = await call('/api/does-not-exist', { cookie })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Not found' })
  })

  test('a method the route lacks is 405 with Allow', async () => {
    const { cookie } = await signIn()
    const res = await call('/api/version', { method: 'DELETE', cookie })
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('GET')
  })

  test('a garbage Bearer token on /api is a route-level 401 "Invalid API key"', async () => {
    const res = await call('/api/files', { headers: { authorization: 'Bearer nonsense' } })
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Invalid API key' })
  })
})

describe('/api/auth (next-auth wire protocol)', () => {
  test('csrf: returns a token, sets the cookie once, then reuses the token for a valid cookie', async () => {
    const first = await call('/api/auth/csrf')
    const jar = cookiesFrom(first)
    const { csrfToken } = (await first.json()) as { csrfToken: string }
    expect(csrfToken).toMatch(/^[0-9a-f]{64}$/)
    expect(Object.keys(jar)).toEqual(['next-auth.csrf-token'])
    expect(first.headers.get('cache-control')).toBe('private, no-cache, no-store')

    const second = await call('/api/auth/csrf', { cookie: asHeader(jar) })
    expect(((await second.json()) as { csrfToken: string }).csrfToken).toBe(csrfToken)
    expect(second.headers.getSetCookie()).toHaveLength(0)
  })

  test('session is {} with no cookie', async () => {
    const res = await call('/api/auth/session')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({})
  })

  test('credentials sign-in: wrong csrf is refused with the csrf marker url and no session', async () => {
    const res = await call('/api/auth/callback/credentials', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrfToken: 'nope', email: EMAIL, authProof: PROOF, json: 'true' }),
    })
    const body = (await res.json()) as { url: string }
    expect(body.url).toBe('http://localhost:3097/api/auth/signin?csrf=true')
    expect(res.headers.getSetCookie().some((c) => c.startsWith('next-auth.session-token='))).toBe(false)
  })

  test('credentials sign-in: wrong proof is 401 CredentialsSignin', async () => {
    const { res, body } = await signIn(EMAIL, 'wrong-proof')
    expect(res.status).toBe(401)
    const url = new URL(body.url)
    expect(url.pathname).toBe('/api/auth/error')
    expect(url.searchParams.get('error')).toBe('CredentialsSignin')
  })

  test('credentials sign-in: an unknown email is indistinguishable from a wrong proof', async () => {
    const { res, body } = await signIn('ghost@example.com', PROOF)
    expect(res.status).toBe(401)
    expect(new URL(body.url).searchParams.get('error')).toBe('CredentialsSignin')
  })

  test('credentials sign-in: a pending account gets PendingApproval and NO session cookie', async () => {
    const { res, body, cookie } = await signIn('pending@example.com')
    expect(res.status).toBe(200)
    expect(body.url).toBe('http://localhost:3097/login?error=PendingApproval')
    expect(cookie).not.toContain('session-token')
  })

  test('credentials sign-in: success issues a session cookie that reads back as the user', async () => {
    const { res, body, cookie } = await signIn()
    expect(res.status).toBe(200)
    expect(body.url).toBe('http://localhost:3097')
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('next-auth.session-token='))!
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Lax')
    expect(setCookie).toContain('Path=/')

    const session = await call('/api/auth/session', { cookie })
    const data = (await session.json()) as { user: { email: string; isAdmin: boolean } }
    expect(data.user.email).toBe(EMAIL)
    expect(data.user.isAdmin).toBe(false)
  })

  test('callbackUrl is honoured when same-origin and ignored when foreign', async () => {
    async function withCallback(callbackUrl: string) {
      const csrfRes = await call('/api/auth/csrf')
      const jar = cookiesFrom(csrfRes)
      const { csrfToken } = (await csrfRes.json()) as { csrfToken: string }
      const res = await call('/api/auth/callback/credentials', {
        method: 'POST',
        cookie: asHeader(jar),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ csrfToken, email: EMAIL, authProof: PROOF, json: 'true', callbackUrl }),
      })
      return ((await res.json()) as { url: string }).url
    }
    expect(await withCallback('/editor')).toBe('http://localhost:3097/editor')
    expect(await withCallback('http://localhost:3097/cli-auth?x=1')).toBe('http://localhost:3097/cli-auth?x=1')
    expect(await withCallback('https://evil.example/steal')).toBe('http://localhost:3097')
    expect(await withCallback('//evil.example/steal')).toBe('http://localhost:3097')
  })

  test('without json=true the callback is a 302 redirect', async () => {
    const csrfRes = await call('/api/auth/csrf')
    const jar = cookiesFrom(csrfRes)
    const { csrfToken } = (await csrfRes.json()) as { csrfToken: string }
    const res = await call('/api/auth/callback/credentials', {
      method: 'POST',
      cookie: asHeader(jar),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrfToken, email: EMAIL, authProof: PROOF, callbackUrl: '/editor' }),
    })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('http://localhost:3097/editor')
  })

  test('the session cookie unlocks protected API routes and sign-out clears it', async () => {
    const { cookie } = await signIn()
    expect((await call('/api/version', { cookie })).status).toBe(200)

    const csrfRes = await call('/api/auth/csrf', { cookie })
    const { csrfToken } = (await csrfRes.json()) as { csrfToken: string }
    const out = await call('/api/auth/signout', {
      method: 'POST',
      cookie,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ csrfToken, callbackUrl: '/login', json: 'true' }),
    })
    expect(((await out.json()) as { url: string }).url).toBe('http://localhost:3097/login')
    const cleared = out.headers.getSetCookie().find((c) => c.startsWith('next-auth.session-token='))!
    expect(cleared).toContain('Max-Age=0')
  })

  test('an approved-then-rejected account loses access on its very next request (requireAuth gate)', async () => {
    const { cookie } = await signIn()
    const { readUsers, writeUsers } = await import('@/lib/fileSystem')
    const users = await readUsers()
    await writeUsers(users.map((u) => (u.email === EMAIL ? { ...u, approval: 'rejected' as const } : u)))
    const res = await call('/api/version', { cookie })
    expect(res.status).toBe(403)
    await writeUsers(users)
  })

  test('a legacy next-auth cookie is accepted on the API', async () => {
    const legacy = (await Bun.file(path.join(import.meta.dir, '..', 'lib', '__fixtures__', 'legacy-next-auth-session.txt')).text()).trim()
    process.env.NEXTAUTH_SECRET = 'legacy-fixture-secret-legacy-fixture'
    const session = await call('/api/auth/session', { cookie: `next-auth.session-token=${legacy}` })
    expect(((await session.json()) as { user: { email: string } }).user.email).toBe('legacy@example.com')
    process.env.NEXTAUTH_SECRET = 'test-secret-test-secret-test-secret'
  })
})

describe('page guards', () => {
  test('/ redirects signed-out visitors to /discover', async () => {
    const res = await call('/')
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('http://localhost:3097/discover')
  })

  test('/ redirects an approved member to /editor', async () => {
    const { cookie } = await signIn()
    const res = await call('/', { cookie })
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('http://localhost:3097/editor')
  })

  test('/editor signed out redirects to /login?callbackUrl=%2Feditor (also with a Bearer header)', async () => {
    for (const headers of [{} as Record<string, string>, { authorization: 'Bearer anything' }]) {
      const res = await call('/editor', { headers })
      expect(res.status).toBe(307)
      expect(res.headers.get('location')).toBe('http://localhost:3097/login?callbackUrl=%2Feditor')
    }
  })

  test('/blog redirects to /discover', async () => {
    const res = await call('/blog')
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('http://localhost:3097/discover')
  })

  test('a trailing slash is redirected away (308), query kept', async () => {
    const res = await call('/login/?error=x')
    expect(res.status).toBe(308)
    expect(res.headers.get('location')).toBe('/login?error=x')
  })

  test('/mcp is not gated; without MCP_PORT it is a plain 404', async () => {
    const res = await call('/mcp')
    expect(res.status).toBe(404)
    expect(res.headers.get('location')).toBeNull()
  })

  test('/api/auth/guard says where an unapproved account must go', async () => {
    const { cookie } = await signIn()
    const ok = await call('/api/auth/guard?path=/editor', { cookie })
    expect(await ok.json()).toEqual({ redirect: null })
    const none = await call('/api/auth/guard?path=/editor')
    expect(await none.json()).toEqual({ redirect: '/login' })
    const other = await call('/api/auth/guard?path=/somewhere-else', { cookie })
    expect(await other.json()).toEqual({ redirect: null })
  })
})

describe('public pages', () => {
  test('/discover renders for anyone, with the empty state and Login link', async () => {
    const res = await call('/discover')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    const html = await res.text()
    expect(html).toContain('Discover')
    expect(html).toContain('No blogs published yet.')
    expect(html).toContain('href="/login"')
  })

  test('an unknown blog, post and share token are real 404s', async () => {
    expect((await call('/blog/does-not-exist')).status).toBe(404)
    expect((await call('/blog/does-not-exist/some-post')).status).toBe(404)
    expect((await call('/share/not-a-real-token')).status).toBe(404)
    expect((await call(`/share/${'x'.repeat(101)}`)).status).toBe(404)
    // …but a dead share link says what happened, rather than a bare "404".
    const gone = await (await call('/share/not-a-real-token')).text()
    expect(gone).toContain('This note is no longer available')
    expect(gone).toContain('It was deleted, or its owner stopped sharing it.')
    expect(gone).toContain('noindex')
  })
})
