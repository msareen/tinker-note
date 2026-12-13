import type { Hono } from 'hono'
import {
  createAuthorizationUrl,
  exchangeCodeForProfile,
  generateCodeVerifier,
  generateState,
  type GoogleOAuthConfig,
  type GoogleProfile,
} from './googleOAuth'
import {
  SESSION_MAX_AGE_SECONDS,
  authorizeCredentials,
  callbackUrlCookieName,
  csrfCookieName,
  currentEpochFor,
  decodeCurrentSessionToken,
  decodeSessionToken,
  encodeSessionToken,
  enrichToken,
  newCsrf,
  readCsrfCookie,
  sessionCookieName,
  sessionCookieNamesIn,
  sessionFromToken,
  sessionTokenFromCookies,
  signInGate,
  useSecureCookies,
  type SessionToken,
} from '@/lib/auth'
import { getAppOrigin } from '@/lib/appUrl'
import { getClientIp } from '@/lib/clientIp'
import { bumpSessionEpoch } from '@/lib/fileSystem'
import { parseCookieHeader, currentRequest } from '@/lib/requestContext'
import { requestIsHttps } from '@/lib/clientIp'
import { guardPage } from './pages/guards'

/**
 * `/api/auth/*`: the next-auth v4 wire protocol, reimplemented. The paths,
 * cookies, form fields and error codes are unchanged, which is what lets the
 * app's own client, the API test scripts and any external script keep working:
 *
 *   GET  /api/auth/csrf                    { csrfToken } + csrf cookie
 *   GET  /api/auth/session                 {} or the session (and re-issues the cookie)
 *   GET  /api/auth/providers
 *   POST /api/auth/callback/credentials    form: csrfToken, email, authProof, callbackUrl, json
 *   POST /api/auth/signin/google           -> { url } (or 302) to Google
 *   GET  /api/auth/callback/google         OAuth redirect target
 *   POST /api/auth/signout                 form: csrfToken, callbackUrl, json
 *
 * Handlers that do not need the app's other API machinery (`requireAuth`) are
 * registered directly on the Hono app rather than through the route table.
 */

const NO_STORE = {
  'Cache-Control': 'private, no-cache, no-store',
  Pragma: 'no-cache',
  Expires: '0',
}

interface CookieOpts {
  maxAge?: number
  expires?: Date
  httpOnly?: boolean
}

function serializeCookie(name: string, value: string, opts: CookieOpts = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/']
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`)
  if (opts.expires) parts.push(`Expires=${opts.expires.toUTCString()}`)
  if (opts.httpOnly !== false) parts.push('HttpOnly')
  parts.push('SameSite=Lax')
  // Secure when the app is configured as https, or this request itself arrived over https
  // (directly, or via a proxy we trust). Cookie *names* stay keyed to the config: they must
  // not change between requests.
  const req = currentRequest()
  if (useSecureCookies() || (req && requestIsHttps(req))) parts.push('Secure')
  return parts.join('; ')
}

function clearCookie(name: string): string {
  return serializeCookie(name, '', { maxAge: 0, expires: new Date(0) })
}

function json(body: unknown, init: { status?: number; cookies?: string[]; headers?: Record<string, string> } = {}): Response {
  const headers = new Headers({ 'content-type': 'application/json', ...init.headers })
  for (const c of init.cookies ?? []) headers.append('set-cookie', c)
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers })
}

/** next-auth's default `redirect` callback: only same-origin destinations survive. */
function safeCallbackUrl(candidate: string | null | undefined, baseUrl: string): string {
  if (!candidate) return baseUrl
  if (candidate.startsWith('/') && !candidate.startsWith('//')) return `${baseUrl}${candidate}`
  try {
    if (new URL(candidate).origin === baseUrl) return candidate
  } catch {
    /* fall through */
  }
  return baseUrl
}

async function readBody(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get('content-type') ?? ''
  try {
    if (type.includes('application/json')) {
      const body = (await request.json()) as Record<string, unknown>
      return Object.fromEntries(Object.entries(body ?? {}).map(([k, v]) => [k, String(v)]))
    }
    const form = await request.formData()
    const out: Record<string, string> = {}
    for (const [k, v] of form.entries()) if (typeof v === 'string') out[k] = v
    return out
  } catch {
    return {}
  }
}

/** The one place a response is shaped: `json=true` clients get `{ url }`, others a 302. */
function respond(body: Record<string, string>, redirect: string, opts: { status?: number; cookies?: string[] } = {}): Response {
  if (body.json === 'true') {
    return json({ url: redirect }, { status: opts.status ?? 200, cookies: opts.cookies })
  }
  const headers = new Headers({ location: redirect })
  for (const c of opts.cookies ?? []) headers.append('set-cookie', c)
  return new Response(null, { status: 302, headers })
}

function googleConfig(origin: string): GoogleOAuthConfig | null {
  const clientId = process.env.GOOGLE_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET
  if (!clientId || !clientSecret) return null
  return { clientId, clientSecret, redirectUri: `${origin}/api/auth/callback/google` }
}

/** Issue the session cookie(s) for `token`, clearing any stale chunks. */
async function sessionCookiesFor(token: SessionToken, existing: Map<string, string>): Promise<string[]> {
  const encoded = await encodeSessionToken(token)
  const expires = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000)
  const name = sessionCookieName()
  const cookies = sessionCookieNamesIn(existing)
    .filter((n) => n !== name)
    .map(clearCookie)
  cookies.push(serializeCookie(name, encoded, { expires }))
  return cookies
}

/**
 * `Set-Cookie` values that keep the caller signed in after their session epoch
 * was bumped (a password change): the same session, stamped with `epoch`.
 * Empty when the request carries no readable session.
 */
export async function reissueSessionCookies(request: Request, epoch: number): Promise<string[]> {
  const jar = parseCookieHeader(request.headers.get('cookie'))
  const token = await decodeSessionToken(sessionTokenFromCookies(jar))
  if (!token) return []
  return sessionCookiesFor({ ...token, epoch }, jar)
}

export function registerAuthRoutes(app: Hono): void {
  app.get('/api/auth/csrf', (c) => {
    const jar = parseCookieHeader(c.req.header('cookie'))
    const existing = readCsrfCookie(jar.get(csrfCookieName()))
    if (existing) return json({ csrfToken: existing }, { headers: NO_STORE })
    const { token, cookie } = newCsrf()
    return json({ csrfToken: token }, { headers: NO_STORE, cookies: [serializeCookie(csrfCookieName(), cookie)] })
  })

  app.get('/api/auth/providers', (c) => {
    const origin = getAppOrigin(c.req.raw)
    return json(
      {
        google: {
          id: 'google',
          name: 'Google',
          type: 'oauth',
          signinUrl: `${origin}/api/auth/signin/google`,
          callbackUrl: `${origin}/api/auth/callback/google`,
        },
        credentials: {
          id: 'credentials',
          name: 'Password',
          type: 'credentials',
          signinUrl: `${origin}/api/auth/signin/credentials`,
          callbackUrl: `${origin}/api/auth/callback/credentials`,
        },
      },
      { headers: { 'Cache-Control': 'private, no-cache, no-store' } },
    )
  })

  app.get('/api/auth/session', async (c) => {
    const jar = parseCookieHeader(c.req.header('cookie'))
    const raw = sessionTokenFromCookies(jar)
    if (!raw) return json({}, { headers: NO_STORE })
    const decoded = await decodeCurrentSessionToken(raw)
    if (!decoded) {
      // Undecodable (forged, expired, rotated secret): drop the cookie like next-auth does.
      return json({}, { headers: NO_STORE, cookies: sessionCookieNamesIn(jar).map(clearCookie) })
    }
    const token = enrichToken(decoded)
    const session = sessionFromToken(token)
    // Rolling session: every read pushes the expiry out again.
    return json(session, { headers: NO_STORE, cookies: await sessionCookiesFor(token, jar) })
  })

  // ── credentials ──────────────────────────────────────────────────────────
  app.post('/api/auth/callback/credentials', async (c) => {
    const request = c.req.raw
    const origin = getAppOrigin(request)
    const authBase = `${origin}/api/auth`
    const body = await readBody(request)
    const jar = parseCookieHeader(c.req.header('cookie'))

    const csrf = readCsrfCookie(jar.get(csrfCookieName()))
    if (!csrf || csrf !== body.csrfToken) {
      return respond(body, `${authBase}/signin?csrf=true`)
    }

    let user: Awaited<ReturnType<typeof authorizeCredentials>> = null
    try {
      user = await authorizeCredentials(body.email, body.authProof, getClientIp(request))
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Error'
      return respond(body, `${authBase}/error?error=${encodeURIComponent(message)}`, { status: 401 })
    }
    if (!user) {
      return respond(body, `${authBase}/error?${new URLSearchParams({ error: 'CredentialsSignin', provider: 'credentials' })}`, {
        status: 401,
      })
    }

    const gate = await signInGate(user.email)
    if (gate === false) return respond(body, `${authBase}/error?error=AccessDenied`, { status: 403 })
    if (typeof gate === 'string') return respond(body, gate)

    const token = enrichToken(
      { name: user.name, email: user.email, sub: user.id, epoch: await currentEpochFor(user.email) },
      user,
    )
    const callbackUrl = safeCallbackUrl(body.callbackUrl ?? jar.get(callbackUrlCookieName()), origin)
    return respond(body, callbackUrl, { cookies: await sessionCookiesFor(token, jar) })
  })

  // ── Google OAuth ─────────────────────────────────────────────────────────
  app.post('/api/auth/signin/google', async (c) => {
    const request = c.req.raw
    const origin = getAppOrigin(request)
    const body = await readBody(request)
    const jar = parseCookieHeader(c.req.header('cookie'))

    const csrf = readCsrfCookie(jar.get(csrfCookieName()))
    if (!csrf || csrf !== body.csrfToken) return respond(body, `${origin}/api/auth/signin?csrf=true`)

    const google = googleConfig(origin)
    if (!google) return respond(body, `${origin}/api/auth/error?error=OAuthSignin`)

    const state = generateState()
    const verifier = generateCodeVerifier()
    const url = await createAuthorizationUrl(google, state, verifier, ['openid', 'profile', 'email'])
    const callbackUrl = safeCallbackUrl(body.callbackUrl, origin)
    return respond(body, url.toString(), {
      cookies: [
        serializeCookie(`${useSecureCookies() ? '__Secure-' : ''}next-auth.state`, state, { maxAge: 900 }),
        serializeCookie(`${useSecureCookies() ? '__Secure-' : ''}next-auth.pkce.code_verifier`, verifier, { maxAge: 900 }),
        serializeCookie(callbackUrlCookieName(), callbackUrl),
      ],
    })
  })

  app.get('/api/auth/callback/google', async (c) => {
    const request = c.req.raw
    const origin = getAppOrigin(request)
    const jar = parseCookieHeader(c.req.header('cookie'))
    const prefix = useSecureCookies() ? '__Secure-' : ''
    const stateName = `${prefix}next-auth.state`
    const verifierName = `${prefix}next-auth.pkce.code_verifier`
    const cleanup = [clearCookie(stateName), clearCookie(verifierName)]
    const fail = (error: string) =>
      new Response(null, {
        status: 302,
        headers: (() => {
          const h = new Headers({ location: `${origin}/api/auth/error?error=${error}` })
          for (const ck of cleanup) h.append('set-cookie', ck)
          return h
        })(),
      })

    const url = new URL(request.url)
    const code = url.searchParams.get('code')
    const state = url.searchParams.get('state')
    const storedState = jar.get(stateName)
    const verifier = jar.get(verifierName)
    if (url.searchParams.get('error')) return fail('OAuthCallback')
    if (!code || !state || !storedState || state !== storedState || !verifier) return fail('OAuthCallback')

    const google = googleConfig(origin)
    if (!google) return fail('OAuthCallback')

    let profile: GoogleProfile
    try {
      profile = await exchangeCodeForProfile(google, code, verifier)
    } catch {
      return fail('OAuthCallback')
    }

    const email = profile.email?.toLowerCase()
    const headers = new Headers()
    for (const ck of cleanup) headers.append('set-cookie', ck)
    // An unverified address is just a claim: anyone can add one to a Google
    // account they control, and we key accounts (and ADMIN_EMAIL) on the address.
    if (profile.email_verified !== true && profile.email_verified !== 'true') {
      headers.set('location', `${origin}/api/auth/error?error=AccessDenied`)
      return new Response(null, { status: 302, headers })
    }
    const gate = await signInGate(email)
    if (gate === false) {
      headers.set('location', `${origin}/api/auth/error?error=AccessDenied`)
      return new Response(null, { status: 302, headers })
    }
    if (typeof gate === 'string') {
      headers.set('location', gate)
      return new Response(null, { status: 302, headers })
    }

    const token = enrichToken(
      { name: profile.name ?? null, email, picture: profile.picture ?? null, sub: email, epoch: await currentEpochFor(email) },
      { email, name: profile.name },
    )
    for (const ck of await sessionCookiesFor(token, jar)) headers.append('set-cookie', ck)
    headers.set('location', safeCallbackUrl(jar.get(callbackUrlCookieName()), origin))
    return new Response(null, { status: 302, headers })
  })

  // ── sign out everywhere ──────────────────────────────────────────────────
  // Bumps the user's session epoch, so every cookie issued so far (this device
  // included) stops working. Cookie session only: a stolen API key must not be
  // able to log the owner out, and the cross-origin write guard covers CSRF.
  app.post('/api/auth/signout-all', async (c) => {
    const jar = parseCookieHeader(c.req.header('cookie'))
    const token = await decodeCurrentSessionToken(sessionTokenFromCookies(jar))
    const email = typeof token?.email === 'string' ? token.email : ''
    if (!email) return json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
    await bumpSessionEpoch(email)
    return json({ ok: true }, { headers: NO_STORE, cookies: sessionCookieNamesIn(jar).map(clearCookie) })
  })

  // ── sign out ─────────────────────────────────────────────────────────────
  app.post('/api/auth/signout', async (c) => {
    const request = c.req.raw
    const origin = getAppOrigin(request)
    const body = await readBody(request)
    const jar = parseCookieHeader(c.req.header('cookie'))

    const csrf = readCsrfCookie(jar.get(csrfCookieName()))
    if (!csrf || csrf !== body.csrfToken) return respond(body, `${origin}/api/auth/signout?csrf=true`)

    const callbackUrl = safeCallbackUrl(body.callbackUrl ?? jar.get(callbackUrlCookieName()), origin)
    return respond(body, callbackUrl, { cookies: sessionCookieNamesIn(jar).map(clearCookie) })
  })

  // ── pages next-auth would have rendered: send them to our own pages ──────
  app.get('/api/auth/signin/:provider?', (c) => {
    const origin = getAppOrigin(c.req.raw)
    const url = new URL(c.req.url)
    const callbackUrl = safeCallbackUrl(url.searchParams.get('callbackUrl'), origin)
    const target = new URL('/login', origin)
    target.searchParams.set('callbackUrl', callbackUrl)
    const error = url.searchParams.get('error')
    if (error) target.searchParams.set('error', error)
    return c.redirect(target.toString(), 302)
  })

  app.get('/api/auth/error', (c) => {
    const origin = getAppOrigin(c.req.raw)
    const error = new URL(c.req.url).searchParams.get('error') ?? 'Default'
    const target = new URL('/login', origin)
    // next-auth sends its own sign-in-flavoured errors through /signin first,
    // which adds a callbackUrl; everything else lands on /login?error= directly.
    const signinFlavoured = ['Signin', 'OAuthSignin', 'OAuthCallback', 'OAuthCreateAccount', 'EmailCreateAccount', 'Callback', 'OAuthAccountNotLinked', 'EmailSignin', 'CredentialsSignin', 'SessionRequired']
    if (signinFlavoured.includes(error)) target.searchParams.set('callbackUrl', origin)
    target.searchParams.set('error', error)
    return c.redirect(target.toString(), 302)
  })

  // Where must this account go instead of the page it is asking for? The SPA
  // asks after a soft navigation (which never reaches the page guards).
  app.get('/api/auth/guard', async (c) => {
    const path = new URL(c.req.url).searchParams.get('path') ?? ''
    if (!['/', '/editor', '/signup/complete', '/pending'].includes(path)) {
      return json({ redirect: null }, { headers: NO_STORE })
    }
    const refusal = await guardPage(c.req.raw, path)
    let redirect: string | null = null
    const location = refusal?.headers.get('location')
    if (location) {
      const u = new URL(location)
      redirect = u.pathname + u.search
    }
    return json({ redirect }, { headers: NO_STORE })
  })
}
