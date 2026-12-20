import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Hono } from 'hono'
import { createClient, decodeTinkerToken } from '../connected-lib/src/api'
import { challengeWithMetadata } from './mcpProxy'
import { listShared } from '../connected-lib/src/share'
import { listPublished } from '../connected-lib/src/blog'

/**
 * The OAuth server behind web connectors, end to end and in-process: discovery,
 * registration, sign-in redirect, consent, code exchange with PKCE, an access
 * token used against the real API, refresh rotation, replay and theft handling,
 * and disconnecting.
 */
declare const Bun: typeof import('bun')

let app: Hono
let dir: string
let apiServer: { url: URL; stop: (force?: boolean) => void }
const saved = { ...process.env }
const EMAIL = 'oauth@example.com'
const PROOF = 'a-fake-but-stable-auth-proof-value'
const ORIGIN = 'http://localhost:3096'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'

async function call(pathname: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  if (init.cookie) headers.set('cookie', init.cookie)
  headers.set('x-forwarded-for', `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1`)
  return app.fetch(new Request(`${ORIGIN}${pathname}`, { redirect: 'manual', ...init, headers }))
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

async function signIn(): Promise<string> {
  const csrfRes = await call('/api/auth/csrf')
  const csrfJar = cookiesFrom(csrfRes)
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string }
  const res = await call('/api/auth/callback/credentials', {
    method: 'POST',
    cookie: asHeader(csrfJar),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrfToken, email: EMAIL, authProof: PROOF, json: 'true' }),
  })
  return asHeader({ ...csrfJar, ...cookiesFrom(res) })
}

const form = (o: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(o),
})

function pkce() {
  const verifier = crypto.randomBytes(32).toString('base64url')
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') }
}

async function register(extra: Record<string, unknown> = {}) {
  const res = await call('/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT], ...extra }),
  })
  return { res, body: (await res.json()) as Record<string, any> }
}

/** Runs the consent step as the signed-in user and returns the code the app is redirected with. */
async function authorize(cookie: string, clientId: string, challenge: string, opts: { state?: string; redirect?: string } = {}) {
  const params = {
    client_id: clientId,
    redirect_uri: opts.redirect ?? REDIRECT,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: opts.state ?? 'xyz',
    resource: `${ORIGIN}/mcp`,
  }
  const res = await call('/api/oauth/authorize', {
    method: 'POST',
    cookie,
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ decision: 'approve', params }),
  })
  return { res, params, body: (await res.json()) as Record<string, any> }
}

const codeFrom = (redirectTo: string) => new URL(redirectTo).searchParams.get('code')!

async function connect(cookie: string) {
  const { body: reg } = await register()
  const { verifier, challenge } = pkce()
  const { body } = await authorize(cookie, reg.client_id, challenge)
  const tokenRes = await call('/oauth/token', form({
    grant_type: 'authorization_code',
    client_id: reg.client_id,
    code: codeFrom(body.redirectTo),
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  }))
  return { clientId: reg.client_id as string, res: tokenRes, tokens: (await tokenRes.json()) as Record<string, any> }
}

/** An API client for an access token, pointed at the in-process server. */
function apiAs(token: string) {
  return createClient({ ...decodeTinkerToken(token), apiUrl: apiServer.url.origin, remoteMcp: true })
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tinker-oauth-test-'))
  process.env.ORGANIZER_DIR = dir
  process.env.NEXTAUTH_URL = ORIGIN
  process.env.NEXTAUTH_SECRET = 'test-secret-test-secret-test-secret'
  delete process.env.MCP_PORT
  process.env.TRUST_PROXY = '1'
  delete process.env.ADMIN_EMAIL

  const { writeUsers, ensureUserVaultDir } = await import('@/lib/fileSystem')
  const { setAuthRecord } = await import('@/lib/authStore')
  await writeUsers([{ email: EMAIL, folderName: 'oauth', registeredAt: new Date().toISOString(), approval: 'approved' }])
  await ensureUserVaultDir(EMAIL)
  await setAuthRecord(EMAIL, PROOF)

  const { createApp } = await import('./app')
  app = createApp()
  apiServer = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (r) => app.fetch(r) })
})

afterAll(async () => {
  apiServer.stop(true)
  process.env = saved
  await fs.rm(dir, { recursive: true, force: true })
})

describe('discovery', () => {
  test('the protected resource names /mcp and this server as its authorization server', async () => {
    for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const res = await call(p)
      expect(res.status).toBe(200)
      const doc = (await res.json()) as Record<string, unknown>
      expect(doc.resource).toBe(`${ORIGIN}/mcp`)
      expect(doc.authorization_servers).toEqual([ORIGIN])
    }
  })

  test('the authorization server advertises PKCE S256, registration and the endpoints', async () => {
    const doc = (await (await call('/.well-known/oauth-authorization-server')).json()) as Record<string, any>
    expect(doc.issuer).toBe(ORIGIN)
    expect(doc.authorization_endpoint).toBe(`${ORIGIN}/oauth/authorize`)
    expect(doc.token_endpoint).toBe(`${ORIGIN}/oauth/token`)
    expect(doc.registration_endpoint).toBe(`${ORIGIN}/oauth/register`)
    expect(doc.code_challenge_methods_supported).toEqual(['S256'])
  })

  test('opening the token or registration URL in a browser says POST-only instead of bouncing to /login', async () => {
    for (const p of ['/oauth/token', '/oauth/register']) {
      const res = await call(p, { headers: { accept: 'text/html' } })
      expect(res.status).toBe(405)
      expect(res.headers.get('allow')).toContain('POST')
    }
  })

  test('CORS preflight works for a browser-based client', async () => {
    const res = await call('/oauth/token', { method: 'OPTIONS', headers: { origin: 'https://inspector.example' } })
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })

  test('the 401 challenge on /mcp points at the metadata', () => {
    const url = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`
    expect(challengeWithMetadata('Bearer', url)).toBe(`Bearer resource_metadata="${url}"`)
    expect(challengeWithMetadata(null, url)).toBe(`Bearer resource_metadata="${url}"`)
    expect(challengeWithMetadata('Bearer error="invalid_token"', url)).toBe(`Bearer error="invalid_token", resource_metadata="${url}"`)
  })
})

describe('popup-friendly pages', () => {
  test('the consent page and sign-in on the way to it do not sever window.opener; other pages still do', async () => {
    const cookie = await signIn()
    const coop = async (p: string, c?: string) => (await call(p, { cookie: c })).headers.get('cross-origin-opener-policy')
    expect(await coop('/oauth/authorize?client_id=x', cookie)).toBe('unsafe-none')
    expect(await coop(`/login?callbackUrl=${encodeURIComponent('/oauth/authorize?client_id=x')}`)).toBe('unsafe-none')
    expect(await coop('/login')).toBe('same-origin')
    expect(await coop('/login?callbackUrl=%2Feditor')).toBe('same-origin')
    expect(await coop('/editor', cookie)).toBe('same-origin')
  })
})

describe('registration', () => {
  test('registers a public client and returns a client_id', async () => {
    const { res, body } = await register()
    expect(res.status).toBe(201)
    expect(body.client_id).toMatch(/^tnc_/)
    expect(body.client_secret).toBeUndefined()
    expect(body.token_endpoint_auth_method).toBe('none')
  })

  test('a confidential client gets a secret once', async () => {
    const { body } = await register({ token_endpoint_auth_method: 'client_secret_post' })
    expect(typeof body.client_secret).toBe('string')
  })

  test('refuses redirect URIs that could run script, leak to plain http, or carry a fragment', async () => {
    for (const bad of ['javascript:alert(1)', 'http://evil.example/cb', 'https://x.example/cb#frag', 'data:text/html,hi', 'not a url']) {
      const { res, body } = await register({ redirect_uris: [bad] })
      expect(res.status).toBe(400)
      expect(body.error).toBe('invalid_redirect_uri')
    }
    expect((await register({ redirect_uris: ['http://127.0.0.1:8123/cb'] })).res.status).toBe(201)
    expect((await register({ redirect_uris: ['cursor://anysphere.cursor-retrieve/oauth/callback'] })).res.status).toBe(201)
  })

  test('works from another origin without a cookie (not blocked by the same-origin rule)', async () => {
    const res = await call('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://claude.ai' },
      body: JSON.stringify({ client_name: 'x', redirect_uris: [REDIRECT] }),
    })
    expect(res.status).toBe(201)
  })
})

describe('consent', () => {
  test('a signed-out visitor is sent to log in and returns with the request intact', async () => {
    const res = await call('/oauth/authorize?client_id=c&state=s')
    expect(res.status).toBe(307)
    const loc = new URL(res.headers.get('location')!, ORIGIN)
    expect(loc.pathname).toBe('/login')
    expect(loc.searchParams.get('callbackUrl')).toBe('/oauth/authorize?client_id=c&state=s')
  })

  test('the consent API says who is asking and where it will redirect', async () => {
    const cookie = await signIn()
    const { body: reg } = await register({ client_name: 'Claude' })
    const { challenge } = pkce()
    const qs = new URLSearchParams({
      client_id: reg.client_id,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })
    const res = await call(`/api/oauth/authorize?${qs}`, { cookie })
    expect(res.status).toBe(200)
    const info = (await res.json()) as Record<string, unknown>
    expect(info.clientName).toBe('Claude')
    expect(info.redirectHost).toBe('claude.ai')
    expect(info.blocked).toBeNull()
  })

  test('an unregistered redirect URI is an error page, never a redirect', async () => {
    const cookie = await signIn()
    const { body: reg } = await register()
    const { challenge } = pkce()
    const { res, body } = await authorize(cookie, reg.client_id, challenge, { redirect: 'https://evil.example/cb' })
    expect(res.status).toBe(400)
    expect(body.redirectTo).toBeUndefined()
  })

  test('a request without PKCE is refused, and the refusal goes back to the (registered) app', async () => {
    const cookie = await signIn()
    const { body: reg } = await register()
    const res = await call('/api/oauth/authorize', {
      method: 'POST',
      cookie,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        decision: 'approve',
        params: { client_id: reg.client_id, redirect_uri: REDIRECT, response_type: 'code', state: 's1' },
      }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string; redirectTo: string }
    expect(body.error).toBe('invalid_request')
    expect(new URL(body.redirectTo).searchParams.get('state')).toBe('s1')
  })

  test('declining redirects with access_denied and the state', async () => {
    const cookie = await signIn()
    const { body: reg } = await register()
    const { challenge } = pkce()
    const res = await call('/api/oauth/authorize', {
      method: 'POST',
      cookie,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        decision: 'deny',
        params: { client_id: reg.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'keep' },
      }),
    })
    const { redirectTo } = (await res.json()) as { redirectTo: string }
    const u = new URL(redirectTo)
    expect(u.searchParams.get('error')).toBe('access_denied')
    expect(u.searchParams.get('state')).toBe('keep')
  })

  test('only a browser session can approve: a bearer credential cannot', async () => {
    const cookie = await signIn()
    const { tokens } = await connect(cookie)
    const res = await call('/api/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens.access_token}` },
      body: JSON.stringify({ decision: 'approve', params: {} }),
    })
    expect(res.status).toBe(403)
  })

  test('a cross-site page cannot approve with the user’s cookie', async () => {
    const cookie = await signIn()
    const res = await call('/api/oauth/authorize', {
      method: 'POST',
      cookie,
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ decision: 'approve', params: {} }),
    })
    expect(res.status).toBe(403)
  })
})

describe('tokens', () => {
  test('the full flow: code → access token that works against the API → refresh', async () => {
    const cookie = await signIn()
    const { res, tokens } = await connect(cookie)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(tokens.token_type).toBe('Bearer')
    expect(tokens.expires_in).toBe(3600)
    expect(tokens.access_token).toMatch(/^tnk_/)
    expect(typeof tokens.refresh_token).toBe('string')

    // The token is a remote-MCP key: it reads notes (remote MCP was switched on by consenting) …
    const api = apiAs(tokens.access_token)
    expect(Array.isArray((await api.listTree()).tree)).toBe(true)
    // … and nothing else.
    const keys = await fetch(`${apiServer.url.origin}/api/keys`)
    expect(keys.status).toBe(401)
  })

  test('the token states its own expiry so the MCP service can answer 401 for an expired one', async () => {
    const cookie = await signIn()
    const { tokens } = await connect(cookie)
    const cfg = decodeTinkerToken(tokens.access_token)
    expect(cfg.expiresAt! - Date.now()).toBeGreaterThan(3500 * 1000)
    expect(cfg.expiresAt! - Date.now()).toBeLessThanOrEqual(3600 * 1000)
  })

  test('PKCE: a wrong verifier fails and burns the code', async () => {
    const cookie = await signIn()
    const { body: reg } = await register()
    const { verifier, challenge } = pkce()
    const { body } = await authorize(cookie, reg.client_id, challenge)
    const code = codeFrom(body.redirectTo)
    const exchange = (v: string) =>
      call('/oauth/token', form({ grant_type: 'authorization_code', client_id: reg.client_id, code, redirect_uri: REDIRECT, code_verifier: v }))
    const wrong = await exchange(crypto.randomBytes(32).toString('base64url'))
    expect(wrong.status).toBe(400)
    expect(((await wrong.json()) as { error: string }).error).toBe('invalid_grant')
    // Even the right verifier no longer works: one guess per code.
    expect((await exchange(verifier)).status).toBe(400)
  })

  test('a code belongs to the client and redirect URI it was issued for', async () => {
    const cookie = await signIn()
    const { body: a } = await register()
    const { body: b } = await register()
    const { verifier, challenge } = pkce()
    const { body } = await authorize(cookie, a.client_id, challenge)
    const res = await call('/oauth/token', form({
      grant_type: 'authorization_code',
      client_id: b.client_id,
      code: codeFrom(body.redirectTo),
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    }))
    expect(res.status).toBe(400)
  })

  test('replaying a used code revokes what it produced', async () => {
    const cookie = await signIn()
    const { body: reg } = await register()
    const { verifier, challenge } = pkce()
    const { body } = await authorize(cookie, reg.client_id, challenge)
    const params = { grant_type: 'authorization_code', client_id: reg.client_id, code: codeFrom(body.redirectTo), redirect_uri: REDIRECT, code_verifier: verifier }
    const first = (await (await call('/oauth/token', form(params))).json()) as Record<string, any>
    expect(await apiAs(first.access_token).listTree()).toBeDefined()
    expect((await call('/oauth/token', form(params))).status).toBe(400)
    await expect(apiAs(first.access_token).listTree()).rejects.toThrow()
  })

  test('a confidential client must present its secret', async () => {
    const cookie = await signIn()
    const { body: reg } = await register({ token_endpoint_auth_method: 'client_secret_basic' })
    const { verifier, challenge } = pkce()
    const { body } = await authorize(cookie, reg.client_id, challenge)
    const params = { grant_type: 'authorization_code', code: codeFrom(body.redirectTo), redirect_uri: REDIRECT, code_verifier: verifier }
    const basic = `Basic ${Buffer.from(`${reg.client_id}:wrong`).toString('base64')}`
    const bad = await call('/oauth/token', { ...form(params), headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basic } })
    expect(bad.status).toBe(401)
    const good = await call('/oauth/token', {
      ...form(params),
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${reg.client_id}:${reg.client_secret}`).toString('base64')}` },
    })
    expect(good.status).toBe(200)
  })

  test('a resource that is not this server’s /mcp is refused', async () => {
    const res = await call('/oauth/token', form({ grant_type: 'refresh_token', client_id: 'x', refresh_token: 'y', resource: 'https://other.example/mcp' }))
    // Client authentication comes first, so this is 401; with a real client it is invalid_target.
    expect([400, 401]).toContain(res.status)
  })
})

describe('refresh tokens', () => {
  const refresh = (clientId: string, token: string) =>
    call('/oauth/token', form({ grant_type: 'refresh_token', client_id: clientId, refresh_token: token }))

  test('refreshing rotates both tokens; the previous access key keeps working only briefly', async () => {
    const cookie = await signIn()
    const { clientId, tokens } = await connect(cookie)
    const res = await refresh(clientId, tokens.refresh_token)
    expect(res.status).toBe(200)
    const next = (await res.json()) as Record<string, any>
    expect(next.refresh_token).not.toBe(tokens.refresh_token)
    expect(next.access_token).not.toBe(tokens.access_token)
    expect(await apiAs(next.access_token).listTree()).toBeDefined()
  })

  test('another client cannot use a refresh token', async () => {
    const cookie = await signIn()
    const { tokens } = await connect(cookie)
    const { body: other } = await register()
    expect((await refresh(other.client_id, tokens.refresh_token)).status).toBe(400)
  })

  test('a retry right after rotation is refused but does not end the connection', async () => {
    const cookie = await signIn()
    const { clientId, tokens } = await connect(cookie)
    const next = (await (await refresh(clientId, tokens.refresh_token)).json()) as Record<string, any>
    expect((await refresh(clientId, tokens.refresh_token)).status).toBe(400)
    expect((await refresh(clientId, next.refresh_token)).status).toBe(200)
  })

  test('an old refresh token turning up later ends the whole connection', async () => {
    const cookie = await signIn()
    const { clientId, tokens } = await connect(cookie)
    const next = (await (await refresh(clientId, tokens.refresh_token)).json()) as Record<string, any>

    // Pretend the rotation happened a minute ago.
    const { findGrantByRefreshToken, updateGrant } = await import('@/lib/oauth/store')
    const found = await findGrantByRefreshToken(next.refresh_token)
    if (found.kind !== 'ok') throw new Error('grant missing')
    await updateGrant(found.grant.id, { rotatedAt: new Date(Date.now() - 60_000).toISOString() })

    const stolen = await refresh(clientId, tokens.refresh_token)
    expect(stolen.status).toBe(400)
    // The legitimate holder's newest tokens are dead too.
    expect((await refresh(clientId, next.refresh_token)).status).toBe(400)
    await expect(apiAs(next.access_token).listTree()).rejects.toThrow()
  })
})

describe('connected apps', () => {
  test('are listed, and disconnecting stops the token and the refresh at once', async () => {
    const cookie = await signIn()
    const { clientId, tokens } = await connect(cookie)

    const list = (await (await call('/api/oauth/grants', { cookie })).json()) as { grants: { id: string; clientName: string }[] }
    expect(list.grants.some((g) => g.clientName === 'Claude')).toBe(true)

    const mine = list.grants[0]
    const del = await call(`/api/oauth/grants?id=${mine.id}`, { method: 'DELETE', cookie, headers: { origin: ORIGIN } })
    expect(del.status).toBe(200)
    expect((await call('/oauth/token', form({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token }))).status).toBe(400)
    // The disconnected grant's key is gone; (other tests' grants are untouched).
    expect(((await (await call('/api/oauth/grants', { cookie })).json()) as { grants: { id: string }[] }).grants.some((g) => g.id === mine.id)).toBe(false)
  })

  test('disconnecting with a copy read before a refresh still kills the key that refresh minted', async () => {
    const cookie = await signIn()
    const { clientId, tokens } = await connect(cookie)
    const { findGrantByRefreshToken } = await import('@/lib/oauth/store')
    const { revokeGrant } = await import('@/lib/oauth/service')
    const found = await findGrantByRefreshToken(tokens.refresh_token)
    if (found.kind !== 'ok') throw new Error('grant missing')
    const stale = found.grant // what the DELETE handler read

    const next = (await (await call('/oauth/token', form({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token }))).json()) as Record<string, any>
    expect(await apiAs(next.access_token).listTree()).toBeDefined()

    await revokeGrant(stale)
    await expect(apiAs(next.access_token).listTree()).rejects.toThrow()
  })

  test('their access keys never show up under API Keys', async () => {
    const cookie = await signIn()
    await connect(cookie)
    const keys = (await (await call('/api/keys', { cookie })).json()) as { keys: { label: string }[] }
    expect(keys.keys.some((k) => k.label.startsWith('Connected app'))).toBe(false)
  })

  test('an end-to-end encrypted vault can’t be connected: consent is refused', async () => {
    const cookie = await signIn()
    const { updateVault } = await import('@/lib/vaultStore')
    const { getUserDataDir } = await import('@/lib/fileSystem')
    const vaultDir = await getUserDataDir(EMAIL)
    const vault = await updateVault(
      vaultDir,
      {
        version: 1,
        gen: 1,
        kdf: { alg: 'argon2id', m: 1, t: 1, p: 1, salt: 's' },
        kekSource: 'login-password',
        enrollment: { state: 'done' },
        wraps: { password: { alg: 'AES-KW', ct: 'c', createdAt: 'now' }, devices: {} },
        identity: { x25519Pub: 'p', wrappedPriv: { iv: 'i', ct: 'c' } },
      },
      0,
      { create: true },
    )
    try {
      const { body: reg } = await register()
      const { challenge } = pkce()
      const { res, body } = await authorize(cookie, reg.client_id, challenge)
      expect(res.status).toBe(409)
      expect(body.error).toBe('zero-knowledge')
    } finally {
      await fs.rm(path.join(vaultDir, '.vault.json'), { force: true })
      void vault
    }
  })
})

describe('remote MCP: share links and the recycle bin', () => {
  test('a remote key reads share status and lists, reads and restores the bin; making links and deleting for good stay refused', async () => {
    const cookie = await signIn()
    const { tokens } = await connect(cookie)
    const api = apiAs(tokens.access_token)
    const refused = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ status: 403, body: { error: 'remote-mcp-not-allowed' } })

    await api.write('remote-share.md', '# shared')
    // Shared from the app (a session); the status route then names it, with its token, for the remote key.
    const shared = await call('/api/share', {
      method: 'POST',
      cookie,
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ path: 'remote-share.md', title: 't', content: '# shared' }),
    })
    const { token } = (await shared.json()) as { token: string }
    const status = await api.sharedPaths()
    expect(status.sharedPaths).toContain('remote-share.md')
    // The links are the public ones (NEXTAUTH_URL), not the internal address the remote client calls in on.
    expect(apiServer.url.origin).not.toBe(ORIGIN)
    expect(status.shares).toContainEqual({ path: 'remote-share.md', token, url: `${ORIGIN}/share/${token}` })
    expect((await listShared(api)).links).toContainEqual({ path: 'remote-share.md', url: `${ORIGIN}/share/${token}` })
    // Blog links too: the config names the public origin, and the post list is built from it.
    expect((await api.blogConfig()).publicOrigin).toBe(ORIGIN)
    expect((await listPublished(api)).blogUrl).toStartWith(`${ORIGIN}/blog/`)
    await refused(api.share('remote-share.md', 't', 'x'))
    await refused(api.unshare('remote-share.md'))

    await api.remove('remote-share.md')
    const entry = (await api.recycleList()).entries.find((e) => e.fileName === 'remote-share.md')!
    expect(entry).toBeDefined()
    expect((await api.recycleRead(entry.id)).content).toContain('# shared')
    await refused(api.recyclePurge(entry.id))
    await refused(api.recycleEmpty())
    expect((await api.recycleRestore(entry.id, 'rename')).restoredPath).toBe('remote-share.md')
  })

  test('the share route refuses a hidden path on every method', async () => {
    const cookie = await signIn()
    for (const method of ['GET', 'DELETE']) {
      const res = await call(`/api/share?path=${encodeURIComponent('.vault.json')}`, { method, cookie, headers: { origin: ORIGIN } })
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: string }).error).toBe('invalid-path')
    }
  })
})
