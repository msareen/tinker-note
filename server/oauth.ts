import type { Context, Hono } from 'hono'
import { getAppOrigin } from '@/lib/appUrl'
import { checkRateLimit, getClientIp } from '@/lib/rateLimit'
import { logError } from '@/lib/logger'
import {
  authorizationServerMetadata,
  cleanClientName,
  isAllowedRedirectUri,
  protectedResourceMetadata,
} from '@/lib/oauth/core'
import { handleTokenRequest } from '@/lib/oauth/service'
import { registerClient, TooManyClientsError, type ClientAuthMethod } from '@/lib/oauth/store'

/**
 * The OAuth server behind web connectors (claude.ai, ChatGPT, …) for the remote
 * MCP endpoint. An MCP client finds it from a `401` on `/mcp` (the proxy adds
 * the `resource_metadata` pointer), then:
 *
 *   GET  /.well-known/oauth-protected-resource[/mcp]   what `/mcp` is and who vouches for it
 *   GET  /.well-known/oauth-authorization-server       where the endpoints below are
 *   POST /oauth/register                                dynamic client registration (RFC 7591)
 *   GET  /oauth/authorize                               the consent page (the SPA; `src/routes/OAuthAuthorizeRoute.tsx`)
 *   POST /oauth/token                                   code → tokens, and refresh
 *
 * Consent itself is `server/api/oauth/authorize/route.ts`, because it needs the
 * signed-in session. None of these endpoints use cookies, so they carry CORS
 * headers for browser-based clients and are exempt from the same-origin write
 * rule (`server/requestGuards.ts`).
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version',
  'Access-Control-Max-Age': '600',
}

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS, ...extra },
  })
}

const oauthError = (status: number, error: string, description: string) =>
  json({ error, error_description: description }, status, NO_STORE)

/** Registration and token calls per client address. Generous: one connection is a handful of calls. */
const REGISTER_LIMIT = { maxAttempts: 40, windowMs: 60 * 60 * 1000 }
const TOKEN_LIMIT = { maxAttempts: 120, windowMs: 60 * 1000 }

const MAX_REDIRECT_URIS = 5
const AUTH_METHODS = new Set<ClientAuthMethod>(['none', 'client_secret_post', 'client_secret_basic'])

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json()
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  } catch {
    return null
  }
}

async function register(c: Context): Promise<Response> {
  const request = c.req.raw
  if (!checkRateLimit(`oauth-register:${getClientIp(request)}`, REGISTER_LIMIT)) {
    return oauthError(429, 'temporarily_unavailable', 'Too many registrations; try again later.')
  }
  const body = await readJson(request)
  if (!body) return oauthError(400, 'invalid_client_metadata', 'The body must be a JSON object.')

  const uris = body.redirect_uris
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS || !uris.every(isAllowedRedirectUri)) {
    return oauthError(
      400,
      'invalid_redirect_uri',
      `redirect_uris must list 1 to ${MAX_REDIRECT_URIS} https addresses (http only for localhost, or the app's own scheme).`,
    )
  }
  const method = (body.token_endpoint_auth_method ?? 'none') as ClientAuthMethod
  if (typeof method !== 'string' || !AUTH_METHODS.has(method)) {
    return oauthError(400, 'invalid_client_metadata', 'token_endpoint_auth_method must be none, client_secret_post or client_secret_basic.')
  }
  const grants = body.grant_types
  if (grants !== undefined && !(Array.isArray(grants) && grants.every((g) => typeof g === 'string') && grants.includes('authorization_code'))) {
    return oauthError(400, 'invalid_client_metadata', 'grant_types must include authorization_code.')
  }
  const responses = body.response_types
  if (responses !== undefined && !(Array.isArray(responses) && responses.includes('code'))) {
    return oauthError(400, 'invalid_client_metadata', 'response_types must include code.')
  }

  try {
    const name = cleanClientName(body.client_name)
    const { client, secret } = await registerClient({ name, redirectUris: [...new Set(uris as string[])], authMethod: method })
    return json(
      {
        client_id: client.id,
        client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000),
        ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: client.authMethod,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
      201,
      NO_STORE,
    )
  } catch (err) {
    if (err instanceof TooManyClientsError) return oauthError(503, 'temporarily_unavailable', 'Too many registered apps; try again later.')
    logError('POST', '/oauth/register', undefined, err)
    return oauthError(500, 'server_error', 'Registration failed.')
  }
}

/** `Authorization: Basic base64(id:secret)`, each part form-url-decoded (RFC 6749 §2.3.1). */
function basicCredentials(header: string | null): { id: string; secret: string } | null {
  if (!header?.toLowerCase().startsWith('basic ')) return null
  try {
    const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf-8')
    const i = decoded.indexOf(':')
    if (i < 0) return null
    return {
      id: decodeURIComponent(decoded.slice(0, i).replace(/\+/g, ' ')),
      secret: decodeURIComponent(decoded.slice(i + 1).replace(/\+/g, ' ')),
    }
  } catch {
    return null
  }
}

async function token(c: Context): Promise<Response> {
  const request = c.req.raw
  if (!checkRateLimit(`oauth-token:${getClientIp(request)}`, TOKEN_LIMIT)) {
    return oauthError(429, 'temporarily_unavailable', 'Too many requests; slow down.')
  }

  let form: URLSearchParams
  const type = request.headers.get('content-type') ?? ''
  try {
    if (type.includes('application/json')) {
      const body = await readJson(request)
      if (!body) return oauthError(400, 'invalid_request', 'The body must be a JSON object or a form.')
      form = new URLSearchParams()
      for (const [k, v] of Object.entries(body)) if (typeof v === 'string') form.set(k, v)
    } else {
      form = new URLSearchParams(await request.text())
    }
  } catch {
    return oauthError(400, 'invalid_request', 'Could not read the request body.')
  }

  const basic = basicCredentials(request.headers.get('authorization'))
  const creds = basic
    ? { id: basic.id, secret: basic.secret }
    : { id: form.get('client_id') ?? undefined, secret: form.get('client_secret') ?? undefined }

  try {
    const result = await handleTokenRequest(getAppOrigin(request), form, creds)
    const headers: Record<string, string> = { ...NO_STORE }
    if (result.status === 401) headers['WWW-Authenticate'] = 'Basic realm="tinkernote"'
    return json(result.body, result.status, headers)
  } catch (err) {
    logError('POST', '/oauth/token', undefined, err)
    return oauthError(500, 'server_error', 'Could not issue a token.')
  }
}

export function registerOAuthRoutes(app: Hono): void {
  const discovery = (build: (origin: string) => unknown) => (c: Context) =>
    json(build(getAppOrigin(c.req.raw)), 200, { 'Cache-Control': 'public, max-age=300' })

  // RFC 9728 puts the resource's path after the well-known prefix; clients try that form first.
  app.get('/.well-known/oauth-protected-resource', discovery(protectedResourceMetadata))
  app.get('/.well-known/oauth-protected-resource/mcp', discovery(protectedResourceMetadata))
  app.get('/.well-known/oauth-authorization-server', discovery(authorizationServerMetadata))

  app.post('/oauth/register', register)
  app.post('/oauth/token', token)
  // Opened in a browser, or probed by a form that checks the URL: say what it is.
  const postOnly = () =>
    json({ error: 'invalid_request', error_description: 'This OAuth endpoint only accepts POST.' }, 405, { Allow: 'POST, OPTIONS' })
  app.get('/oauth/register', postOnly)
  app.get('/oauth/token', postOnly)

  for (const path of [
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server',
    '/oauth/register',
    '/oauth/token',
  ]) {
    app.options(path, () => new Response(null, { status: 204, headers: CORS }))
  }
}
